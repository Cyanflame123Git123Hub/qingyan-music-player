/**
 * MpvAudioService - 基于主进程 libmpv 的播放服务（E1）
 *
 * 实现 IAudioService 全部契约，保持 audioStore / AudioBridge / 插件业务逻辑零改动。
 * 6 个同步 getter 由主进程 mpv 影子状态镜像驱动；实时频谱/波形由 SpectrumBridge
 * 经 IPC 推送到复用缓冲，getAnalyserData / getWaveformData 的调用方无需改动。
 */

import type { EQPreset, Song } from '@/types'
import { EQ_FREQUENCIES, EQ_PRESETS } from '@/utils/eqPresets'
import Logger from '@/utils/logger'
import type {
  AudioBufferStats,
  IAudioService,
  VisualizerDiagnostic,
} from './IAudioService'
import type { MpvApi, MpvSpectrumFrame, MpvStatePayload } from '@/types/api'

const logger = Logger.get('MpvAudioService')
const EMPTY_AUDIO_DATA = new Uint8Array(0)
/** 进度事件节流（ms）：mpv time-pos 变更事件密集，避免无谓的跨层派发 */
const TIME_UPDATE_THROTTLE_MS = 100

export class MpvAudioService implements IAudioService {
  private mpv: MpvApi | null = null
  private unsubscribers: Array<() => void> = []

  // 同步 getter 的影子状态
  private _isPlaying = false
  private _currentTime = 0
  private _duration = 0
  private _volume = 0.8
  private _isMuted = false
  private _currentSong: Song | null = null
  private _isBuffering = false
  private _connected = false
  private _audioSrcReady = false
  /** 本地已下发动作计数：初始 getState 快照只在期间没有任何新状态/动作时才采用，防旧快照回写 */
  private localRevision = 0
  /** 加载请求序号：新 load 顶替旧请求，过期请求不得改写新请求的就绪态/派发错误 */
  private loadSeq = 0
  private stateSeq = 0

  // 频谱复用缓冲（由主进程帧写入，尺寸与旧 Analyser 一致：128 / 256）
  private _freqBuffer: Uint8Array | null = null
  private _waveBuffer: Uint8Array | null = null
  private _spectrumActive = false

  // EQ 10 段增益（dB）；全 0 时清空 af，实现真旁路
  private eqBands: number[] = EQ_FREQUENCIES.map(() => 0)

  // 事件订阅集合（与 AudioService 一致的隔离派发语义）
  private playListeners = new Set<() => void>()
  private pauseListeners = new Set<() => void>()
  private endedListeners = new Set<(song: Song) => void>()
  private timeUpdateListeners = new Set<(currentTime: number, duration: number) => void>()
  private errorListeners = new Set<(error: string) => void>()
  private bufferingListeners = new Set<(buffering: boolean) => void>()
  /** R5：引擎连接态变化订阅（首启冷启动 / 休眠恢复等场景驱动 UI 提示） */
  private stateChangeListeners = new Set<() => void>()
  /** R5：上次已派发过的连接态（仅翻转时派发，避免每次广播都触发 UI） */
  private lastConnected = false
  private lastTimeEmitAt = 0
  /** L8：已读取过 audio-params 的曲目路径（每首歌只查一次，避免密集状态广播重复 IPC） */
  private lastAudioParamsPath: string | null = null
  private audioParamsListeners = new Set<(params: Record<string, unknown>, path: string) => void>()
  /** CUE 虚拟曲目：当前曲目是否已到达分轨终点并触发过结束（防止重复切歌） */
  private _cueFinishedFor: string | null = null

  /** CUE 分轨区间（相对整轨秒数）；非 CUE 曲目返回 null，结束未知时 end 为 Infinity */
  private cueRange(song: Song | null): { start: number; end: number } | null {
    if (!song?.cuePath) return null
    const start = Number.isFinite(song.cueStartSec) ? Math.max(0, song.cueStartSec as number) : 0
    const end = Number.isFinite(song.cueEndSec) && (song.cueEndSec as number) > start
      ? (song.cueEndSec as number)
      : Number.POSITIVE_INFINITY
    return { start, end }
  }

