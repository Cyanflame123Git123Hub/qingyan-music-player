/**
 * useUpdateReminder - 更新提醒（独立于自动更新；App 挂载一次）
 *
 * 由设置项 `updateReminderEnabled` 控制（默认关闭，不联网）：
 * - 开启且自动更新未启用：经主进程 `app:check-update-silent` 只读查询一次 GitHub Releases，
 *   发现新版本由主进程推送（app:update-check-result）写入 uiStore.updateNotice
 *   → 顶部 UpdateReminderBanner 提示（仅提醒，不下载；下载安装仍在「关于」页手动操作）
 * - 开启且自动更新已启用：静默检查走自动更新检查链路（结果由主进程状态推送，AutoUpdateBanner 展示）
 * - 关闭：不订阅、不发起检查、不提示；不影响「关于」页手动「检查更新」
 * 不后台轮询：开启时（含启动时已开启）检查一次。
 */

import { useEffect } from 'react'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUIStore } from '@/stores/uiStore'

export function useUpdateReminder(): void {
  const enabled = useSettingsStore((s) => s.updateReminderEnabled)

  useEffect(() => {
    const setUpdateNotice = useUIStore.getState().setUpdateNotice
    if (!enabled) {
      // 关闭提醒时清掉未关闭的手动提醒
      setUpdateNotice(null)
      return
    }
    const api = window.electronAPI
    if (!api) return
    let cancelled = false
    // 先订阅再触发：主进程只在「发现新版本」时推送结果（up-to-date / error 不打扰）
    const offSilent = api.onSilentUpdateCheck?.((result) => {
      if (cancelled || !result) return
      setUpdateNotice(result)
    })
    // 开启时检查一次；失败静默（手动「检查更新」仍可用）
    void api.checkSilentUpdate?.().catch(() => {})
    return () => {
      cancelled = true
      offSilent?.()
    }
  }, [enabled])
}
