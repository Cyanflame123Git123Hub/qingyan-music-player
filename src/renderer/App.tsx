/**
 * App - 主应用根组件
 *
 * 架构分层：
 *  Shell          - 窗口框架（侧边栏 + 主内容区 + 播放控制栏）
 *  View Router    - 视图路由管理
 *  Store          - Zustand 状态管理（audio/library/queue/ui/settings）
 *  Plugin System  - 插件管理
 *
 * 初始化逻辑拆分：
 *  useAppBootstrap      - 插件系统 / 治理 / 曲库加载（src/renderer/hooks/useAppBootstrap.ts）
 *  useAppEventListeners - 托盘 / 快捷键 / 文件关联 / FS 变更 / 巡检监听
 *    （src/renderer/hooks/useAppEventListeners.ts）
 */

import { useCallback, useEffect, useRef } from 'react'
import { fontScaleOf } from '@/theme/fontScale'
import { useAudioStore } from '@/stores/audioStore'
import { useQueueStore } from '@/stores/queueStore'
import { useUIStore } from '@/stores/uiStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { _resetGovernanceScheduler } from '@/stores/governanceStore'
import { useAppBootstrap } from '@/hooks/useAppBootstrap'
import { useAppEventListeners } from '@/hooks/useAppEventListeners'
import { useMpvAudioOutputSync } from '@/hooks/useMpvAudioOutputSync'
import { useDiaryAutoLog } from '@/hooks/useDiaryAutoLog'
import { useMusicCalendarLog } from '@/hooks/useMusicCalendarLog'
import { DiaryView } from '@/components/views/DiaryView'
import { ArtistCenterView } from '@/components/views/ArtistCenterView'
import type { ViewKey } from '@/stores/uiStore'
import { Shell } from '@/components/layout/Shell'
import { PlayerView } from '@/components/views/PlayerView'
import { PlaylistView } from '@/components/views/PlaylistView'
import { LibraryView } from '@/components/views/LibraryView'
import { SettingsView } from '@/components/views/SettingsView'
import { LyricsView } from '@/components/views/LyricsView'
import { CoverGalleryView } from '@/components/views/CoverGalleryView'
import { VisualizerView } from '@/components/views/VisualizerView'
import { AboutView } from '@/components/views/AboutView'
import { ThemeView } from '@/components/views/ThemeView'
import { UnifiedPlayerBar } from '@/components/layout/UnifiedPlayerBar'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { SpectrumImmersiveOverlay } from '@/components/SpectrumImmersiveOverlay'

