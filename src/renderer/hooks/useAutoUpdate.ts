/**
 * useAutoUpdate - 订阅自动更新状态（App 挂载一次）
 *
 * 主进程默认关闭自动更新：`initAutoUpdate` 判定未启用时状态恒为 disabled，
 * 本 hook 只把 disabled 写入 uiStore，AboutView 保持原手动「检查更新」链路。
 * 启用后：挂载时拉取一次当前状态（补挂载前已发生的状态变化），再订阅主进程推送。
 */

import { useEffect } from 'react'
import { useUIStore } from '@/stores/uiStore'
import type { AutoUpdateState } from '@/types'

export function useAutoUpdate(): void {
  useEffect(() => {
    const api = window.electronAPI
    if (!api?.getAutoUpdateState) return
    let cancelled = false
    const apply = (state: AutoUpdateState | null | undefined): void => {
      if (cancelled || !state) return
      useUIStore.getState().setAutoUpdate(state)
    }
    void api
      .getAutoUpdateState()
      .then(apply)
      .catch(() => {
        // 查询失败不改变默认 disabled 状态，UI 保持手动检查链路
      })
    const off = api.onAutoUpdateStatus?.(apply)
    return () => {
      cancelled = true
      off?.()
    }
  }, [])
}
