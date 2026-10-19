/**
 * App - 主应用根组件
 *
 * 架构分层：
 *  Shell          - 窗口框架（侧边栏 + 主内容区 + 播放控制栏）
 *  View Router    - 视图路由管理
 *  Store          - Zustand 状态管理（audio/library/queue/ui/settings）
 *  Plugin System  - 插件管理
 */

import { useEffect } from 'react'
import { useAudioStore, getAudioService, setSongLoadedHook } from '@/stores/audioStore'
import { useLibraryStore } from '@/stores/libraryStore'
import { useQueueStore } from '@/stores/queueStore'
import { useUIStore } from '@/stores/uiStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useGovernanceStore, _resetGovernanceScheduler } from '@/stores/governanceStore'
import { requestChangeCleanup } from '@/services/governance/triggers'
import { err } from '@/utils/helpers'
import { PluginManager } from '@/plugins/PluginManager'
import { registerBuiltinPlugins } from '@/plugins/registry'
import type { BasePlugin, PluginAppContext } from '@/plugins/PluginBase'
import type { ResumePlugin } from '@/plugins/ResumePlugin'
import { Shell } from '@/components/layout/Shell'
import { PlayerView } from '@/components/views/PlayerView'
import { PlaylistView } from '@/components/views/PlaylistView'
import { LibraryView } from '@/components/views/LibraryView'
import { SettingsView } from '@/components/views/SettingsView'
import { LyricsView } from '@/components/views/LyricsView'
import { UnifiedPlayerBar } from '@/components/layout/UnifiedPlayerBar'
import { ErrorBoundary } from '@/components/ErrorBoundary'

type ViewKey = 'player' | 'playlist' | 'library' | 'settings' | 'lyrics'

/** 统一的播放控制回调，避免重复代码 */
function handleTrayOrShortcut(action: string, value?: number): void {
  const store = useAudioStore.getState()
  switch (action) {
    case 'prev': store.playPrev(); break
    case 'next': store.playNext(); break
    case 'play-pause':
    case 'playpause': {
      const { isPlaying } = store
      if (isPlaying) store.pause()
      else store.play()
      break
    }
    case 'mute': store.toggleMute(); break
    case 'volume-up': {
      const { volume } = store
      store.setVolume(Math.min(1, volume + 0.1))
      break
    }
    case 'volume-down': {
      const { volume } = store
      store.setVolume(Math.max(0, volume - 0.1))
      break
    }
    // 迷你窗口转发的绝对值控制（托盘/快捷键不用绝对值）
    case 'volume':
      if (typeof value === 'number') store.setVolume(value)
      break
    case 'seek':
      if (typeof value === 'number') store.seek(value)
      break
  }
}

