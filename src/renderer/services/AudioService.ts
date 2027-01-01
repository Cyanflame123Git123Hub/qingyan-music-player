/**
 * AudioService - 音频播放服务
 *
 * 封装 Web Audio API + HTML5 Audio
 * 提供播放控制、EQ、可视化等能力
 */

import type { EQPreset, Song } from '@/types'
import type { IAudioService } from './IAudioService'
import { EQ_PRESETS, EQ_FREQUENCIES } from '@/utils/eqPresets'
import { toMediaUrl } from '@/utils/helpers'
import { audioMimeOf, extensionOf, isLegacyUnsupported } from '../../shared/audio-formats'
import Logger from '@/utils/logger'

const logger = Logger.get('AudioService')

/** 无分析器时共用的空数据，避免每次调用都分配零长数组 */
const EMPTY_AUDIO_DATA = new Uint8Array(0)

/** 卡顿恢复阈值：单次卡顿超过此时长后尝试主动恢复播放 */
const STALL_RECOVER_MS = 2500
/** 吞吐量采样窗口（progress 事件间隔） */
const PROGRESS_SAMPLE_MS = 250

export class AudioService implements IAudioService {
  private audio: HTMLAudioElement
  private audioContext: AudioContext | null = null
  private analyser: AnalyserNode | null = null
  private eqFilters: BiquadFilterNode[] = []
  private sourceNode: MediaElementAudioSourceNode | null = null
  private gainNode: GainNode | null = null

  private _isPlaying = false
  private _currentTime = 0
  private _duration = 0
  /** CUE 虚拟曲目：已到达分轨终点并派发过结束（防止重复触发） */
  private _cueFinished = false
  private _volume = 0.8
  private _isMuted = false
  private _currentSong: Song | null = null
  private _crossfadeDuration = 0
  /** 记录 load() 之前的音频上下文时间，用于交叉淡入淡出 */
  private _crossfadeStartTime = 0
  /** load() 世代令牌：识别被后续切歌顶替的过期加载 */
  private _loadToken = 0
  /** 尚未结束的 load()：被顶替时立即以 false 结束，避免调用方的 await 永久挂起 */
  private _pendingLoad: { token: number; resolve: (loaded: boolean) => void } | null = null
  /** 加载歌曲的 src 地址，供 audioSrcReady() 判断（load 前为空，destroy 后清零） */
  private _audioSrc = ''
  /** 频谱 / 波形数据复用缓冲：可视化组件按帧调用，原实现每次新建数组会持续制造 GC 压力 */
  private _freqBuffer: Uint8Array<ArrayBuffer> | null = null
  private _waveBuffer: Uint8Array<ArrayBuffer> | null = null
  // ── 缓冲健康监控（自适应阈值 + 卡顿恢复） ──
  /** 卡顿起点（performance.now）；0 表示当前无卡顿 */
  private _stallStartedAt = 0
  private _isBuffering = false
  /** 实测吞吐（每秒可缓存的音频秒数），用于自适应推算目标缓冲深度 */
  private _throughput = 0
  /** 当前目标缓冲秒数：弱网调大、快网调小 */
  private _bufferTarget = 2
  private _lastProgressAt = 0
  private _lastBuffered = 0
  /** 本次会话累计卡顿次数与总时长（供验收量化） */
  private _stallCount = 0
  private _stallTotalMs = 0
  /**
   * P-无声/无频谱 根因修复：本地音频以 Blob objectURL 同源加载。
   * local-media:// 与页面（http dev / file prod）跨源，createMediaElementSource 后
   * 媒体源 tainted → Web Audio 图输出 0（"MediaElementAudioSource outputs zeroes
   * due to CORS access restrictions"），声音走 analyser→destination 链路时表现为
   * 无声 + 无频谱双症状。blob: URL 继承页面 origin（同源），不 tainted，
   * 频谱与声音同时恢复。每次 load 覆盖旧 URL，切歌/destroy 时 revoke 释放内存。
   */
  private _blobObjectUrl: string | null = null
  private _bufferingListeners = new Set<(buffering: boolean) => void>()

  // 事件订阅：每个事件可被多方订阅（store 的状态同步 + 插件的统计/恢复逻辑）
  // 原实现是单个回调字段，后订阅者会静默顶掉先订阅者：StatsPlugin.onEnable 订阅 onPlay/onEnded
  // 时会覆盖 store 的绑定，导致歌曲播完不再自动续播、isPlaying 停在 true
  private _playListeners = new Set<() => void>()
  private _pauseListeners = new Set<() => void>()
  /** ended 订阅：回调参数为「刚结束」的歌曲（store.onEnded 分发后会同步切歌，不能再读 currentSong） */
  private _endedListeners = new Set<(song: Song) => void>()
  private _timeUpdateListeners = new Set<(currentTime: number, duration: number) => void>()
  private _errorListeners = new Set<(error: string) => void>()

  constructor() {
    this.audio = new Audio()
    // S-04: 不在构造时设置 crossOrigin；改为在 load(song) 中按 song.path 协议动态决定，
    // 避免 file:// 协议下设置 crossOrigin='anonymous' 导致 createMediaElementSource 后 analyser 数据为 0
    this.audio.volume = this._volume
    this.audio.preload = 'auto'
    this._attachBufferMonitor()
  }

