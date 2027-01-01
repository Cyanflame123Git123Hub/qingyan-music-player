/**
 * useAppEventListeners - 应用事件监听器（托盘 / 快捷键 / 文件关联 / FS 变更 / 巡检）
 *
 * 把 App.tsx 里「监听 IPC 事件并驱动业务逻辑」的逻辑抽离成独立 hook，
 * 降低 App.tsx 单文件复杂度；副作用只在首次挂载时执行一次（deps []）。
 *
 * 返回清理函数数组，由 App.tsx 统一在 useEffect 卸载时调用。
 */

import { useEffect } from 'react'
import { getAudioService, useAudioStore } from '@/stores/audioStore'
import { useLibraryStore } from '@/stores/libraryStore'
import { useQueueStore } from '@/stores/queueStore'
import { PLAY_MODES } from '@/types'
import { useUIStore } from '@/stores/uiStore'
import { useSettingsStore } from '@/stores/settingsStore'
import type { ViewKey } from '@/stores/uiStore'
import { requestChangeCleanup } from '@/services/governance/triggers'
import { invalidateLyricText } from '@/services/LyricCache'
import { audioCandidatesForLyric } from '@/utils/inferLyricPath'
import { sampleRateFromMpvParams } from '@/utils/audioTechnicalParser'
import { pushAudioMirrorError, pushAudioMirrorSnapshot } from '@/utils/audioMirror'
import { err } from '@/utils/helpers'

