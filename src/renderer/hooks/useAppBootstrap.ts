/**
 * useAppBootstrap - 应用启动时的一次性初始化
 *
 * 把 App.tsx 里「初始化插件系统 / 治理 / 曲库加载」的逻辑抽离成独立 hook，
 * 降低 App.tsx 单文件复杂度；副作用只在首次挂载时执行一次（deps []）。
 *
 * 注意：store action（loadLibrary 等）是 zustand 持久化创建的稳定引用，
 * 因此不放入依赖数组不会造成 stale closure。
 */

import { useEffect, useRef } from 'react'
import { useAudioStore, getAudioService, setSongLoadedHook, applyPersistedAudioSettings } from '@/stores/audioStore'
import { useLibraryStore } from '@/stores/libraryStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useGovernanceStore } from '@/stores/governanceStore'
import { useUIStore } from '@/stores/uiStore'
import { PluginManager } from '@/plugins/PluginManager'
import { registerBuiltinPlugins } from '@/plugins/registry'
import { createPluginContextFactory } from '@/plugins/PluginContext'
import { connectPluginHostEvents } from '@/plugins/hostEvents'
import { SystemEvent } from '@/plugins/interfaces'
import type { ResumePlugin } from '@/plugins/ResumePlugin'
import { shouldRunAutoBackup, runAutoBackup } from '@/services/DataBackup'
import { initPlayStats } from '@/services/playStats'
import { err, log } from '@/utils/helpers'

/**
 * 每首歌 load 完成后触发当前 resume 插件自动续播。
 * 动态查找当前实例（而非 bootstrap 时一次性捕获），保证：
 * - 移除 resume 后不再调用旧实例（旧实例可能仍持有内存中的续播位置）；
 * - 启动时已移除或运行期重新安装的 resume 新实例都能立即接入，无需重启。
 */
export async function resumeOnSongLoaded(pm: PluginManager): Promise<void> {
  const current = pm.getPlugin<ResumePlugin>('resume')
  if (current && pm.isEnabled('resume')) await current.resumePlayback()
}

export function useAppBootstrap(onReady?: () => void): void {
  const loadLibrary = useLibraryStore((s) => s.loadLibrary)
  // onReady 用 ref 持有，且不进 effect 依赖：调用方（AppBoot）重渲染时传入的内联回调
  // 每次都是新引用，若进依赖会让 bootstrap effect 重跑 → 清理执行 pm.destroy() 销毁插件系统、
  // 并把 loadLibrary / 治理 init 重复执行一遍（启动后插件全失效）
  const onReadyRef = useRef(onReady)
  // 在 effect 中同步 ref（渲染期写 ref 会触发 react-hooks/refs 规则）
  useEffect(() => {
    onReadyRef.current = onReady
  }, [onReady])

  useEffect(() => {
    const pm = PluginManager.getInstance()

    // 把持久化的音量 / 静音 / EQ / 跨淡出下发到引擎（否则重启后 UI 与响度不一致）
    applyPersistedAudioSettings()

    // 上下文工厂：按 manifest.permissions 裁剪只读能力桥（注入由 PluginManager 注册/设置工厂时自动完成）
    const svc = getAudioService()
    pm.setContextFactory(createPluginContextFactory({
      audio: svc,
      seekTo: (songPath, position) => {
        // 「记住最后播放位置」关闭时不自动续播
        if (!useSettingsStore.getState().rememberLastPosition) return false
        const store = useAudioStore.getState()
        const song = store.currentSong
        if (song?.path === songPath) {
          store.seek(position)
          return true
        }
        return false
      },
      pluginManager: pm,
      getSpectrumMode: () => useUIStore.getState().spectrumMode,
    }))

    registerBuiltinPlugins(pm)
    // 首次安装默认启用频谱背景插件，与 settings.spectrumBackgroundEnabled 默认 true 对齐；
    // 已有 plugin_manager_state（含用户主动停用）时完全尊重用户选择
    pm.seedFirstRunEnabled(['spectrum-background'])
    // 播放统计核心服务：先于插件与 UI 挂载，保证艺人中心 / 智能歌单 / 详情页读到的是同一份数据
    const detachPlayStats = initPlayStats(svc)
    // 宿主事件 → 插件事件总线（播放 / 队列 / 曲库 / 设置 / 日记）
    const disconnectHostEvents = connectPluginHostEvents(pm)

    // F-02: 注入 songLoaded hook，让 ResumePlugin 在每首歌曲 load 完成后尝试自动恢复。
    // 无条件注册、回调内动态查找当前实例：支持运行期移除 / 重新安装 resume 插件。
    setSongLoadedHook(() => resumeOnSongLoaded(pm))

    // 只恢复用户上次启用的插件，而不是无条件启用所有已注册插件；
    // 恢复完成后再广播 APP_READY，保证此时启用的插件都能收到
    void pm.restoreEnabled().then(() => {
      pm.emit(SystemEvent.APP_READY, { timestamp: Date.now() })
    })
    // 数据治理：加载配置、注册变更触发处理器、启动周期检测
    void useGovernanceStore.getState().init()
    loadLibrary()
      .then(async () => {
        // 首屏让出：全库 stat 校验会触发大量 IPC，延后到首帧后空闲再跑，避免与列表挂载争抢主线程
        await new Promise<void>((resolve) => setTimeout(resolve, 1500))
        // A4：启动时运行一次数据一致性校验：检出孤儿条目（磁盘文件已改名/删除）、
        // 元数据缺失 / 重复 / 时长过期 / 封面失效等问题，孤儿直接按本次校验的
        // stat 结果清理。此前这里是「pruneStaleSongs → validateLibrary」两步，
        // 各自对全库跑一次 stat（大库上是秒级双份 I/O，启动后界面持续发卡）。
        const { songs, isLoading } = useLibraryStore.getState()
        if (isLoading || songs.size === 0) return
        await useLibraryStore.getState().validateLibrary()
        // 数据治理：启动清理（延迟到首帧渲染完成后，避免与列表挂载争抢主线程）
        void useGovernanceStore.getState().startupCleanup()

        // 自动备份：设置开启且距上次自动备份超过间隔天数时，构建全量备份写入
        // userData/backups（主进程保留 10 份）。备份需曲库已加载（Dexie 为权威源），
        // 故放在 loadLibrary 完成之后；失败静默，不影响启动。
        const { autoBackupEnabled, autoBackupIntervalDays } = useSettingsStore.getState()
        if (autoBackupEnabled) {
          const lastList = await window.electronAPI?.listAutoBackups?.().catch(() => [])
          const lastMtime = lastList?.[0]?.mtimeMs ?? 0
          if (shouldRunAutoBackup(autoBackupEnabled, autoBackupIntervalDays, lastMtime)) {
            log('[App] 自动备份已过期/从未备份，执行一次')
            void runAutoBackup()
          } else {
            log('[App] 自动备份仍在间隔内，跳过')
          }
        }
      })
      .catch((e) => err('[App] loadLibrary 失败:', e))
      .finally(() => {
        // 无论成功失败都触发 onReady，避免欢迎页遮罩卡死
        onReadyRef.current?.()
      })

    return () => {
      setSongLoadedHook(null)
      disconnectHostEvents()
      detachPlayStats()
      pm.destroy()
    }
  }, [loadLibrary])
}