  // ====================================================================
  // 缓冲健康监控（自适应阈值 + 卡顿自愈）
  // ====================================================================

  /**
   * 一次性挂载缓冲监控监听器（跨 load 复用，不随切歌累积/泄漏）。
   *
   * 设计目标：
   * 1. 感知卡顿（waiting/stalled）并向 UI 广播缓冲态，替代「无任何异常反馈」；
   * 2. 依据 progress 实测吞吐自适应推算目标缓冲深度（弱网多缓、快网少缓）；
   * 3. 单次卡顿超过 STALL_RECOVER_MS 时主动恢复播放，避免永久静默卡死。
   */
  private _attachBufferMonitor(): void {
    const a = this.audio
    a.addEventListener('waiting', this._onStallStart)
    a.addEventListener('stalled', this._onStallStart)
    a.addEventListener('playing', this._onStallEnd)
    a.addEventListener('canplay', this._onStallEnd)
    a.addEventListener('progress', this._onProgress)
  }

  private _detachBufferMonitor(): void {
    const a = this.audio
    a.removeEventListener('waiting', this._onStallStart)
    a.removeEventListener('stalled', this._onStallStart)
    a.removeEventListener('playing', this._onStallEnd)
    a.removeEventListener('canplay', this._onStallEnd)
    a.removeEventListener('progress', this._onProgress)
  }

  /** 卡顿开始（waiting/stalled） */
  private _onStallStart = (): void => {
    const now = performance.now()
    if (this._stallStartedAt === 0) {
      this._stallStartedAt = now
      this._stallCount++
    }
    this._setBuffering(true)
  }

  /** 卡顿结束（playing/canplay）；超时未自愈则主动恢复 */
  private _onStallEnd = (): void => {
    if (this._stallStartedAt === 0 && !this._isBuffering) return
    const stalledFor = this._stallStartedAt > 0 ? performance.now() - this._stallStartedAt : 0
    if (stalledFor > 0) this._stallTotalMs += stalledFor
    this._stallStartedAt = 0
    this._setBuffering(false)
    if (stalledFor >= STALL_RECOVER_MS) this._recoverFromStall()
  }

  /**
   * 吞吐量采样与自适应阈值。
   *
   * ratio = 本次采样窗口内新增的「可播放秒数」/ 实际耗时 → 即「每秒能缓存多少秒音频」。
   * ratio ≥ 2 视为高速网络（目标 1s）、≥ 1.2 视为常规（目标 2s）、否则弱网（目标 4s）。
   * 目标值仅作诊断与策略参考，实际缓冲由浏览器 preload 与 Range 请求驱动。
   */
  private _onProgress = (): void => {
    const now = performance.now()
    const buffered = this._bufferedAhead()
    const dt = now - this._lastProgressAt
    if (this._lastProgressAt > 0 && dt >= PROGRESS_SAMPLE_MS) {
      const gained = buffered - this._lastBuffered
      if (gained >= 0) {
        const ratio = gained / (dt / 1e3)
        this._throughput = this._throughput > 0 ? this._throughput * 0.6 + ratio * 0.4 : ratio
        this._bufferTarget = this._throughput >= 2 ? 1 : this._throughput >= 1.2 ? 2 : 4
      }
    }
    this._lastProgressAt = now
    this._lastBuffered = buffered
  }

  /** 当前播放位置之前已缓冲的秒数 */
  private _bufferedAhead(): number {
    const b = this.audio.buffered
    if (!b || b.length === 0) return 0
    const t = this.audio.currentTime
    try {
      for (let i = 0; i < b.length; i++) {
        if (t >= b.start(i) && t <= b.end(i)) return b.end(i) - t
      }
      return Math.max(0, b.end(b.length - 1) - t)
    } catch {
      return 0
    }
  }

  private _setBuffering(buffering: boolean): void {
    if (this._isBuffering === buffering) return
    this._isBuffering = buffering
    this._emitBuffering(buffering)
  }

  /**
   * 长时间卡顿后的主动恢复。
   *
   * Chromium 在个别解码/网络异常下会停在缓冲态不再自动前进，此时重复调用 play()
   * 能重新驱动管线（readyState 已足够时通常立即续播），比整首重新 load 代价小得多。
   */
  private _recoverFromStall(): void {
    if (!this._isPlaying) return
    if (this.audio.readyState < 2) {
      logger.warn('缓冲长时间未恢复且数据不足，等待网络/磁盘读取')
      return
    }
    logger.warn(`缓冲卡顿 ${Math.round(STALL_RECOVER_MS)}ms 未自愈，尝试主动恢复播放`)
    void this.audio.play().catch((error: unknown) => {
      logger.warn('卡顿恢复播放失败：', error)
    })
  }

  // ====================================================================
  // 事件订阅
  // ====================================================================

  /** 订阅播放开始；返回取消订阅函数（插件被禁用时必须调用，否则重复订阅会累积） */
  onPlay(callback: () => void): () => void {
    this._playListeners.add(callback)
    return () => { this._playListeners.delete(callback) }
  }