/** 统一的播放控制回调，避免重复代码 */
export function handleTrayOrShortcut(action: string, value?: number): void {
  const store = useAudioStore.getState()
  switch (action) {
    // P1 修复（播放模式审核）：sequential 队尾/首曲经托盘/迷你/快捷键操作时，
    // 此前 store.playNext/playPrev 静默返回 null——与主窗口按钮的 Toast 反馈不一致。
    // 复用 peekNext/peekPrev 前置检查，经 audioError Toast 给出边界反馈。
    // P2（切歌失败审核）：拦截判据从「sequential 且无目标」放宽为「无目标即拦」——
    // 旧写法在循环/随机/单曲模式下队列为空（重启后队列校验被丢弃而 currentSong 仍在）时
    // 静默 no-op，表现为“部分情况下按下一首/上一首没反应”；队列空时区分提示「无播放队列」。
    case 'prev': {
      const qs = useQueueStore.getState()
      if (!qs.peekPrev()) {
        useUIStore.getState().pushAudioError?.(qs.items.length === 0 ? '无播放队列' : '已播放到第一首')
        break
      }
      // P4/P7：托盘/迷你窗口/全局快捷键切歌同属用户手动切歌
      store.playPrev({ manual: true })
      break
    }
    case 'next': {
      const qs = useQueueStore.getState()
      if (!qs.peekNext()) {
        useUIStore.getState().pushAudioError?.(qs.items.length === 0 ? '无播放队列' : '播放列表已结束')
        break
      }
      store.playNext({ manual: true })
      break
    }
    case 'play-pause':
    case 'playpause': {
      const { isPlaying } = store
      if (isPlaying) store.pause()
      else void store.play()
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

interface UseAppEventListenersOptions {
  navigate: (view: ViewKey) => void
}

export function useAppEventListeners(opts: UseAppEventListenersOptions): void {
  const { navigate } = opts

  useEffect(() => {
    // 浏览器模式（纯 Web 预览，无 Electron 桥）：不存在 IPC 事件源，跳过全部监听注册
    if (!window.electronAPI) return

    // 同一会话内的外部音频/歌词事件串行处理，避免同路径并发导入与播放状态互相覆盖
    let externalFileTasks = Promise.resolve()
    const scheduleExternalFileTask = (task: () => Promise<void>): void => {
      externalFileTasks = externalFileTasks.then(task, task)
    }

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
      'nav-diary': 'diary',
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
      // 迷你窗口刚打开 / 重新显示时请求一次完整快照：它的镜像状态来自持久化的
      // 「上次播放」，若不主动纠正会停在旧曲目与旧进度上（无曲在播却显示上次的歌）
      if (action === 'request-state') {
        pushAudioMirrorSnapshot()
        return
      }
      // 迷你窗循环模式切换：与主窗口共用 queueStore.mode 单一真源，并立即回推快照
      if (action === 'cycle-play-mode') {
        const queue = useQueueStore.getState()
        const idx = PLAY_MODES.indexOf(queue.mode)
        queue.setQueueMode(PLAY_MODES[(idx + 1) % PLAY_MODES.length])
        pushAudioMirrorSnapshot()
        return
      }
      handleTrayOrShortcut(action, value)
    })

    // 迷你播放器封面点击展开：主进程编排完成上屏/聚焦后发来导航指令。
    // 切到播放页并展开底部播放栏（完整进度/切歌/音量控件）；播放状态由主窗口
    // AudioService 持有，显隐与导航不中断播放、不重置进度。
    const cleanupAppNavigate = window.electronAPI.onAppNavigate(({ view }) => {
      if (useUIStore.getState().playerCollapsed) {
        useUIStore.setState({ playerCollapsed: false })
      }
      navigate(view as ViewKey)
    })

    // 迷你窗口可见状态权威同步（主进程为真相源）：
    // 1) 启动时主动问询一次，纠正持久化镜像与真实窗口的漂移
    // 2) 订阅后续广播（toggle/close/托盘/窗口销毁均触发），幂等纠正
    const cleanupMiniVisible = window.electronAPI.onMiniWindowVisible((visible) => {
      useUIStore.getState().setMiniWindowVisible(visible)
    })
    void window.electronAPI.queryMiniWindowVisible().then((visible) => {
      useUIStore.getState().setMiniWindowVisible(visible)
    }).catch(() => { /* 查询失败保持当前镜像，后续广播会纠正 */ })

    // 三态布局广播：主进程完成窗口显隐后，同步主窗内的 simpleMode（不覆盖其它设置）
    const cleanupLayoutState = window.electronAPI.onLayoutState?.((mode) => {
      if (mode !== 'full' && mode !== 'simple') return
      const settings = useSettingsStore.getState()
      if (settings.simpleMode !== (mode === 'simple')) settings.updateSetting('simpleMode', mode === 'simple')
    })

    // 文件关联：外部打开音频文件（双击文件、命令行参数）→ 导入音乐库并立即播放
    const cleanupOpenFiles = window.electronAPI.onOpenFiles((paths) => {
      scheduleExternalFileTask(async () => {
        try {
          useUIStore.getState().setPreviewLyricPath(null)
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
      })
    })

    // 文件关联：双击 .lrc → 优先播放同名音频并绑定该歌词；无同名音频则进入歌词预览模式
    const cleanupOpenLyricFiles = window.electronAPI.onOpenLyricFiles((paths) => {
      scheduleExternalFileTask(async () => {
        const lrc = paths[0]
        if (!lrc) return
        try {
          const cands = audioCandidatesForLyric(lrc)
          const stats = await window.electronAPI.statFiles(cands)
          const sibling = cands.find((p) => {
            const st = stats.get(p)
            return st?.exists === true && st.size > 0
          })
          if (sibling) {
            // 大小写不敏感命中时按磁盘真实路径入库，避免 Linux 上读到大写扩展名音频失败
            const realSibling = stats.get(sibling)?.realPath ?? sibling
            const songs = await useLibraryStore.getState().importFiles([realSibling])
            const imported = songs[0]
            if (imported) {
              await useLibraryStore.getState().updateSong(imported.id, { lyricPath: lrc })
              invalidateLyricText(lrc)
              const bound = useLibraryStore.getState().songs.get(imported.id) ?? imported
              const audio = useAudioStore.getState()
              const alreadyCurrent = audio.currentSong?.id === bound.id
              const hasQueueItem = useQueueStore.getState().items.some((item) => item.song.id === bound.id)
              // 混合打开时音频分支已建立队列并起播：仅更新绑定，不重复起播或重建队列
              if (!alreadyCurrent || !hasQueueItem) useQueueStore.getState().setQueue([bound], 0)
              useAudioStore.getState().setSong(bound)
              if (!alreadyCurrent || !audio.isPlaying) await useAudioStore.getState().play()
              useUIStore.getState().setPreviewLyricPath(null)
            }
          } else {
            useUIStore.getState().setPreviewLyricPath(lrc)
          }
          navigate('lyrics')
        } catch (e) {
          err('[App] 打开外部歌词文件失败:', e)
          const reason = e instanceof Error ? e.message : '未知错误'
          useUIStore.getState().pushAudioError(`打开歌词失败：${reason}`)
        }
      })
    })

    // A2：监听主进程 chokidar 文件系统变更广播，驱动音乐库增量更新
    const cleanupFsChanged = window.electronAPI.onFsChanged((payload) => {
      void (async () => {
        try {
          const result = await useLibraryStore.getState().handleFsChanged(payload)
          // 可观测性钩子：把"结构刷新完成"的时刻暴露给 E2E / 诊断工具，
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

    // B-5：无可用音频输出设备 / 音频设备初始化失败 → 全局主界面提示。
    // 设备被拔出、切换设备后独占失败、无声卡等场景都经 mpv:error 上报，
    // 此前只有打开设置页才看得到；现在任一入口（主界面/迷你/托盘）触发都提示一次。
    const cleanupMpvError = window.electronAPI?.mpv?.onError?.((message) => {
      // 独占被拒的「已自动回退共享模式」属可控降级（设置页已有专门提示），不归为设备不可用
      if (/已自动回退/.test(message)) return
      // 只匹配「输出设备不可用」这一类：避免把普通解码/文件错误也弹成设备故障
      if (/initialize audio (device|driver)|no audio device|could not open.*audio|audio output failed|ao\/wasapi|音频设备/i.test(message)) {
        useUIStore.getState().pushAudioError(`音频输出设备不可用：${message}`)
      }
    })

    // §10.2 顺序 2：库外未授权路径（常见于迷你窗口切到库外音频）给出可行动提示，
    // 并同步广播给迷你窗口，避免主窗口仅记日志、迷你窗静默失败
    const cleanupLoadFailed = window.electronAPI?.mpv?.onLoadFailed?.(({ reason }) => {
      if (reason !== 'unauthorized') return
      const hint = '该文件不在授权目录内，无法播放。请在「设置 → 音乐文件夹」添加所在目录后重试。'
      useUIStore.getState().pushAudioError(hint)
      pushAudioMirrorError(reason)
    })

    // L8：播放就绪时按 mpv audio-params 回填真实采样率（仅补缺，不覆盖已有值）
    const cleanupAudioParams = getAudioService().onAudioParams?.((params, path) => {
      const sampleRate = sampleRateFromMpvParams(params)
      if (!sampleRate) return
      const library = useLibraryStore.getState()
      const song = Array.from(library.songs.values()).find((s) => s.path === path)
      if (!song || song.sampleRate !== undefined) return
      void library.updateSong(song.id, { sampleRate })
    })

    // 全部监听注册完成后向主进程报到：投递冷启动阶段暂存的音频 / .lrc 文件
    window.electronAPI.notifyRendererReady?.()

    return () => {
      cleanupTray()
      cleanupShortcut()
      cleanupNav()
      cleanupMiniControl()
      cleanupAppNavigate()
      cleanupMiniVisible()
      cleanupLayoutState?.()
      cleanupOpenFiles()
      cleanupOpenLyricFiles()
      cleanupFsChanged()
      cleanupInspectRun()
      cleanupInspectAlert()
      cleanupMpvError?.()
      cleanupLoadFailed?.()
      cleanupAudioParams?.()
    }
  }, [navigate])
}