  constructor() {
    const api = typeof window !== 'undefined' ? window.electronAPI?.mpv : undefined
    if (!api) {
      logger.warn('electronAPI.mpv 不可用，MpvAudioService 控制调用将静默失败')
      return
    }
    this.mpv = api
    this.unsubscribers.push(
      api.onState((state) => {
        this.stateSeq++
        this.applyState(state)
      }),
      api.onEnded(() => this.handleEnded()),
      api.onError((message) => this.dispatch('onError', this.errorListeners, message)),
      api.onSpectrumFrame((frame) => this.applySpectrumFrame(frame)),
      // R2：加载失败终态事件——仅当失败路径是当前加载目标时才复位，避免旧曲目被顶替时误报
      api.onLoadFailed(({ path }) => this.handleLoadFailed(path)),
    )
    const requestSeq = this.stateSeq
    const requestRevision = this.localRevision
    void api.getState().then((state) => {
      // 仅当问询发出后没有新广播、也没有本地动作时才采用初始快照：
      // 否则陈旧快照会把刚下发的音量/静音/就绪态覆盖回去（导致 UI 与主进程状态漂移）
      if (state && this.stateSeq === requestSeq && this.localRevision === requestRevision) {
        this.applyState(state)
      }
    }).catch(() => {
      // 主进程尚未就绪时忽略，后续广播会补齐
    })
  }

  // ====================================================================
  // 事件订阅
  // ====================================================================

  onPlay(callback: () => void): () => void {
    this.playListeners.add(callback)
    return () => { this.playListeners.delete(callback) }
  }
  onPause(callback: () => void): () => void {
    this.pauseListeners.add(callback)
    return () => { this.pauseListeners.delete(callback) }
  }
  onEnded(callback: (song: Song) => void): () => void {
    this.endedListeners.add(callback)
    return () => { this.endedListeners.delete(callback) }
  }
  onTimeUpdate(callback: (currentTime: number, duration: number) => void): () => void {
    this.timeUpdateListeners.add(callback)
    return () => { this.timeUpdateListeners.delete(callback) }
  }
  onError(callback: (error: string) => void): () => void {
    this.errorListeners.add(callback)
    return () => { this.errorListeners.delete(callback) }
  }
  onBuffering(callback: (buffering: boolean) => void): () => void {
    this.bufferingListeners.add(callback)
    return () => { this.bufferingListeners.delete(callback) }
  }
  /** R5：引擎连接态变化订阅（mpv IPC 建立 / 断开时触发），旧引擎恒已连接可忽略 */
  onStateChange(callback: () => void): () => void {
    this.stateChangeListeners.add(callback)
    return () => { this.stateChangeListeners.delete(callback) }
  }
  /** L8：新曲目加载完成时派发 mpv 解码后的真实音频参数（用于惰性回填采样率） */
  onAudioParams(callback: (params: Record<string, unknown>, path: string) => void): () => void {
    this.audioParamsListeners.add(callback)
    return () => { this.audioParamsListeners.delete(callback) }
  }

  private dispatch<A extends unknown[]>(
    label: string,
    listeners: Set<(...args: A) => void>,
    ...args: A
  ): void {
    for (const cb of [...listeners]) {
      try {
        cb(...args)
      } catch (error) {
        logger.warn(`[MpvAudioService] ${label} 订阅回调异常（已隔离，不影响播放）:`, error)
      }
    }
  }

  /** 读取 mpv 解码后的真实音频参数并隔离派发；过期曲目结果丢弃 */
  private queryAudioParams(path: string): void {
    if (!this.mpv || this.audioParamsListeners.size === 0) return
    void this.mpv.getAudioParams().then((params) => {
      if (!params || this.lastAudioParamsPath !== path) return
      this.dispatch('onAudioParams', this.audioParamsListeners, params, path)
    }).catch(() => { /* 参数不可用不阻塞播放 */ })
  }