  onPause(callback: () => void): () => void {
    this._pauseListeners.add(callback)
    return () => { this._pauseListeners.delete(callback) }
  }

  /**
   * 订阅播放结束事件。
   *
   * 回调参数为「刚刚结束」的歌曲（而非调用方自行读取 currentSong）。
   * 原因：store.onEnded 在分发 ended 事件后会同步执行 playNext() 切到下一首，
   * 若订阅方再读 currentSong 拿到的是下一首，导致统计错位（S1）。
   */
  onEnded(callback: (song: Song) => void): () => void {
    this._endedListeners.add(callback as () => void)
    return () => { this._endedListeners.delete(callback as () => void) }
  }

  onTimeUpdate(callback: (currentTime: number, duration: number) => void): () => void {
    this._timeUpdateListeners.add(callback)
    return () => { this._timeUpdateListeners.delete(callback) }
  }

  onError(callback: (error: string) => void): () => void {
    this._errorListeners.add(callback)
    return () => { this._errorListeners.delete(callback) }
  }

  // 派发时遍历快照：监听器在回调中退订/新增订阅不会打乱本次遍历

  /** 订阅缓冲状态变化（true=进入缓冲/卡顿，false=恢复播放） */
  onBuffering(callback: (buffering: boolean) => void): () => void {
    this._bufferingListeners.add(callback)
    return () => { this._bufferingListeners.delete(callback) }
  }

  /**
   * 派发时遍历快照：监听器在回调中退订/新增订阅不会打乱本次遍历。
   *
   * 每个订阅回调都单独 try/catch 隔离（插件边界防护的关键一环）：
   * store 与插件共享同一批事件，若插件回调抛错且未在此拦截，异常会沿
   * `_emitPlay → play().then` 传导到 `.catch`，被误判为「播放失败」并停播、
   * 弹出错误提示——即插件异常直接污染播放核心，违反模块边界隔离要求。
   */
  private _safeDispatch(callback: (...args: unknown[]) => void, label: string, args: unknown[]): void {
    try {
      callback(...args)
    } catch (error) {
      logger.warn(`[AudioService] ${label} 订阅回调异常（已隔离，不影响播放）:`, error)
    }
  }

  private _emitPlay(): void {
    for (const cb of [...this._playListeners]) this._safeDispatch(cb, 'onPlay', [])
  }

  private _emitPause(): void {
    for (const cb of [...this._pauseListeners]) this._safeDispatch(cb, 'onPause', [])
  }

  private _emitEnded(endedSong: Song): void {
    for (const cb of [...this._endedListeners]) this._safeDispatch((s) => cb(s as Song), 'onEnded', [endedSong])
  }

  private _emitTimeUpdate(currentTime: number, duration: number): void {
    for (const cb of [...this._timeUpdateListeners]) this._safeDispatch((ct, d) => cb(ct as number, d as number), 'onTimeUpdate', [currentTime, duration])
  }

  private _emitError(error: string): void {
    for (const cb of [...this._errorListeners]) this._safeDispatch((e) => cb(e as string), 'onError', [error])
  }

  private _emitBuffering(buffering: boolean): void {
    for (const cb of [...this._bufferingListeners]) this._safeDispatch((b) => cb(b as boolean), 'onBuffering', [buffering])
  }

  // ====================================================================
  // 本地文件 → Blob objectURL（P-无声/无频谱 根因修复）
  // ====================================================================

  /**
   * 读取本地音频文件全部字节，供构造同源 Blob objectURL。
   *
   * 经由主进程 IPC（fs:read-audio-file，路径白名单校验）读取，避免渲染进程
   * 直接触碰文件。文件不存在 / 越权 / 读取失败返回 null（调用方回退 local-media://）。
   */
  private async _readLocalFileBytes(filePath: string): Promise<ArrayBuffer | null> {
    const api = window.electronAPI
    if (!api?.readAudioFile) return null
    try {
      return await api.readAudioFile(filePath)
    } catch {
      return null
    }
  }

  /** 撤销旧的 blob objectURL（切歌 / 重载 / destroy 时调用，避免内存泄漏） */
  private _revokeBlobUrl(): void {
    if (this._blobObjectUrl) {
      URL.revokeObjectURL(this._blobObjectUrl)
      this._blobObjectUrl = null
    }
  }

  // ====================================================================
  // 播放控制
  // ====================================================================

  setCrossfadeDuration(duration: number): void {
    this._crossfadeDuration = Math.max(0, Math.min(duration, 10))
  }