export function App() {
  const activeTab = useUIStore((s) => s.activeTab)
  const setTab = useUIStore((s) => s.setTab)
  const loadLibrary = useLibraryStore((s) => s.loadLibrary)
  const destroyAudio = useAudioStore((s) => s.destroy)

  // 当前视图直接派生自 uiStore.activeTab，不再维护一份与 store 重复的本地副本
  const currentView: ViewKey = activeTab ?? 'player'

  /** 切换视图（写入 uiStore，渲染视图由其派生） */
  const navigate = (view: ViewKey) => {
    setTab(view)
  }

  // 初始化插件系统 + 通知服务
  useEffect(() => {
    const pm = PluginManager.getInstance()
    registerBuiltinPlugins(pm)

    // 获取 AudioService 单例并注入到插件
    const svc = getAudioService()
    const pluginContext: PluginAppContext = {
      audioService: svc,
      resumeFromPosition: (songPath: string, position: number) => {
        const store = useAudioStore.getState()
        const song = store.currentSong
        if (song?.path === songPath) {
          store.seek(position)
          return true
        }
        return false
      },
      // 注入插件管理器事件总线，使 BasePlugin.on/emit/off 生效
      $pluginManager: pm,
    }

    // 向所有已注册插件注入应用上下文
    pm.getAllPlugins().forEach((p) => {
      const plugin = pm.getPlugin<BasePlugin>(p.id)
      if (plugin) {
        plugin.injectApp(pluginContext)
      }
    })

    // F-02: 注入 songLoaded hook，让 ResumePlugin 在每首歌曲 load 完成后尝试自动恢复
    const resumePlugin = pm.getPlugin<ResumePlugin>('resume')
    if (resumePlugin) {
      setSongLoadedHook(() => {
        void resumePlugin.resumePlayback()
      })
    }

    // 只恢复用户上次启用的插件，而不是无条件启用所有已注册插件
    void pm.restoreEnabled()
    // 数据治理：加载配置、注册变更触发处理器、启动周期检测
    void useGovernanceStore.getState().init()
    loadLibrary()
      .then(async () => {
        // F1：启动后自动清理孤儿条目（磁盘文件已改名/删除的残留歌曲）
        // loadLibrary 完成后立即 prune，确保首帧列表不含失效条目
        const { songs, isLoading } = useLibraryStore.getState()
        if (isLoading || songs.size === 0) return
        await useLibraryStore.getState().pruneStaleSongs()
        // A4：启动时运行一次数据一致性校验（孤儿已在上一步清理，此处主要检出
        // 元数据缺失 / 重复 / 时长过期 / 封面失效等问题）
        await useLibraryStore.getState().validateLibrary()
        // 数据治理：启动清理（延迟到首帧渲染完成后，避免与列表挂载争抢主线程）
        void useGovernanceStore.getState().startupCleanup()
      })
      .catch((e) => err('[App] loadLibrary 失败:', e))

    // 监听托盘操作事件
    const cleanupTray = window.electronAPI.onTrayAction((action: string) => {
      handleTrayOrShortcut(action)
    })

    // 监听全局快捷键事件（媒体控制）
    const cleanupShortcut = window.electronAPI.onGlobalShortcut((action: string) => {
      handleTrayOrShortcut(action)
    })

    // 监听页面导航快捷键（Alt+数字）
    const navMap: Record<string, ViewKey> = {
      'nav-player': 'player',
      'nav-playlist': 'playlist',
      'nav-library': 'library',
      'nav-lyrics': 'lyrics',
      'nav-settings': 'settings',
    }
    const cleanupNav = window.electronAPI.onGlobalShortcut((action: string) => {
      const view = navMap[action]
      if (view) navigate(view)
    })

    // 监听迷你窗口转发来的播放控制（迷你窗口自身不持有 AudioService）
    const cleanupMiniControl = window.electronAPI.onAudioControl((action, value) => {
      handleTrayOrShortcut(action, value)
    })

    // 文件关联：外部打开音频文件（双击文件、命令行参数）→ 导入音乐库并立即播放
    const cleanupOpenFiles = window.electronAPI.onOpenFiles((paths) => {
      void (async () => {
        try {
          const songs = await useLibraryStore.getState().importFiles(paths)
          if (songs.length === 0) return
          useQueueStore.getState().setQueue(songs, 0)
          useAudioStore.getState().setSong(songs[0])
          await useAudioStore.getState().play()
        } catch (e) {
          err('[App] 打开外部文件失败:', e)
          // 生产环境 err 静默，需主动通知用户导入失败
          const reason = e instanceof Error ? e.message : '未知错误'
          useUIStore.getState().pushAudioError(`导入文件失败：${reason}`)
        }
      })()
    })

    // A2：监听主进程 chokidar 文件系统变更广播，驱动音乐库增量更新
    const cleanupFsChanged = window.electronAPI.onFsChanged((payload) => {
      void (async () => {
        try {
          const result = await useLibraryStore.getState().handleFsChanged(payload)
          // 可观测性钩子：把“结构刷新完成”的时刻暴露给 E2E / 诊断工具，
          // 用于计算 detectedAt → 渲染数据源刷新的真实端到端延迟。
          window.dispatchEvent(
            new CustomEvent('qy:fs-applied', {
              detail: { ...payload, result, appliedAt: Date.now() },
            }),
          )
          // 变更触发式校验：清理失效引用 / 重复条目（受冷却窗口与配置开关约束）
          requestChangeCleanup('fs-change')
        } catch (e) {
          err('[App] handleFsChanged 失败:', e)
        }
      })()
    })

    // D6：主进程定时巡检 —— 收到巡检请求后运行数据一致性校验并回传结果
    const cleanupInspectRun = window.electronAPI.onInspectRun(() => {
      void (async () => {
        try {
          const result = await useLibraryStore.getState().validateLibrary()
          window.electronAPI.reportInspectResult(result)
        } catch (e) {
          err('[App] 定时巡检校验失败:', e)
        }
      })()
    })

    // D6：主进程超阈值告警（孤儿 > 10 或封面失效 > 5）→ 提示用户
    const cleanupInspectAlert = window.electronAPI.onInspectAlert((result) => {
      const orphans = result.issues.filter((i) => i.type === 'orphan').length
      const brokenCovers = result.issues.filter((i) => i.type === 'broken_cover').length
      useUIStore.getState().pushAudioError(
        `曲库自检发现异常：${orphans} 个失效条目、${brokenCovers} 个封面失效，已尝试自动清理`,
      )
    })

    return () => {
      setSongLoadedHook(null)
      pm.destroy()
      cleanupTray()
      cleanupShortcut()
      cleanupNav()
      cleanupMiniControl()
      cleanupOpenFiles()
      cleanupFsChanged()
      cleanupInspectRun()
      cleanupInspectAlert()
      _resetGovernanceScheduler()
      destroyAudio()
    }
  }, [])

  // P2-1/P2-2：窗口内键盘快捷键（Space/←/→/M/R/F + Ctrl+K 聚焦搜索）
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // 输入框聚焦时不响应播放快捷键，避免与文本输入冲突
      const tag = (document.activeElement?.tagName ?? '').toLowerCase()
      const isTyping = tag === 'input' || tag === 'textarea' || (document.activeElement as HTMLElement | null)?.isContentEditable

      // Ctrl+K / Cmd+K 聚焦搜索框（始终响应，与焦点无关）
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        const input = document.getElementById('search-input') as HTMLInputElement | null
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

  // A2: 将 accentColor 写入 CSS 变量，驱动全局 accent 样式
  const accentColor = useSettingsStore((s) => s.accentColor)
  useEffect(() => {
    document.documentElement.style.setProperty('--accent', accentColor)
    // 生成 hover 色：调亮 15%
    const r = Math.min(255, parseInt(accentColor.slice(1, 3), 16) + 20)
    const g = Math.min(255, parseInt(accentColor.slice(3, 5), 16) + 20)
    const b = Math.min(255, parseInt(accentColor.slice(5, 7), 16) + 20)
    document.documentElement.style.setProperty('--accent-hover', `#${r.toString(16).padStart(2,'0')}${g.toString(16).padStart(2,'0')}${b.toString(16).padStart(2,'0')}`)
  }, [accentColor])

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
    const THROTTLE = 250
    const pushState = () => {
      lastSent = Date.now()
      const { currentTime, duration, isPlaying, volume, isMuted, currentSong } = useAudioStore.getState()
      window.electronAPI.sendToMiniWindow('audio-state:update', {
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
    // 尾沿补发：窗口期内的变更只推迟不丢弃。原实现直接 return 丢弃，
    // 暂停（无 timeupdate 驱动）时最后一次状态可能永远传不到迷你窗口，图标停在旧值
    const sendSync = () => {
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
    }
    // 初始广播
    sendSync()
    // 订阅变化
    const unsub = useAudioStore.subscribe(sendSync)
    return () => {
      unsub()
      if (timer) clearTimeout(timer)
    }
  }, [])

  // 同步播放状态到托盘图标
  useEffect(() => {
    const { isPlaying } = useAudioStore.getState()
    window.electronAPI.setTrayPlayingState(isPlaying)
    return useAudioStore.subscribe((s) => {
      window.electronAPI.setTrayPlayingState(s.isPlaying)
    })
  }, [])

  const renderView = () => {
    switch (currentView) {
      case 'playlist': return <PlaylistView />
      case 'library': return <LibraryView />
      case 'settings': return <SettingsView />
      case 'lyrics': return <LyricsView />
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
      </>
    </ErrorBoundary>
  )
}