  private applyState(state: MpvStatePayload): void {
    this._connected = state.connected
    this._volume = state.volume
    this._isMuted = state.isMuted

    // CUE 虚拟曲目：mpv 报告的是整轨时间，对外换算为分轨相对时间与分轨时长；
    // 播放到分轨终点时主动暂停并派发结束（触发下一首）。
    const cue = this.cueRange(this._currentSong)
    const cueActive = !!cue && !!this._currentSong && state.path === this._currentSong.path && state.mediaLoaded === true
    if (cue && cueActive) {
      const start = cue!.start
      const abs = Number.isFinite(state.currentTime) ? state.currentTime : 0
      const dur = cue!.end !== Number.POSITIVE_INFINITY
        ? cue!.end - start
        : Math.max(0, (Number.isFinite(state.duration) ? state.duration : 0) - start)
      const rel = Math.max(0, Math.min(dur > 0 ? dur : Number.POSITIVE_INFINITY, abs - start))
      this._duration = dur
      this._currentTime = rel
      const songId = this._currentSong!.id
      if (
        state.isPlaying &&
        cue!.end !== Number.POSITIVE_INFINITY &&
        abs >= cue!.end - 0.05 &&
        this._cueFinishedFor !== songId
      ) {
        this._cueFinishedFor = songId
        this._isPlaying = false
        this._audioSrcReady = false
        this._isBuffering = false
        this._currentTime = dur
        try { void this.mpv?.pause()?.catch(() => {}) } catch { /* 已暂停/未连接 */ }
        this.lastTimeEmitAt = Date.now()
        this.dispatch('onTimeUpdate', this.timeUpdateListeners, dur, dur)
        this.handleEndedCore()
        return
      }
    } else {
      this._duration = state.duration
      this._currentTime = state.currentTime
    }
    // 就绪态以主进程真实媒体状态为准：stop / 崩溃 / end-file 后立即失效，
    // 下次点击播放会重新走 load（而不是对空闲 mpv 发 play 产生幽灵播放态）
    this._audioSrcReady = state.connected && state.mediaLoaded === true
    // L8：每首新曲加载就绪后查询一次 mpv audio-params（无订阅者则不发 IPC）
    if (!state.path) {
      this.lastAudioParamsPath = null
    } else if (this._audioSrcReady && state.path !== this.lastAudioParamsPath) {
      this.lastAudioParamsPath = state.path
      this.queryAudioParams(state.path)
    }
    const wasPlaying = this._isPlaying
    const wasBuffering = this._isBuffering
    this._isPlaying = state.isPlaying
    this._isBuffering = state.buffering
    // 跨淡出包络：按最新播放位置驱动淡入/淡出（放在 isPlaying 更新之后，
    // CUE 分轨终点提前 return 的分支不会再触发）
    this.applyFadeEnvelope(state.path)

    // R5：仅连接态真正翻转（false→true / true→false）才通知订阅者，
    // 避免每次状态广播（mpv time-pos 事件密集）都派发触发无谓 UI 重渲染
    if (this._connected !== this.lastConnected) {
      this.lastConnected = this._connected
      if (this.stateChangeListeners.size > 0) {
        for (const cb of [...this.stateChangeListeners]) {
          try { cb() } catch { /* 订阅者异常隔离 */ }
        }
      }
    }

    if (!wasBuffering && this._isBuffering) this.dispatch('onBuffering', this.bufferingListeners, true)
    if (wasBuffering && !this._isBuffering) this.dispatch('onBuffering', this.bufferingListeners, false)

    const now = Date.now()
    if (now - this.lastTimeEmitAt >= TIME_UPDATE_THROTTLE_MS || !this._isPlaying) {
      this.lastTimeEmitAt = now
      this.dispatch('onTimeUpdate', this.timeUpdateListeners, this._currentTime, this._duration)
    }

    // 由外部（迷你窗/托盘/快捷键）驱动的状态切换也要同步播放/暂停事件，保持插件统计准确
    if (!wasPlaying && this._isPlaying) this.dispatch('onPlay', this.playListeners)
    if (wasPlaying && !this._isPlaying) this.dispatch('onPause', this.pauseListeners)
  }