  /**
   * 加载并解析歌曲。
   *
   * @returns true 表示本次加载完成后仍是当前有效加载；false 表示过程中已被后续 load() 顶替
   */
  async load(song: Song): Promise<boolean> {
    // 顶替上一次未完成的加载：其 oncanplaythrough/onerror 会被本次覆写而永不触发，
    // 若不主动结束，调用方的 await 将永久挂起（快速切歌时状态卡死在上一首）
    const token = ++this._loadToken
    this._pendingLoad?.resolve(false)

    // 旧引擎能力守卫：Chromium 解不了 WMA / APE / DSD / MKA 等（见 LEGACY_UNSUPPORTED_EXTS）。
    // 原路径要等 <audio> onerror 才报一个 "无法加载音频文件"，且本地文件会先白读全文件字节
    // （DSD/APE 单曲可达数百 MB）。这里在读取前 fail-fast：弹一次可操作的引导提示后放弃，
    // 返回 false 与「被顶替」同语义（调用方放弃本次加载；错误经 onError → store 弹 toast）。
    const isRemoteSrc = /^(https?|blob|data):/i.test(song.path)
    if (!isRemoteSrc && isLegacyUnsupported(song.path)) {
      const ext = extensionOf(song.path).slice(1).toUpperCase()
      logger.warn(`旧 Web Audio 引擎不支持 ${ext} 格式，fail-fast：${song.path}`)
      this._currentSong = song
      this._duration = 0
      this._audioSrc = ''
      this._revokeBlobUrl()
      this._emitError(
        `${ext} 格式需 mpv 引擎解码：请到 设置 → 音质与输出 将播放引擎切换为 mpv（旧 Web Audio 引擎不支持 WMA / APE / DSD 等格式）`,
      )
      return false
    }

    // 交叉淡入淡出：如果正在播放且淡入淡出时长 > 0，则在加载新歌曲前淡出当前音量
    // 同时记录淡出起始时间，让后续 play() 能据此执行对称的淡入
    let crossfadeTriggered = false
    if (this.audioContext && this.gainNode && this._isPlaying && this._crossfadeDuration > 0) {
      const now = this.audioContext.currentTime
      // 将当前音量线性淡出到 0
      this.gainNode.gain.setValueAtTime(this._effectiveGain(), now)
      this.gainNode.gain.linearRampToValueAtTime(0, now + this._crossfadeDuration)
      // 标记已触发淡出，play() 中据此执行淡入（不能用 0，否则 play 判定永不成立）
      this._crossfadeStartTime = now
      crossfadeTriggered = true
    }

    this._currentSong = song
    // 本地文件必须经 local-media:// 协议加载：dev 下页面来自 http 源，
    // 直接给 file:// 会被 Chromium 的 URL 安全校验拦下（见 src/main/media-protocol.ts）
    const isRemote = /^(https?|blob|data):/i.test(song.path)
    // 远程（http/https）走 crossOrigin='anonymous'；本地走 blob:（同源，无需 CORS）
    this.audio.crossOrigin = isRemote ? 'anonymous' : null
    if (isRemote) {
      // 远程 / 内存来源：直接用原 path
      this._revokeBlobUrl()
      this.audio.src = song.path
      this._audioSrc = this.audio.src
    } else {
      // 本地文件：P-无声/无频谱 根因修复。
      // local-media:// 与页面跨源，createMediaElementSource 后媒体源 tainted，
      // Web Audio 图（source→EQ→gain→analyser→destination）输出恒 0 → 无声 + 无频谱。
      // 改为读全文件字节 → Blob → objectURL（blob: 继承页面 origin，同源不 tainted），
      // Web Audio 图正常工作，声音与频谱同时恢复。
      const bytes = await this._readLocalFileBytes(song.path)
      // destroy() / 后续 load() 可能在读文件期间发生：此时代数令牌已变化，
      // 不能再写 src / _audioSrc，否则销毁后的实例会“复活”成可播放状态。
      if (token !== this._loadToken) return false
      if (bytes === null) {
        // 文件不可读（被删除 / 越权）：回退 local-media:// 让 <audio> 报 onerror，
        // 保留原有错误上报路径，不因修复引入新的静默失败
        this._revokeBlobUrl()
        this.audio.src = toMediaUrl(song.path)
        this._audioSrc = this.audio.src
      } else {
        const mime = audioMimeOf(song.path)
        this._revokeBlobUrl()
        const blob = new Blob([bytes], { type: mime })
        this._blobObjectUrl = URL.createObjectURL(blob)
        this.audio.src = this._blobObjectUrl
        this._audioSrc = this._blobObjectUrl
      }
    }
    this._currentTime = 0
    // 清掉上一首时长：否则在新曲加载完成前 seek() 会拿旧时长夹紧
    this._duration = 0
    // 切歌时重置缓冲态与卡顿锚点，避免上一首的卡顿统计污染新一首
    this._isBuffering = false
    this._stallStartedAt = 0
    if (!crossfadeTriggered) {
      // 未触发淡出时清零，避免上一曲的标记污染本次 play
      this._crossfadeStartTime = 0
    }

    // 在绑定新监听器前，先移除旧监听器（防止 load() 多次调用时监听器累积）
    // 使用命名函数以便可以精确移除
    const onTimeUpdate = () => {
      const cue = this._cueInfo()
      const abs = this.audio.currentTime
      if (cue) {
        const dur = this._cueAdjustedDuration(this.audio.duration)
        const rel = Math.max(0, Math.min(dur > 0 ? dur : Number.POSITIVE_INFINITY, abs - cue.start))
        this._currentTime = rel
        this._duration = dur
        this._emitTimeUpdate(rel, dur)
        // 到达分轨终点：暂停并派发结束（触发下一首），只触发一次
        if (cue.end !== Number.POSITIVE_INFINITY && abs >= cue.end - 0.05 && !this._cueFinished) {
          this._cueFinished = true
          this.audio.pause()
          this._isPlaying = false
          this._emitEnded(this._currentSong ?? { id: '', path: '', title: '', artist: '', album: '', duration: 0, addedAt: 0, updatedAt: 0 })
        }
        return
      }
      this._currentTime = abs
      this._duration = this.audio.duration
      this._emitTimeUpdate(this._currentTime, this._duration)
    }
    const onEnded = () => {
      this._isPlaying = false
      // 捕获「刚结束」的歌曲快照：分发后 store.onEnded 会同步切到下一首，
      // 订阅方若再读 currentSong 将得到下一首（S1 错位根源）。
      // _currentSong 理论上不会为 null（load() 已设置），但用 ?? 防御类型约束
      this._emitEnded(this._currentSong ?? { id: '', path: '', title: '', artist: '', album: '', duration: 0, addedAt: 0, updatedAt: 0 })
    }

    const bindPlaybackListeners = (): void => {
      // 先移除旧监听器再添加，确保不会累积
      this.audio.removeEventListener('timeupdate', onTimeUpdate)
      this.audio.removeEventListener('ended', onEnded)
      this.audio.addEventListener('timeupdate', onTimeUpdate)
      this.audio.addEventListener('ended', onEnded)
    }

    const loaded = await new Promise<boolean>((resolve, reject) => {
      this._pendingLoad = { token, resolve }
      let finished = false
      let fallbackTimer: ReturnType<typeof setTimeout> | null = null

      const finish = (value: boolean): void => {
        if (finished) return
        finished = true
        if (fallbackTimer !== null) {
          clearTimeout(fallbackTimer)
          fallbackTimer = null
        }
        resolve(value)
      }
      const fail = (error: Error): void => {
        if (finished) return
        finished = true
        if (fallbackTimer !== null) {
          clearTimeout(fallbackTimer)
          fallbackTimer = null
        }
        reject(error)
      }

      this.audio.oncanplaythrough = () => {
        // 已被后续切歌顶替：不写状态、不挂监听器，直接放行
        if (token !== this._loadToken) {
          finish(false)
          return
        }
        this._duration = this._cueAdjustedDuration(this.audio.duration)
        bindPlaybackListeners()
        // 元数据就绪即广播初始进度/时长：否则用户快速暂停时 store.duration 仍为 0，
        // 进度条按 ratio * 0 计算 seek 恒为 0，拖拽完全失效
        this._emitTimeUpdate(this._currentTime, this._duration)
        finish(true)
      }
      this.audio.onerror = () => {
        // 被顶替时的报错属于已废弃的加载，不上报也不抛出，避免误触发重试逻辑
        if (token !== this._loadToken) {
          finish(false)
          return
        }
        const msg = this.audio.error?.message || '无法加载音频文件'
        this._emitError(msg)
        fail(new Error(msg))
      }

      // 兜底：部分格式 / 网络盘上 canplaythrough 可能永不触发（readyState 已足够但无事件），
      // 仅靠事件会让 load() 永久挂起、切歌卡死。
      // 每 1.2s 检查一次：readyState≥2 视为可用并补齐监听器；最多等约 9.6s，
      // 仍未就绪则返回 false（避免慢速远程源被 1.2s 过早判死）。
      let fallbackAttempts = 0
      const armFallback = (): void => {
        fallbackTimer = setTimeout(() => {
          fallbackTimer = null
          if (token !== this._loadToken) {
            finish(false)
            return
          }
          if (this.audio.readyState >= 2) {
            this._duration = this._cueAdjustedDuration(this.audio.duration)
            bindPlaybackListeners()
            // 与 oncanplaythrough 分支一致：就绪即同步时长，避免暂停态 seek 恒为 0
            this._emitTimeUpdate(this._currentTime, this._duration)
            finish(true)
            return
          }
          fallbackAttempts++
          if (fallbackAttempts >= 8) {
            finish(false)
            return
          }
          armFallback()
        }, 1200)
      }
      armFallback()

      this.audio.load()
    })

    // 只清理属于自己的挂起项，避免抹掉更新的那一条
    if (this._pendingLoad?.token === token) this._pendingLoad = null
    // CUE 虚拟曲目：媒体就绪后先定位到分轨起点，再允许播放
    this._cueFinished = false
    if (loaded) {
      const cue = this._cueInfo()
      if (cue && cue.start > 0) {
        try { this.audio.currentTime = cue.start } catch { /* 未可定位：按整轨从头播放 */ }
      }
      if (cue) this._currentTime = 0
    }
    return loaded
  }

