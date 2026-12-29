/**
 * 镜像窗口（迷你播放器 / 桌面背景）跨窗口持久化同步
 *
 * 主窗口与镜像窗口同 session 共享 localStorage，但 zustand persist 只在 store
 * 创建时水合一次，不监听 storage 事件。主窗口切换可视化效果、强调色或频谱柱数后，
 * 已存在的桌面背景窗口仍持有启动时的旧值，表现为「只显示一个效果、无法切换，
 * 关闭再开启桌面背景插件仍不生效」。
 *
 * 本模块在镜像窗口监听 storage 事件，把主窗口写入的持久化字段同步到镜像 store；
 * 镜像窗口的 createStoreStorage() 为只读，setState 不会写回 localStorage，
 * 因此不会产生跨窗口回声循环。字段归一化口径与对应 store 的 merge 保持一致。
 */

import { useEffect } from 'react'
import { useUIStore, normalizeSpectrumMode } from '@/stores/uiStore'
import { useSettingsStore } from '@/stores/settingsStore'
import type { AppSettings } from '@/types'
import { THEME_PRESETS } from '@/theme/presets'
import { isMirrorWindow } from './storeStorage'

export const UI_STORAGE_KEY = 'qingyan-ui'
export const SETTINGS_STORAGE_KEY = 'qingyan-settings'

function parsePersistedState(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as { state?: unknown }
    return parsed && typeof parsed.state === 'object' && parsed.state !== null
      ? parsed.state as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

/** 同步 uiStore 的可镜像字段（效果模式与柱数按主 store merge 口径归一化） */
export function applyUIStateFromStorage(raw: string | null): void {
  const state = parsePersistedState(raw)
  if (!state) return
  const patch: {
    spectrumMode?: ReturnType<typeof normalizeSpectrumMode>
    spectrumBarCount?: number
    spectrumHintDismissed?: boolean
    canvasDiagDismissed?: boolean
  } = {}
  if ('spectrumMode' in state) patch.spectrumMode = normalizeSpectrumMode(state.spectrumMode)
  if (typeof state.spectrumBarCount === 'number' && Number.isFinite(state.spectrumBarCount)) {
    patch.spectrumBarCount = Math.max(16, Math.min(128, Math.round(state.spectrumBarCount)))
  }
  if (typeof state.spectrumHintDismissed === 'boolean') patch.spectrumHintDismissed = state.spectrumHintDismissed
  if (typeof state.canvasDiagDismissed === 'boolean') patch.canvasDiagDismissed = state.canvasDiagDismissed
  if (Object.keys(patch).length > 0) useUIStore.setState(patch)
}

/** 同步 settingsStore 中影响壁纸层绘制的字段 */
export function applySettingsStateFromStorage(raw: string | null): void {
  const state = parsePersistedState(raw)
  if (!state) return
  const patch: Partial<AppSettings> = {}
  if (state.theme === 'dark' || state.theme === 'light' || state.theme === 'system') patch.theme = state.theme
  if (THEME_PRESETS.some((p) => p.id === state.themePreset)) {
    patch.themePreset = state.themePreset as AppSettings['themePreset']
  }
  if (typeof state.accentColor === 'string') patch.accentColor = state.accentColor
  if (typeof state.reduceMotion === 'boolean') patch.reduceMotion = state.reduceMotion
  if (state.audioEngine === 'mpv' || state.audioEngine === 'legacy') patch.audioEngine = state.audioEngine
  if (typeof state.mpvSpectrumEnabled === 'boolean') patch.mpvSpectrumEnabled = state.mpvSpectrumEnabled
  if (Object.keys(patch).length > 0) useSettingsStore.setState(patch)
}

/** 镜像窗口安装 storage 监听；主窗口不安装（自身就是写入方） */
export function installMirrorStoreSync(): () => void {
  if (!isMirrorWindow()) return () => {}
  const onStorage = (e: StorageEvent) => {
    if (e.key === UI_STORAGE_KEY) applyUIStateFromStorage(e.newValue)
    else if (e.key === SETTINGS_STORAGE_KEY) applySettingsStateFromStorage(e.newValue)
  }
  window.addEventListener('storage', onStorage)
  return () => window.removeEventListener('storage', onStorage)
}

/** 在镜像窗口根组件挂载一次跨窗口同步 */
export function useMirrorStoreSync(): void {
  useEffect(() => installMirrorStoreSync(), [])
}