  private handleEnded(): void {
    // CUE 曲目已由分轨终点处理过：忽略随后 mpv 的真实 end-file 重复通知
    if (this._currentSong?.cuePath && this._cueFinishedFor === this._currentSong.id) {
      this._isPlaying = false
      return
    }
    if (this._currentSong?.cuePath) this._cueFinishedFor = this._currentSong.id
    this.handleEndedCore()
  }

  private handleEndedCore(): void {
    this._isPlaying = false
    this._audioSrcReady = false
    this.dispatch('onPause', this.pauseListeners)
    const ended = this._currentSong
    if (ended) this.dispatch('onEnded', this.endedListeners, ended)
  }

  /** R2：加载失败——复位播放态，避免「UI 显示播放中但实际未加载」的幽灵态 */
  private handleLoadFailed(path: string): void {
    // 仅当前加载目标失败才复位；旧曲目被新 load 顶替时不得改写新请求状态
    if (this._currentSong?.path !== path) return
    this._isPlaying = false
    this._audioSrcReady = false
    this._isBuffering = false
    this.dispatch('onPause', this.pauseListeners)
  }

  private applySpectrumFrame(frame: MpvSpectrumFrame): void {
    if (!this._freqBuffer || this._freqBuffer.length !== frame.frequency.length) {
      this._freqBuffer = new Uint8Array(frame.frequency.length)
    }
    if (!this._waveBuffer || this._waveBuffer.length !== frame.waveform.length) {
      this._waveBuffer = new Uint8Array(frame.waveform.length)
    }
    this._freqBuffer.set(frame.frequency)
    this._waveBuffer.set(frame.waveform)
    this._spectrumActive = frame.active
  }

  // ====================================================================
  // 播放控制
  // ====================================================================

  /**
   * 跨淡出时长（秒）。mpv 引擎没有可直接使用的原生跨淡出：
   * mpv 的 af=crossfade 只在播放列表自动续播（--prefetch-playlist）时生效，
   * 而本项目由渲染层 loadfile replace 驱动切歌（shuffle/队列/CUE 逻辑都在渲染层）。
   * 因此以「曲尾淡出 + 曲头淡入」的音量包络近似实现：applyFadeEnvelope 按时间轴
   * 把期望音量缩放后写 mpv volume 属性，听感连续且不污染用户音量（desiredVolume
   * 与影子状态 volume 不变，UI 音量条不抖动）。主进程侧实现见 MpvController.setFadeVolume。
   */
  setCrossfadeDuration(duration: number): void {
    // E2 独占模式互斥时由设置层保证：开启独占后跨淡出为 0
    this.crossfadeDuration = Math.max(0, Math.min(duration, 10))
  }
  private crossfadeDuration = 0
  /** 最近一次下发的包络系数；null 表示本曲目尚未应用过包络 */
  private fadeLastSent: number | null = null
  /** 供 E2 独占互斥与诊断读取当前跨淡出时长 */
  getCrossfadeDuration(): number {
    return this.crossfadeDuration
  }