  /**
   * 开始播放。
   *
   * @returns 是否真正开始播放。两种失败都返回 false：
   *          - 未加载音频（无 src）：不派发任何事件，只能靠返回值获知；
   *          - 元素 play() 被拒：同时派发 onError 事件。
   *          原实现返回 void，调用方无法区分「已开始」与「静默失败」，
   *          只能绕过返回值乐观置位，遇到无事件的失败路径就会留下幽灵播放态。
   */
  play(song?: Song): Promise<boolean> {
    if (!this._audioSrc) return Promise.resolve(false)
    return this.audio.play().then(() => {
      // 把 svc.currentSong 对齐到调用方传入的 song（或回退到已加载的 _currentSong）。
      // 重启后 svc._currentSong 为 null（AudioService 是模块单例、不持久化），
      // 若不对齐，store.play() 的 alreadyLoaded 判定 `svc.currentSong?.id === currentSong.id`
      // 因 svc 侧为 null 恒为 false，退化成 load() 重设 src，暂停进度归零。
      this._currentSong = song ?? this._currentSong
      this._isPlaying = true
      this._initAudioContext()
      // 每次播放都重试一次：首次 resume 可能被自动播放策略拒掉，
      // 而 _initAudioContext 有 `if (this.audioContext) return` 的短路，
      // 不在这里补的话一次失败即本次会话永久无声
      this._ensureContextRunning()
      // 交叉淡入：仅当 load() 中触发过淡出（_crossfadeStartTime > 0）且时长 > 0 时执行 ramp
      if (
        this.audioContext &&
        this.gainNode &&
        this._crossfadeStartTime > 0 &&
        this._crossfadeDuration > 0
      ) {
        const now = this.audioContext.currentTime
        const target = this._effectiveGain()
        this.gainNode.gain.setValueAtTime(0, now)
        this.gainNode.gain.linearRampToValueAtTime(target, now + this._crossfadeDuration)
        // ramp 完成后清零，防止后续手动 play() 再次误触发
        this._crossfadeStartTime = 0
      }
      this._emitPlay()
      return true
    }).catch((err) => {
      this._emitError(err instanceof Error ? err.message : '播放失败')
      return false
    })
  }

