/**
 * Zustand Store - 音频播放状态
 *
 * 与 AudioService 紧密集成：
 * - play/pause/seek/setVolume 直接调用 AudioService 实例
 * - onPlay/onPause/onEnded/onTimeUpdate 由 AudioService 回调驱动
 * - playNext/playPrev 从 queueStore 获取下一首并自动加载播放
 */

import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { PlayingState, EQBand, EQPreset, Song } from '@/types'
import { AudioService } from '@/services/AudioService'
import { MpvAudioService } from '@/services/MpvAudioService'
import type { IAudioService } from '@/services/IAudioService'
import { useQueueStore } from './queueStore'
import { useUIStore } from './uiStore'
import { EQ_PRESETS } from '@/utils/eqPresets'
import { err } from '@/utils/helpers'
import { createStoreStorage } from '@/utils/storeStorage'

// RAF 节流引用（模块级，避免在组件内创建）
let rafTimerRef: number | null = null
// 尚未落地的进度写入：只保留最新一次，配合上面的 RAF 形成「合并到每帧一次」的节流
let pendingTime: { currentTime: number; duration: number } | null = null

// 全局播放服务单例（确保播放器在整个应用中共享）
let audioServiceInstance: IAudioService | null = null

/**
 * F-02: 歌曲加载完成 hook，由 App.tsx 注入 ResumePlugin.resumePlayback()。
 * 在 play/playNext/playPrev 成功 load 后触发，以便插件尝试恢复上次播放位置。
 */
type SongLoadedHook = (song: Song) => void | Promise<void>
let _onSongLoadedHook: SongLoadedHook | null = null

export function setSongLoadedHook(hook: SongLoadedHook | null): void {
  _onSongLoadedHook = hook
}

/** 引擎选择键：设置页可写入 'legacy' 一键回退旧 Web Audio 引擎 */
export const AUDIO_ENGINE_STORAGE_KEY = 'qingyan.audio-engine'

export function getAudioService(): IAudioService {
  if (!audioServiceInstance) {
    let engine = 'mpv'
    try {
      engine = localStorage.getItem(AUDIO_ENGINE_STORAGE_KEY) || 'mpv'
    } catch {
      // 隐私模式/无 localStorage 时默认 mpv
    }
    audioServiceInstance = engine === 'legacy' ? new AudioService() : new MpvAudioService()
    bindAudioEvents()
  }
  return audioServiceInstance
}

/**
 * 启动时把持久化的音频设置下发到当前引擎。
 *
 * 修复：音量 / 静音 / EQ / 跨淡出此前只存在于 store（localStorage），引擎侧始终是默认值
 *（mpv 影子音量 0.8、EQ 全平），表现为「重启后音量条显示 30% 但实际以 80% 播放、
 * 已启用的 EQ 预设失效」，直到用户再次拖动音量条 / 切换 EQ 才被纠正。
 */
export function applyPersistedAudioSettings(): void {
  const s = useAudioStore.getState()
  const svc = getAudioService()
  // 音量：服务内部已钳制到 [0,1] 并同步静音状态
  svc.setVolume(s.volume)
  // 静音：服务只有 toggle 语义，与目标态不一致时切换一次
  if (svc.isMuted !== s.isMuted) svc.toggleMute()
  svc.setCrossfadeDuration(s.crossfadeDuration)
  if (s.eqEnabled) {
    // 启用时按「当前预设 + 保存的频段」重放，避免滑条显示与声音不一致
    const gains = EQ_PRESETS[s.eqPreset]
    svc.setPreset(s.eqPreset)
    s.eqBands.forEach((band, i) => {
      if (!gains || gains[i] !== band.gain) svc.setBand(i, band.gain)
    })
  } else {
    // 未启用必须真正旁路：0 dB 全平（mpv 侧 af 清空为真旁路）
    svc.setPreset('default')
  }
}