export function App() {
  const activeTab = useUIStore((s) => s.activeTab)
  const setTab = useUIStore((s) => s.setTab)
  const destroyAudio = useAudioStore((s) => s.destroy)

  // 当前视图直接派生自 uiStore.activeTab，不再维护一份与 store 重复的本地副本
  const currentView: ViewKey = activeTab ?? 'player'

  // 记录进入封面图库前的上一视图：供管理页「退出管理页」返回（不影响其他视图）
  const prevViewRef = useRef<ViewKey>('player')
  useEffect(() => {
    if (activeTab && activeTab !== 'covers') prevViewRef.current = activeTab
  }, [activeTab])

  /** 切换视图（写入 uiStore，渲染视图由其派生） */
  const navigate = useCallback((view: ViewKey) => {
    setTab(view)
  }, [setTab])

  // 初始化插件系统 / 治理 / 曲库加载
  useAppBootstrap()

  // 监听托盘 / 快捷键 / 文件关联 / FS 变更 / 巡检事件
  useAppEventListeners({ navigate })

  // 自动累积每日听歌记录（日记首页数据源）：全局挂一次，随播放状态启停 1s 计时器
  useDiaryAutoLog()

  // 音乐日历自动日志：监听 settingsStore 变更，自动写入日历事件（纯后台，用户无感）
  useMusicCalendarLog()

  // 应用卸载时：重置治理调度器 + 销毁音频服务（插件系统销毁由 useAppBootstrap 清理函数负责）
  useEffect(() => {
    return () => {
      _resetGovernanceScheduler()
      destroyAudio()
    }
  }, [destroyAudio])

  // E2：音质设置（输出设备/独占/直通档/频谱开关）与主进程 mpv 同步
  useMpvAudioOutputSync()

  // 桌面背景窗口（独立透明窗口，系统级壁纸层）：
  // - 启动时按持久设置 desktopBackgroundEnabled 恢复主进程窗口显隐；
  // - 之后由「设置 → 外观」开关经 setDesktopBackgroundEnabled 即时控制，不在此重复监听。
  const desktopBackgroundEnabled = useSettingsStore((s) => s.desktopBackgroundEnabled)
  useEffect(() => {
    window.electronAPI?.setDesktopBackgroundEnabled(desktopBackgroundEnabled)
    // 仅启动时同步一次：后续变更由设置页开关驱动，避免与用户操作产生竞争
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // P2-1/P2-2：窗口内键盘快捷键（Space/←/→/M/R/F + Ctrl+K 聚焦搜索）
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // 输入框聚焦时不响应播放快捷键，避免与文本输入冲突
      const tag = (document.activeElement?.tagName ?? '').toLowerCase()
      const isTyping = tag === 'input' || tag === 'textarea' || (document.activeElement as HTMLElement | null)?.isContentEditable

      // Ctrl+K / Cmd+K 聚焦当前页可见的搜索框（始终响应，与焦点无关）。
      // 各搜索框统一挂 data-search-input 标记：优先取当前在 DOM 且可见的框，
      // 找不到再回落播放页 #search-input（兼容既有 E2E）。此前硬找 #search-input
      // 导致切到非播放页时 Ctrl+K 静默失效。
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        const inputs = Array.from(document.querySelectorAll<HTMLInputElement>('[data-search-input]'))
        const visible = inputs.find((el) => el.offsetParent !== null)
        const input = visible ?? (document.getElementById('search-input') as HTMLInputElement | null)
        if (input) {
          input.focus()
          input.select()
        }
        return
      }

      if (isTyping) return

      const store = useAudioStore.getState()
      switch (e.key) {
        case ' ':
          e.preventDefault()
          if (store.isPlaying) store.pause()
          else void store.play()
          break
        case 'ArrowRight':
          if (!e.ctrlKey) { e.preventDefault(); store.seek(store.currentTime + 5) }
          break
        case 'ArrowLeft':
          if (!e.ctrlKey) { e.preventDefault(); store.seek(Math.max(0, store.currentTime - 5)) }
          break
        case 'm': case 'M':
          store.toggleMute()
          break
        case 'r': case 'R':
          // R = 随机播放（切换到 shuffle 模式）
          useQueueStore.getState().setQueueMode('shuffle')
          break
        case 'f': case 'F':
          // F = 全屏（Electron 原生无全屏 toggle，用 CSS 全屏模拟）
          if (document.fullscreenElement) {
            void document.exitFullscreen()
          } else {
            void document.documentElement.requestFullscreen()
          }
          break
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  // A1: 将主题写入 DOM，驱动 [data-theme] CSS 选择器；system 时跟随操作系统并监听变化
  const theme = useSettingsStore((s) => s.theme)
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      const resolved = theme === 'system' ? (mq.matches ? 'dark' : 'light') : theme
      document.documentElement.setAttribute('data-theme', resolved)
    }
    apply()
    if (theme !== 'system') return
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [theme])

  // A1b: 主题预设写入 DOM，驱动 [data-preset] CSS 选择器
  const themePreset = useSettingsStore((s) => s.themePreset)
  useEffect(() => {
    document.documentElement.setAttribute('data-preset', themePreset)
  }, [themePreset])

  // A1c: 应用内「减少动态效果」开关写入 DOM，驱动 [data-reduce-motion] CSS 降级
  // （默认值跟随系统偏好，用户可在设置中覆盖）
  const reduceMotion = useSettingsStore((s) => s.reduceMotion)
  useEffect(() => {
    document.documentElement.setAttribute('data-reduce-motion', reduceMotion ? 'true' : 'false')
  }, [reduceMotion])

  // A2: 将 accentColor 写入 CSS 变量，驱动全局 accent 样式
  const accentColor = useSettingsStore((s) => s.accentColor)
  useEffect(() => {
    document.documentElement.style.setProperty('--accent', accentColor)
    // 生成 hover 色：调亮 ~8%。仅当 accentColor 是合法 6 位 #RRGGBB 时计算，
    // 否则（被手改的 3 位 hex / 非法值）跳过 hover 覆写，避免 parseInt 出 NaN
    // 写进 CSS 变量产生 '#nan' 使 --accent-hover 失效。
    if (/^#[0-9a-fA-F]{6}$/.test(accentColor)) {
      const r = Math.min(255, parseInt(accentColor.slice(1, 3), 16) + 20)
      const g = Math.min(255, parseInt(accentColor.slice(3, 5), 16) + 20)
      const b = Math.min(255, parseInt(accentColor.slice(5, 7), 16) + 20)
      document.documentElement.style.setProperty('--accent-hover', `#${r.toString(16).padStart(2,'0')}${g.toString(16).padStart(2,'0')}${b.toString(16).padStart(2,'0')}`)
    } else {
      document.documentElement.style.removeProperty('--accent-hover')
    }
  }, [accentColor])

  // A2b: 字体大小自定义 → --font-scale 写入 CSS 变量：全部 --fs-* 令牌实时缩放（无刷新预览）。
  // persist rehydrate 同步完成后才创建订阅/渲染，故挂载 effect 读到的就是恢复后的值（刷新/重进自动还原）
  const baseFontSize = useSettingsStore((s) => s.baseFontSize)
  useEffect(() => {
    document.documentElement.style.setProperty('--font-scale', fontScaleOf(baseFontSize))
  }, [baseFontSize])

  // A3: 动态背景可调参写入 CSS 变量；默认值时移除覆写，回落主题感知令牌（暗 .55 / 亮 1.06）
  const dynBgBlur = useSettingsStore((s) => s.dynBgBlur)
  const dynBgBrightness = useSettingsStore((s) => s.dynBgBrightness)
  useEffect(() => {
    const style = document.documentElement.style
    if (dynBgBlur === 40 && dynBgBrightness === 0.55) {
      style.removeProperty('--dyn-bg-filter')
    } else {
      style.setProperty('--dyn-bg-filter', `blur(${dynBgBlur}px) brightness(${dynBgBrightness}) saturate(1.2)`)
    }
  }, [dynBgBlur, dynBgBrightness])

  const dynBgTransitionMs = useSettingsStore((s) => s.dynBgTransitionMs)
  useEffect(() => {
    const style = document.documentElement.style
    if (dynBgTransitionMs === 800) {
      style.removeProperty('--dyn-bg-duration')
    } else {
      style.setProperty('--dyn-bg-duration', `${dynBgTransitionMs}ms`)
    }
  }, [dynBgTransitionMs])

  // 广播音频状态到迷你窗口（去抖，避免频繁 IPC）
  useEffect(() => {
    let lastSent = 0
    let timer: ReturnType<typeof setTimeout> | null = null
    let lastIsPlaying: boolean | null = null
    const THROTTLE = 250
    const pushState = () => {
      lastSent = Date.now()
      const { currentTime, duration, isPlaying, volume, isMuted, currentSong } = useAudioStore.getState()
      // 浏览器模式无迷你窗口：可选链守卫（Electron 内恒存在，此处仅防御无桥环境）
      window.electronAPI?.sendToMiniWindow('audio-state:update', {
        currentTime,
        duration,
        isPlaying,
        // 音量也要同步：迷你窗口不再持有 AudioService，其音量条完全依赖这份广播
        volume,
        isMuted,
        // 广播完整歌曲元数据（而非仅 songId），否则迷你窗口只能拿到空字段
        song: currentSong,
      })
    }
    // 尾沿补发：窗口期内的变更只推迟不丢弃。
    // 关键修复：isPlaying 状态翻转（false→true 或 true→false）必须立即广播、绕过 250ms 去抖，
    // 否则「快速播放→立即暂停」时中间态 isPlaying=true 会被随后的 false 顶替而永远丢失，
    // 迷你窗口（及 E2E 的 audio-state 收集器）就收不到「正在播放」的广播。
    const sendSync = (state = useAudioStore.getState()) => {
      if (lastIsPlaying !== null && state.isPlaying !== lastIsPlaying) {
        // 播放态翻转：立即广播，不进尾沿补发
        if (timer) { clearTimeout(timer); timer = null }
        pushState()
        lastIsPlaying = state.isPlaying
        return
      }
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      const wait = THROTTLE - (Date.now() - lastSent)
      if (wait <= 0) {
        pushState()
      } else {
        timer = setTimeout(() => {
          timer = null
          pushState()
        }, wait)
      }
      lastIsPlaying = state.isPlaying
    }
    // 初始广播
    sendSync()
    // 订阅变化
    const unsub = useAudioStore.subscribe((state) => sendSync(state))
    return () => {
      unsub()
      if (timer) clearTimeout(timer)
    }
  }, [])

  // 同步播放状态到托盘图标（浏览器模式无 electronAPI：可选链守卫避免白屏）
  useEffect(() => {
    const { isPlaying } = useAudioStore.getState()
    window.electronAPI?.setTrayPlayingState(isPlaying)
    return useAudioStore.subscribe((s) => {
      window.electronAPI?.setTrayPlayingState(s.isPlaying)
    })
  }, [])

  const renderView = () => {
    switch (currentView) {
      case 'center': return <ArtistCenterView />
      case 'diary': return <DiaryView />
      case 'playlist': return <PlaylistView />
      case 'library': return <LibraryView />
      case 'settings': return <SettingsView />
      case 'lyrics': return <LyricsView />
      case 'covers': return <CoverGalleryView onClose={() => navigate(prevViewRef.current)} />
      case 'visualizer': return <VisualizerView />
      case 'about': return <AboutView />
      case 'theme': return <ThemeView />
      default: return <PlayerView />
    }
  }

  return (
    <ErrorBoundary>
      <>
        <Shell
          currentView={currentView}
          onNavigate={(view: string) => navigate(view as ViewKey)}
        >
          {renderView()}
        </Shell>
        {/* 统一底部播放控制栏（含歌词展开功能） */}
        <UnifiedPlayerBar />
        {/* 可视化全屏沉浸模式：隐藏所有 UI，仅保留背景化频谱画布 + 轻量控制层 */}
        <SpectrumImmersiveOverlay />
      </>
    </ErrorBoundary>
  )
}