  pause(): void {
    this.audio.pause()
    this._isPlaying = false
    this._emitPause()
  }

  /**
   * 跳转到指定位置。
   *
   * @returns 实际落地（已夹紧到 [0, duration]）的位置；音频未就绪或入参非法时返回 null，
   *          表示本次 seek 被忽略，调用方不应据此更新进度
   */
  /** 旧引擎 CUE 支持：当前曲目的分轨区间（结束未知时 end 为 Infinity） */
  private _cueInfo(): { start: number; end: number } | null {
    const s = this._currentSong
    if (!s?.cuePath) return null
    const start = Number.isFinite(s.cueStartSec) ? Math.max(0, s.cueStartSec as number) : 0
    const end = Number.isFinite(s.cueEndSec) && (s.cueEndSec as number) > start
      ? (s.cueEndSec as number)
      : Number.POSITIVE_INFINITY
    return { start, end }
  }

  /** CUE 曲目的分轨时长；非 CUE 返回整轨时长 */
  private _cueAdjustedDuration(audioDuration: number): number {
    const cue = this._cueInfo()
    if (!cue) return audioDuration
    if (cue.end !== Number.POSITIVE_INFINITY) return cue.end - cue.start
    return Math.max(0, (Number.isFinite(audioDuration) ? audioDuration : 0) - cue.start)
  }

  seek(time: number): number | null {
    // 未加载音频或时长非法时直接忽略：此时 _duration 为 0/NaN，
    // 夹紧后会把 (0, 0) 广播给 store，把 duration 清零导致进度条彻底失效
    if (!this.audio.src || !Number.isFinite(this._duration) || this._duration <= 0) return null
    // 非有限入参无法夹紧（Math.min(NaN, x) 仍为 NaN）：忽略，避免把 NaN 写进
    // audio.currentTime 与 store，让进度条渲染成 NaN
    if (!Number.isFinite(time)) return null
    const next = Math.max(0, Math.min(time, this._duration))
    // CUE 虚拟曲目：对外是分轨内时间，audio 元素需定位到整轨绝对位置
    const cue = this._cueInfo()
    this.audio.currentTime = cue ? cue.start + next : next
    this._currentTime = next
    this._emitTimeUpdate(next, this._duration)
    return next
  }

  /** 静音时增益应为 0，否则取当前音量（供 crossfade 这类需要读目标值的场景使用） */
  private _effectiveGain(): number {
    return this._isMuted ? 0 : this._volume
  }

  /**
   * 把 `_isMuted` / `_volume` 同步到两条并行的静音通路上。
   *
   * 元素级 audio.muted 与增益节点都能静音，且 audio.muted 作用在链路更上游
   * （实测 Electron 31 / Chromium 126：muted 时 MediaElementAudioSourceNode 输出恒为 0）。
   * 二者必须由同一份状态驱动，否则会出现「图标显示有声、实际仍静音」——
   * 例如先静音、再拖动音量条：原实现只更新增益，元素级 muted 仍为 true，拖完依旧无声。
   */
  private _applyMuteVolume(): void {
    this.audio.muted = this._isMuted
    // AudioContext 未初始化时（首次播放前），只更新内部状态，等 _initAudioContext 时同步
    if (this.audioContext && this.gainNode) {
      this.gainNode.gain.setValueAtTime(this._effectiveGain(), this.audioContext.currentTime)
    }
  }