/**
 * 将 AudioService 的事件绑定到 store actions
 * 仅在 singleton 创建时调用一次
 */
function bindAudioEvents(): void {
  const svc = audioServiceInstance!

  svc.onPlay(() => {
    useAudioStore.getState().onPlay()
  })
  svc.onPause(() => {
    useAudioStore.getState().onPause()
  })

  svc.onEnded(() => {
    useAudioStore.getState().onEnded()
  })

  svc.onTimeUpdate((currentTime, duration) => {
    useAudioStore.getState().onTimeUpdate(currentTime, duration)
  })

  // R5：引擎连接态翻转（首启冷启动 1-3s）时更新 store.engineReady
  const syncEngineReady = () => {
    useAudioStore.setState({ engineReady: svc.isEngineConnected() })
  }
  syncEngineReady()
  svc.onStateChange?.(syncEngineReady)

  svc.onError((error) => {
    err('[AudioService] playback error:', error)
    useAudioStore.getState().onPause()
    // 将播放/加载失败广播到 UI，避免生产环境静默
    const currentSong = useAudioStore.getState().currentSong
    const title = currentSong?.title || '未知歌曲'
    useUIStore.getState().pushAudioError(`无法播放《${title}》：${error}`)
  })
}

// P-可视化不可见（构建版“有声但效果空白”）：本地歌曲若因 fs:read-audio-file 失败
// （文件不在已授权目录 / 单首 >512MB / 读取异常）会静默回退跨源 local-media:// 加载——
// Chromium 安全策略下 createMediaElementSource 被 taint，Web Audio 分析器恒 0，
// 7 种可视化效果全部落入慢速待机、画布近乎空白。原实现该回退完全无提示，用户无从排查。
// 现改为「每首歌一次」的可见提示（同曲反复切歌不重复骚扰），口径与可视化页诊断面板一致。
const localMediaFallbackNotified = new Set<string>()
export function notifyLocalMediaFallbackIfAny(song: Song): void {
  if (localMediaFallbackNotified.has(song.id)) return
  const diag = getAudioService().getVisualizerDiagnostic()
  if (diag.sourceType !== 'local-media') return
  localMediaFallbackNotified.add(song.id)
  useUIStore.getState().pushAudioError?.(
    `《${song.title}》以跨源模式播放：声音正常但可视化效果不可见。常见原因：文件不在已添加的曲库目录，或单首超过 512MB。把该歌曲放入已添加文件夹（单首 ≤512MB）后重播即可恢复效果。`
  )
}

interface AudioStore extends PlayingState {
  // EQ 相关
  eqEnabled: boolean
  eqPreset: EQPreset
  eqBands: EQBand[]
  crossfadeDuration: number
  /** 内部字段：playNext 递归尝试计数，防止栈溢出 */
  _playNextAttempts: number
  /** 队列耗尽标志：onEnded 自动续播到队尾时无下一首可播，UI 据此显示提示 */
  queueExhausted: boolean

  // Actions
  setSong: (song: Song | null) => void
  play: () => Promise<void>
  pause: () => void
  seek: (time: number) => void
  setVolume: (volume: number) => void
  toggleMute: () => void
  /** R5：mpv 引擎是否已连接（首启冷启动期 false，UI 据此提示「正在初始化音频引擎…」） */
  engineReady: boolean
  /** 播放下一首（从队列获取）；manual=true 为用户手动切歌（P4：单曲循环下切到下一首） */
  playNext: (options?: { manual?: boolean }) => void
  /** 播放上一首（从队列获取）；manual=true 为用户手动切歌（P7：单曲循环下回退上一首） */
  playPrev: (options?: { manual?: boolean }) => void
  setEQEnabled: (enabled: boolean) => void
  setEQPreset: (preset: EQPreset) => void
  setEQBand: (index: number, gain: number) => void
  setCrossfadeDuration: (duration: number) => void
  onTimeUpdate: (currentTime: number, duration: number) => void
  onPlay: () => void
  onPause: () => void
  onEnded: () => void
  /** 销毁 AudioService（应用退出时调用） */
  destroy: () => void
}