  /** 计算当前跨淡出包络系数（0~1）；不适用时为 1（满音量） */
  private computeFadeFactor(): number {
    const fade = this.crossfadeDuration
    if (fade <= 0) return 1
    // 媒体未就绪（空闲 / 加载中）不应用包络：保持/恢复满音量
    if (!this._audioSrcReady) return 1
    const total = this._duration
    const pos = this._currentTime
    if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(pos) || pos < 0) return 1
    // 过短曲目淡入淡出区间重叠，全程到不了满音量：不应用包络
    if (total <= fade * 2) return 1
    const fadeIn = Math.min(1, pos / fade)
    const fadeOut = Math.min(1, Math.max(0, (total - pos) / fade))
    return Math.max(0, Math.min(fadeIn, fadeOut))
  }

  /**
   * 应用跨淡出音量包络（每次状态广播驱动）。
   * 只有实际加载了当前曲目的实例驱动包络——迷你窗/桌面窗是只读广播端，
   * 各自的 MpvAudioService 没有执行过 load，不重复下发包络命令。
   * 包络按播放位置计算，暂停时自然冻结、seek 后按新位置重算；
   * 静音期间不写音量（mute 属性独立，解除静音后按当前位置继续）。
   * 中段稳态（系数 1）只在边界处下发一次，淡变区按 ≥0.05 步进节流 IPC。
   */
  private applyFadeEnvelope(statePath: string | null): void {
    const mpv = this.mpv
    if (!mpv || this._isMuted) return
    if (!this._currentSong || statePath !== this._currentSong.path) return
    const factor = this.computeFadeFactor()
    const last = this.fadeLastSent
    if (last !== null && last === factor) return
    if (factor > 0 && factor < 1 && last !== null && Math.abs(factor - last) < 0.05) return
    this.fadeLastSent = factor
    void mpv.setFadeVolume(factor).catch(() => { /* 包络失败不影响播放 */ })
  }

  async load(song: Song): Promise<boolean> {
    const mpv = this.mpv
    if (!mpv) return false
    this.localRevision++
    const requestId = ++this.loadSeq
    this._currentSong = song
    this._cueFinishedFor = null
    // 加载完成（file-loaded）之前不置就绪：防止并发点击 / 切歌在空闲 mpv 上抢跑 play
    this._audioSrcReady = false
    this._isPlaying = false
    try {
      const ok = await mpv.load(song.path)
      // 已被后续加载顶替：静默作废，不能改写新请求的就绪态，也不误报错误
      if (requestId !== this.loadSeq) return false
      if (ok) {
        // CUE 虚拟曲目：加载整轨镜像后先定位到分轨起点，再允许播放
        const cue = this.cueRange(song)
        if (cue) {
          if (cue.start > 0) {
            try { await mpv.seek(cue.start) } catch { /* 起点定位失败：按整轨从头播放 */ }
          }
          this._currentTime = 0
          this._duration = cue.end !== Number.POSITIVE_INFINITY
            ? cue.end - cue.start
            : Math.max(0, this._duration - cue.start)
        }
        this._audioSrcReady = true
        this.applyEq()
        // 新曲起步音量：上一曲的淡出尾部把 mpv 音量压到了接近 0。
        // 跨淡出关闭时立即恢复满音量（并把包络状态对齐为已恢复，
        // 避免首个状态广播重复下发）；开启时包络状态归空，首个状态广播
        // 会从当前位置重新计算（曲头从 0 淡入）
        this.fadeLastSent = this.crossfadeDuration <= 0 ? 1 : null
        if (this.crossfadeDuration <= 0) void mpv.setFadeVolume(1).catch(() => {})
      } else {
        // 主进程 fail 已通过 mpv:error 广播上报；这里不重复派发错误避免双 Toast
        this._audioSrcReady = false
      }
      return ok
    } catch (error) {
      if (requestId !== this.loadSeq) return false
      this._audioSrcReady = false
      this.dispatch('onError', this.errorListeners, error instanceof Error ? error.message : String(error))
      return false
    }
  }

  async play(song?: Song): Promise<boolean> {
    const mpv = this.mpv
    if (!mpv) return false
    this.localRevision++
    if (song && (this._currentSong?.id !== song.id || !this._audioSrcReady)) {
      const loaded = await this.load(song)
      if (!loaded) return false
      try {
        return await mpv.play()
      } catch (error) {
        this.dispatch('onError', this.errorListeners, error instanceof Error ? error.message : String(error))
        return false
      }
    }
    if (!this._audioSrcReady) return false
    try {
      // onPlay 由主进程影子状态 isPlaying 边沿统一派发，避免与 load 乐观置位重复计数
      return await mpv.play()
    } catch (error) {
      this.dispatch('onError', this.errorListeners, error instanceof Error ? error.message : String(error))
      return false
    }
  }

  pause(): void {
    this.localRevision++
    this._isPlaying = false
    this.dispatch('onPause', this.pauseListeners)
    void this.mpv?.pause().catch((error: unknown) => {
      logger.warn('mpv pause 失败:', error)
    })
  }

  seek(time: number): number | null {
    if (!this._audioSrcReady || !Number.isFinite(this._duration) || this._duration <= 0) return null
    if (!Number.isFinite(time)) return null
    const next = Math.max(0, Math.min(time, this._duration))
    this._currentTime = next
    this.dispatch('onTimeUpdate', this.timeUpdateListeners, next, this._duration)
    // CUE 虚拟曲目：对外是分轨内时间，mpv 需定位到整轨绝对位置
    const cue = this.cueRange(this._currentSong)
    void this.mpv?.seek(cue ? cue.start + next : next)
    return next
  }

  setVolume(volume: number): number | null {
    if (!Number.isFinite(volume)) return null
    const clamped = Math.max(0, Math.min(1, volume))
    this.localRevision++
    this._volume = clamped
    this._isMuted = clamped === 0
    void this.mpv?.setVolume(clamped)
    return clamped
  }

  toggleMute(): boolean {
    this.localRevision++
    this._isMuted = !this._isMuted
    void this.mpv?.toggleMute()
    return this._isMuted
  }

  // ====================================================================
  // EQ（10 段 lavfi equalizer；全 0 时清空 af 实现真旁路）
  // ====================================================================

  setPreset(preset: EQPreset): void {
    const gains = EQ_PRESETS[preset]
    if (!gains) return
    this.eqBands = [...gains]
    this.applyEq()
  }

  setBand(index: number, gain: number): void {
    if (index < 0 || index >= this.eqBands.length) return
    this.eqBands[index] = Math.max(-12, Math.min(12, gain))
    this.applyEq()
  }

  private applyEq(): void {
    const graph = this.eqBands.some((g) => g !== 0)
      ? this.eqBands
          .map((g, i) => `equalizer=f=${EQ_FREQUENCIES[i]}:width_type=o:width=1:gain=${g}`)
          .join(',')
      : null
    void this.mpv?.setEq(graph).catch((error: unknown) => {
      logger.warn('mpv EQ 设置失败:', error)
    })
  }

  // ====================================================================
  // 可视化数据
  // ====================================================================

  getAnalyserData(): Uint8Array {
    return this._freqBuffer ?? EMPTY_AUDIO_DATA
  }

  getWaveformData(): Uint8Array {
    return this._waveBuffer ?? EMPTY_AUDIO_DATA
  }

  // ====================================================================
  // 同步只读状态
  // ====================================================================

  get isPlaying(): boolean { return this._isPlaying }
  get currentTime(): number { return this._currentTime }
  get duration(): number { return this._duration }
  get volume(): number { return this._volume }
  get isMuted(): boolean { return this._isMuted }
  get currentSong(): Song | null { return this._currentSong }
  get isBuffering(): boolean { return this._isBuffering }
  get bufferedAhead(): number { return 0 }

  /** R5：mpv 进程是否已建立 IPC 连接（首启冷启动期为 false） */
  isEngineConnected(): boolean { return this._connected }

  getBufferStats(): AudioBufferStats {
    return {
      throughput: 0,
      bufferTarget: 0,
      bufferedAhead: 0,
      isBuffering: this._isBuffering,
      stallCount: 0,
      stallTotalMs: 0,
    }
  }

  resetBufferStats(): void {
    // 本地文件播放无网络缓冲统计可重置
  }

  audioSrcReady(): boolean {
    return this._audioSrcReady
  }

  getVisualizerDiagnostic(): VisualizerDiagnostic {
    const data = this.getAnalyserData()
    let hasSignal = false
    for (let i = 0; i < data.length; i++) {
      if (data[i] >= 2) { hasSignal = true; break }
    }
    return {
      sourceType: 'mpv',
      analyserReady: !!this.mpv,
      contextRunning: this._connected,
      hasSignal: hasSignal && this._spectrumActive,
      playing: this._isPlaying,
    }
  }

  destroy(): void {
    for (const unsub of this.unsubscribers) unsub()
    this.unsubscribers = []
    this.playListeners.clear()
    this.pauseListeners.clear()
    this.endedListeners.clear()
    this.timeUpdateListeners.clear()
    this.errorListeners.clear()
    this.bufferingListeners.clear()
    this.stateChangeListeners.clear()
    this._freqBuffer = null
    this._waveBuffer = null
    this._audioSrcReady = false
    // 不停止主进程 mpv：应用退出由 shutdownMpvManager 统一收口
  }
}

export default MpvAudioService