  /**
   * 设置音量。
   *
   * @returns 实际落地（已夹紧到 [0, 1]）的音量；入参非法时返回 null，
   *          表示本次设置被忽略，调用方不应据此更新进度
   */
  setVolume(volume: number): number | null {
    // 非有限入参无法夹紧（Math.min(NaN, x) 仍为 NaN）：忽略，避免把 NaN 写进
    // audio.volume 与 store，让音量条渲染成 NaN
    if (!Number.isFinite(volume)) return null
    this._volume = Math.max(0, Math.min(1, volume))
    this.audio.volume = this._volume
    this._isMuted = this._volume === 0
    // 音量回到非 0 时同时解除元素级静音，否则拖动音量条无法恢复声音
    this._applyMuteVolume()
    return this._volume
  }

  /**
   * 切换静音。
   *
   * @returns 切换后实际落地的静音状态；调用方应据此更新镜像状态，
   *          而不是自行取反（两侧各自取反只在初始状态一致时才不漂移）
   */
  toggleMute(): boolean {
    this._isMuted = !this._isMuted
    // 同时写元素级 muted 与增益：只写前者时，若增益此前被 setVolume(0) 压到 0，
    // 取消静音后会依旧无声
    this._applyMuteVolume()
    return this._isMuted
  }

  // ====================================================================
  // EQ 控制
  // ====================================================================

  private _initAudioContext(): void {
    if (this.audioContext) return
    const AudioContextCtor = (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)
    this.audioContext = new AudioContextCtor()
    this.sourceNode = this.audioContext!.createMediaElementSource(this.audio)
    this.gainNode = this.audioContext!.createGain()
    this.analyser = this.audioContext!.createAnalyser()
    this.analyser.fftSize = 256

    // 创建 10 段 EQ 滤波器
    this.eqFilters = EQ_FREQUENCIES.map((freq) => {
      const filter = this.audioContext!.createBiquadFilter()
      filter.type = freq === 32 ? 'lowshelf' : freq === 16000 ? 'highshelf' : 'peaking'
      filter.frequency.value = freq
      filter.gain.value = 0
      filter.Q.value = 1.4
      return filter
    })

    // 连接：source → EQ filters → analyser → gain → destination
    // analyser 必须接在 gainNode 上游（EQ 出口侧）：
    // gainNode.gain 是最终音量/静音控制，若 analyser 在其下游，
    // 用户静音或音量=0 时 analyser 拿到全零 → 频谱/波形恒静止（“播放时可视化看不到”的根因）。
    // 旁路后 analyser 始终能反映当前信号，gainNode 单独控制实际输出音量。
    let chain: AudioNode = this.sourceNode
    this.eqFilters.forEach((filter) => {
      chain.connect(filter)
      chain = filter
    })
    chain.connect(this.analyser)
    this.analyser.connect(this.gainNode)
    this.gainNode.connect(this.audioContext!.destination)

    // 初始化时一并同步元素级静音，保证两条通路上电即一致
    this._applyMuteVolume()
  }

  /**
   * 确保 AudioContext 处于 running，否则尝试恢复。
   *
   * Electron/Chromium 下上下文创建后默认 suspended；resume() 又可能被自动播放策略
   * 或音频设备异常拒掉。该方法可反复调用（已在 running 时是空操作），
   * 因此由 play() 每次触发，使被拒后有重试机会。
   */
  private _ensureContextRunning(): void {
    const context = this.audioContext
    if (!context || context.state === 'running') return
    context.resume().catch((error: unknown) => {
      // 不处理会留下未捕获的 Promise rejection，且表现为「界面显示播放中但无声」，无从排查
      logger.warn('AudioContext.resume() 失败，可能出现无声：', error)
    })
  }

  setPreset(preset: EQPreset): void {
    const gains = EQ_PRESETS[preset]
    this.eqFilters.forEach((filter, i) => {
      filter.gain.value = gains[i] || 0
    })
  }

  setBand(index: number, gain: number): void {
    if (index >= 0 && index < this.eqFilters.length) {
      this.eqFilters[index].gain.value = Math.max(-12, Math.min(12, gain))
    }
  }

  /**
   * 频谱数据（0~255）。
   *
   * 注意：返回的是内部复用缓冲，调用方必须即取即用，不可保存引用跨帧比较。
   */
  getAnalyserData(): Uint8Array {
    if (!this.analyser) return EMPTY_AUDIO_DATA
    const size = this.analyser.frequencyBinCount
    let buf = this._freqBuffer
    // 仅在尺寸变化时重建（fftSize 被调整），其余帧复用同一块内存
    if (!buf || buf.length !== size) {
      buf = new Uint8Array(size)
      this._freqBuffer = buf
    }
    this.analyser.getByteFrequencyData(buf)
    return buf
  }

  /**
   * 波形数据（0~255，中心值 128）。
   *
   * 注意：返回的是内部复用缓冲，调用方必须即取即用，不可保存引用跨帧比较。
   */
  getWaveformData(): Uint8Array {
    if (!this.analyser) return EMPTY_AUDIO_DATA
    const size = this.analyser.fftSize
    let buf = this._waveBuffer
    if (!buf || buf.length !== size) {
      buf = new Uint8Array(size)
      this._waveBuffer = buf
    }
    this.analyser.getByteTimeDomainData(buf)
    return buf
  }

  // ====================================================================
  // Getter
  // ====================================================================

  get isPlaying(): boolean {
    return this._isPlaying
  }

  get currentTime(): number {
    return this._currentTime
  }

  get duration(): number {
    return this._duration
  }