export const useAudioStore = create<AudioStore>()(
  persist(
    (set, get) => ({
      // 初始状态
      isPlaying: false,
      currentTime: 0,
      duration: 0,
      volume: 0.8,
      isMuted: false,
      currentSong: null,
      eqEnabled: false,
      eqPreset: 'default',
      eqBands: Array(10).fill({ frequency: 0, gain: 0 }),
      crossfadeDuration: 0,
      _playNextAttempts: 0,
      queueExhausted: false,
      // R5：引擎连接态，首启冷启动期为 false，mpv IPC 建立后翻转
      engineReady: false,

      // P3（播放模式审核）：用户主动点歌时复位 queueExhausted——此前该标志仅在
      // playNext 成功后清零，残留 true 期间下一次自然队尾不会重现「播放列表已结束」Toast
      setSong: (song) => set({ currentSong: song, queueExhausted: false }),

      play: async () => {
        const svc = getAudioService()
        let { currentSong } = get()
        if (!currentSong) return
        // 历史缺陷修复：迷你窗口曾把空 path 的镜像 currentSong 写回共享持久化，
        // 重启后音源路径缺失 → load 必然失败（表现为点播放静音、按钮无反应）。
        // 队列里保存着完整快照，按 id 补回路径；补不到再走正常加载报错提示。
        if (!currentSong.path) {
          const queued = useQueueStore.getState().items.find(
            (item) => item.song.id === currentSong?.id && item.song.path,
          )
          if (queued) {
            currentSong = queued.song
            set({ currentSong })
          }
        }

        try {
          // 同一首歌暂停后恢复播放时跳过 load()：load 会重设 src 使进度归零，
          // 原实现无条件 load 让「暂停→播放」退化成「整首从头加载」。
          // 换歌（currentSong 已变）仍走 load；服务侧有 src 且非空才跳过。
          const alreadyLoaded = svc.currentSong?.id === currentSong.id && svc.audioSrcReady()
          if (alreadyLoaded) {
            set({ _playNextAttempts: 0, queueExhausted: false })
            void svc.play(currentSong).then((started) => {
              set({ isPlaying: started })
              if (started) void _onSongLoadedHook?.(currentSong)
            })
            return
          }
          // 已被后续切歌顶替时 load 返回 false：放弃本次写入，避免旧歌抢占播放状态
          if (!(await svc.load(currentSong))) return
          // 手动播放成功：上一轮自动续播的失败计数作废，避免残留计数让后续续播被误判为 exhausted
          set({ _playNextAttempts: 0, queueExhausted: false })
          // 以服务实际结果为准：未加载出音频时 play() 返回 false 且不派发任何事件，
          // 原实现无条件置 true 会留下幽灵播放态
          void svc.play(currentSong).then((started) => {
            set({ isPlaying: started })
            // 构建版“有声但效果空白”可见化：跨源回退时一次性提示（每首歌一次）
            notifyLocalMediaFallbackIfAny(currentSong)
            // F-02: 触发断点续播检查（hook 由 App.tsx 注入）
            if (started) void _onSongLoadedHook?.(currentSong)
          })
        } catch (e) {
          err('[AudioStore] play failed:', e)
          set({ isPlaying: false })
        }
      },

      pause: () => {
        getAudioService().pause()
        set({ isPlaying: false })
      },

      seek: (time) => {
        // 作废尚未落地的旧进度写入：否则它会在下一帧把刚跳转到的位置覆盖回去，
        // 拖动进度条时表现为指针被拽回原处
        pendingTime = null
        // 以服务实际落地的位置为准：入参非法或音频未就绪时服务会忽略本次 seek（返回 null），
        // 原实现无条件写入调用方传入的原始值，会让进度条停在音频从未到达的位置
        const applied = getAudioService().seek(time)
        // 服务未就绪/非法入参拒绝时也通知订阅者：主窗口据此重新广播真实进度，
        // 纠正迷你窗口先前乐观写入的拖动位置（否则暂停态进度条会一直停在错误位置）
        if (applied !== null) set({ currentTime: applied })
        else set({})
      },

      setVolume: (volume) => {
        const svc = getAudioService()
        // 以服务实际落地的音量为准：服务内部已夹紧到 [0, 1] 并同步静音状态，
        // 原实现写入调用方传入的原始值，越界或 NaN 会让音量条画出界
        const applied = svc.setVolume(volume)
        if (applied !== null) set({ volume: applied, isMuted: applied === 0 })
        else set({})
      },

      toggleMute: () => {
        const svc = getAudioService()
        // 以服务实际落地的状态为准：原实现服务与 store 各自取反，只在初始状态一致时
        // 才不漂移；一旦有路径单独改了其中一侧（如迷你窗口直接写 store），图标就会与实际相反
        set({ isMuted: svc.toggleMute() })
      },

      playNext: (options) => {
        const queueStore = useQueueStore.getState()
        // 重试上限需覆盖等待/在播插队曲；原队列为空时至少允许尝试刚取出的 interrupt[0]
        const maxAttempts = Math.max(
          1,
          queueStore.items.length + queueStore.interrupt.length + (queueStore.activeInterrupt ? 1 : 0),
        )
        const next = queueStore.playNext(options)
        if (!next) return

        const svc = getAudioService()
        // 记录已尝试的歌曲数量，防止递归栈溢出
        const attempts = get()._playNextAttempts || 0
        if (attempts >= maxAttempts) {
          err('[AudioStore] playNext exhausted all tracks, stopping')
          // 本轮续播链到此结束，计数归零，否则残留计数会让下一次自动续播一进判定就 exhausted
          set({ _playNextAttempts: 0, isPlaying: false, queueExhausted: true })
          return
        }
        // 先递增计数，避免 catch 中再次调用时双重递增
        set({ _playNextAttempts: attempts + 1 })

        svc.load(next.song).then((loaded) => {
          // 过期加载（已被后续切歌顶替）：不覆盖当前状态，也不触发续播
          if (!loaded) return
          set({ _playNextAttempts: 0, currentSong: next.song, currentTime: 0, duration: 0, queueExhausted: false })
          void svc.play(next.song).then((started) => {
            set({ isPlaying: started })
            // 构建版“有声但效果空白”可见化：跨源回退时一次性提示（每首歌一次）
            notifyLocalMediaFallbackIfAny(next.song)
            // F-02: 下一首加载完成后触发断点续播检查
            if (started) void _onSongLoadedHook?.(next.song)
          })
        }).catch((e) => {
          err('[AudioStore] playNext failed:', e)
          // 透传 manual：重试续播保持「手动切歌」语义（单曲循环下继续试下一首而非原地重播）
          get().playNext(options)
        })
      },

      playPrev: (options) => {
        const queueStore = useQueueStore.getState()
        const prev = queueStore.playPrev(options)
        if (!prev) return

        const svc = getAudioService()
        svc.load(prev.song).then((loaded) => {
          // 过期加载（已被后续切歌顶替）：不覆盖当前状态，也不触发续播
          if (!loaded) return
          set({ _playNextAttempts: 0, currentSong: prev.song, currentTime: 0, duration: 0, queueExhausted: false })
          void svc.play(prev.song).then((started) => {
            set({ isPlaying: started })
            // 构建版“有声但效果空白”可见化：跨源回退时一次性提示（每首歌一次）
            notifyLocalMediaFallbackIfAny(prev.song)
            // F-02: 上一首加载完成后触发断点续播检查
            if (started) void _onSongLoadedHook?.(prev.song)
          })
        }).catch((e) => {
          err('[AudioStore] playPrev failed:', e)
        })
      },

      setEQEnabled: (eqEnabled) => {
        set({ eqEnabled })
        const svc = getAudioService()
        if (!svc) return
        if (eqEnabled) {
          // 启用时按「当前预设 + 面板保存的频段」重放，避免滑条显示与声音不一致
          const { eqPreset, eqBands } = get()
          const presetGains = EQ_PRESETS[eqPreset]
          svc.setPreset(eqPreset)
          eqBands.forEach((band, i) => {
            if (!presetGains || presetGains[i] !== band.gain) svc.setBand(i, band.gain)
          })
        } else {
          // 关闭必须真正旁路：0 dB 全平（mpv 侧 af 清空为真旁路），不能只改 UI 开关
          svc.setPreset('default')
        }
      },

      setEQPreset: (eqPreset) => {
        const gains = EQ_PRESETS[eqPreset]
        // 选择预设时同步刷新 eqBands，让面板滑条与音频实际增益保持一致
        const eqBands = gains
          ? get().eqBands.map((band, i) => ({ ...band, gain: gains[i] ?? 0 }))
          : get().eqBands
        set({ eqPreset, eqBands })
        if (get().eqEnabled && gains) getAudioService().setPreset(eqPreset)
      },

      setEQBand: (index, gain) => {
        set((s) => {
          const bands = [...s.eqBands]
          bands[index] = { ...bands[index], gain }
          return { eqBands: bands }
        })
        if (get().eqEnabled && getAudioService()) {
          getAudioService().setBand(index, gain)
        }
      },

      setCrossfadeDuration: (crossfadeDuration) => {
        set({ crossfadeDuration })
        getAudioService().setCrossfadeDuration(crossfadeDuration)
      },

      onTimeUpdate: ((currentTime, duration) => {
        // RAF 节流：把同一帧内的多次 timeupdate 合并成一次 store 写入，
        // 避免每次音频 tick 都触发 React 重渲染，显著降低播放期间 CPU 占用。
        // 始终覆盖为最新值：原实现窗口内是「首个值胜出」，后到的更新被静默丢弃；
        // 且窗口隐藏时浏览器会挂起 rAF，恢复后写回的会是挂起前的陈旧进度。
        pendingTime = { currentTime, duration }
        if (rafTimerRef !== null) return
        rafTimerRef = requestAnimationFrame(() => {
          rafTimerRef = null
          const next = pendingTime
          pendingTime = null
          if (next) set(next)
        })
      }) as AudioStore['onTimeUpdate'],

      onPlay: () => set({ isPlaying: true }),
      onPause: () => set({ isPlaying: false }),
      onEnded: () => {
        // sequential 模式播到队尾时 peekNext() 为 null，此时没有下一首可播，
        // 必须显式落 isPlaying:false，否则界面停在"正在播放"的幽灵状态
        if (!useQueueStore.getState().peekNext()) {
          // 续播链自然结束：显式归零，避免计数残留污染下一次续播
          set({ _playNextAttempts: 0, isPlaying: false, queueExhausted: true })
          return
        }
        // 歌曲结束自动播放下一首
        get().playNext()
      },

      destroy: () => {
        // 取消等待执行的 RAF 回调，防止悬空引用
        if (rafTimerRef !== null) {
          cancelAnimationFrame(rafTimerRef)
          rafTimerRef = null
        }
        pendingTime = null
        if (audioServiceInstance) {
          audioServiceInstance.destroy()
          audioServiceInstance = null
        }
      },
    }),
    {
      name: 'qingyan-audio',
      storage: createStoreStorage(),
      // P2（播放模式审核）：恢复上次播放歌曲为"选中"状态（不自动播放，isPlaying 恒 false），
      // 用户点播放键即可从该曲续听；播放进度不恢复（seek 断点续播由既有 resume 机制承担）
      partialize: (s) => ({
        volume: s.volume,
        isMuted: s.isMuted,
        eqEnabled: s.eqEnabled,
        eqPreset: s.eqPreset,
        eqBands: s.eqBands,
        crossfadeDuration: s.crossfadeDuration,
        currentSong: s.currentSong,
      }),
      // 持久化字段守卫：localStorage 是唯一绕过类型系统的入口（旧版本残留 / 手改值）。
      // c1af55f 首次引入 merge 时只处理了 currentSong，丢失了 volume/isMuted/eq*/crossfadeDuration
      // 的恢复（回归：重启后音量/EQ 重置为默认值）。此处逐字段校验后恢复，非法值回落 default。
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Record<string, unknown>
        // volume：number 且落在 [0,1]（AudioService.setVolume 的钳位口径）
        const volume = typeof saved.volume === 'number' && saved.volume >= 0 && saved.volume <= 1
          ? saved.volume : current.volume
        // isMuted：boolean
        const isMuted = typeof saved.isMuted === 'boolean' ? saved.isMuted : current.isMuted
        // eqEnabled：boolean
        const eqEnabled = typeof saved.eqEnabled === 'boolean' ? saved.eqEnabled : current.eqEnabled
        // eqPreset：必须是合法 EQPreset 联合成员，否则回落 'default'
        const VALID_EQ_PRESETS: readonly string[] = ['default','bass','treble','rock','pop','classical','jazz','vocal']
        const eqPreset = typeof saved.eqPreset === 'string' && VALID_EQ_PRESETS.includes(saved.eqPreset)
          ? (saved.eqPreset as EQPreset) : current.eqPreset
        // eqBands：数组且每项 {frequency:number, gain:number}，长度 = 10；非法回落 current
        const eqBands: EQBand[] = Array.isArray(saved.eqBands)
          && saved.eqBands.length === 10
          && saved.eqBands.every((b) => typeof b === 'object' && b !== null
            && typeof (b as EQBand).frequency === 'number'
            && typeof (b as EQBand).gain === 'number')
          ? (saved.eqBands as EQBand[]) : current.eqBands
        // crossfadeDuration：非负 number
        const crossfadeDuration = typeof saved.crossfadeDuration === 'number' && saved.crossfadeDuration >= 0
          ? saved.crossfadeDuration : current.crossfadeDuration
        // currentSong 结构守卫：id/path 为 string
        const cs = saved.currentSong
        const currentSong =
          typeof cs === 'object' && cs !== null &&
          typeof (cs as { id?: unknown }).id === 'string' &&
          typeof (cs as { path?: unknown }).path === 'string'
          ? (cs as typeof current.currentSong)
          : null
        return { ...current, volume, isMuted, eqEnabled, eqPreset, eqBands, crossfadeDuration, currentSong }
      },
      onRehydrateStorage: () => (state) => {
        // currentSong 与队列分别恢复；将插队/单曲选中态校准到同一首，避免重启后重复入队
        const queue = useQueueStore.getState()
        const currentSong = state?.currentSong
        if (!currentSong) {
          if (queue.activeInterrupt || queue.interruptResumeIndex !== null) {
            useQueueStore.setState({ activeInterrupt: null, interruptResumeIndex: null })
          }
          return
        }
        const queueCurrent = queue.activeInterrupt ?? queue.items[queue.currentIndex]
        if (queueCurrent?.song.id === currentSong.id) return
        const itemIndex = queue.items.findIndex((item) => item.song.id === currentSong.id)
        if (itemIndex >= 0) {
          useQueueStore.setState({ currentIndex: itemIndex, activeInterrupt: null, interruptResumeIndex: null })
        } else {
          useQueueStore.setState({
            activeInterrupt: { song: currentSong, source: 'interrupt' },
            interruptResumeIndex: null,
          })
        }
      },
    }
  )
)