  get volume(): number {
    return this._volume
  }

  get isMuted(): boolean {
    return this._isMuted
  }

  get currentSong(): Song | null {
    return this._currentSong
  }

  /** 当前是否处于缓冲/卡顿状态 */
  get isBuffering(): boolean {
    return this._isBuffering
  }

  /** 播放位置前方已缓冲秒数（供 UI 绘制缓冲进度与验收量化） */
  get bufferedAhead(): number {
    return this._bufferedAhead()
  }

  /**
   * 缓冲健康快照（验收/诊断用，不参与播放逻辑）。
   *
   * - throughput：实测吞吐（每秒可缓存音频秒数），< 1 表示弱网；
   * - bufferTarget：按吞吐自适应推算的目标缓冲秒数（弱网调大、快网调小）；
   * - stallCount / stallTotalMs：本次会话卡顿次数与累计时长，用于量化「无卡顿」验收。
   */
  getBufferStats(): {
    throughput: number
    bufferTarget: number
    bufferedAhead: number
    isBuffering: boolean
    stallCount: number
    stallTotalMs: number
  } {
    return {
      throughput: Math.round(this._throughput * 100) / 100,
      bufferTarget: this._bufferTarget,
      bufferedAhead: Math.round(this._bufferedAhead() * 100) / 100,
      isBuffering: this._isBuffering,
      stallCount: this._stallCount,
      stallTotalMs: Math.round(this._stallTotalMs),
    }
  }

  /** 重置卡顿累计（用于新一轮验收测试的基线归零） */
  resetBufferStats(): void {
    this._stallCount = 0
    this._stallTotalMs = 0
    this._throughput = 0
    this._bufferTarget = 2
  }

  /**
   * 音频元素是否已持有可用的 src（load 完成、尚未 destroy）。
   * 供 store 判断「同一首歌暂停后恢复」时是否可跳过 load()，
   * 避免重设 src 导致进度归零。
   * 使用内部 _audioSrc（load() 时同步记录）而非 audio.src，
   * 因 audio.src 在 happy-dom 下可能不反映 load() 的赋值。
   */
  audioSrcReady(): boolean {
    return !!this._audioSrc
  }

  /** R5：旧 Web Audio 引擎始终视为已连接（无独立子进程） */
  isEngineConnected(): boolean { return true }

  /** R5：旧 Web Audio 引擎无连接态翻转（恒已连接），提供 no-op 订阅以对齐契约 */
  onStateChange(_callback: () => void): () => void { return () => {} }

  /**
   * 可视化诊断探针：供可视化页把「静默/空白」变成可自查状态。
   *
   * 本地音频源分两条：
   * - blob  同源（fs:read-audio-file 读成功）→ Web Audio 图正常出频谱；
   * - local-media 跨源（读取失败回退，如 >512MB 大文件 / 越权）→ createMediaElementSource
   *   被 taint，分析器输出恒 0 → 「有声音但频谱空白」。本探针让该分叉在 UI 可见。
   */
  getVisualizerDiagnostic(): {
    sourceType: 'none' | 'blob' | 'local-media' | 'remote'
    analyserReady: boolean
    contextRunning: boolean
    hasSignal: boolean
    playing: boolean
  } {
    let sourceType: 'none' | 'blob' | 'local-media' | 'remote' = 'none'
    const src = this._audioSrc
    if (src) {
      if (src.startsWith('blob:')) sourceType = 'blob'
      else if (src.startsWith('local-media:')) sourceType = 'local-media'
      else sourceType = 'remote'
    }
    const dataArray = this.getAnalyserData()
    let hasSignal = false
    for (let i = 0; i < dataArray.length; i++) {
      if (dataArray[i] >= 2) { hasSignal = true; break }
    }
    return {
      sourceType,
      analyserReady: !!this.analyser,
      contextRunning: this.audioContext?.state === 'running',
      hasSignal,
      playing: this._isPlaying,
    }
  }

  // ====================================================================
  // 生命周期
  // ====================================================================

  destroy(): void {
    this.pause()
    // 结束可能挂起的 load()，避免销毁后调用方仍停在 await 上
    this._loadToken++
    this._pendingLoad?.resolve(false)
    this._pendingLoad = null
    // P-无声/无频谱：释放本地文件 Blob objectURL（切歌/销毁时回收内存）
    this._revokeBlobUrl()
    // 卸载缓冲监控监听器 + 清空缓冲订阅（跨实例防泄漏）
    this._detachBufferMonitor()
    this._bufferingListeners.clear()
    this.audio.src = ''
    this._audioSrc = ''
    // P1-6：清掉 load() 中赋值的内联事件属性，防止 destroy 后
    // 再次 load() 时与已有 addEventListener 监听器叠加（oncanplaythrough/onerror 重复绑定）
    this.audio.oncanplaythrough = null
    this.audio.onerror = null
    this.eqFilters.forEach((f) => f.disconnect())
    this.sourceNode?.disconnect()
    this.gainNode?.disconnect()
    this.analyser?.disconnect()
    this.audioContext?.close()
    this.audioContext = null
    this.sourceNode = null
    this.gainNode = null
    this.analyser = null
  }
}

export default AudioService
