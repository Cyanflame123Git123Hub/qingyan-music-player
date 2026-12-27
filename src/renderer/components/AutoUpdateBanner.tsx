/**
 * AutoUpdateBanner - 自动更新横幅
 *
 * 消费 uiStore.autoUpdate（由 useAutoUpdate 订阅主进程推送写入）。
 * 默认关闭自动更新时状态恒为 disabled，横幅恒不渲染；
 * 「发现新版本」属于主动提醒，受设置项「更新提醒」（updateReminderEnabled）门控；
 * 「新版本已下载」是用户主动点击下载后的结果，不受提醒开关控制，始终提示「重启并安装」。
 * 仅在这两种状态显示，用户点关闭后本会话不再重显（新版本号变化 / 下载完成时重新允许）。
 * 关于页内已有完整状态行，停留在关于页时隐藏横幅避免重复提示。
 * 主窗口 Shell 标题栏下方渲染；迷你窗/桌面背景窗不走 Shell，天然不显示。
 */

import { useState } from 'react'
import { StatusBanner } from '@/components/StatusBanner'
import { useUIStore } from '@/stores/uiStore'
import { useSettingsStore } from '@/stores/settingsStore'

export function AutoUpdateBanner() {
  const state = useUIStore((s) => s.autoUpdate)
  const dismissed = useUIStore((s) => s.autoUpdateDismissed)
  const activeTab = useUIStore((s) => s.activeTab)
  const dismiss = useUIStore((s) => s.dismissAutoUpdate)
  // 自动更新是下载/安装能力：「发现新版本」横幅由独立「更新提醒」开关控制；
  // 「已下载」是用户主动下载后的结果，提醒关闭时也提示重启安装
  const reminderEnabled = useSettingsStore((s) => s.updateReminderEnabled)
  // 安装触发中防重：返回 false（未触发）或抛错时恢复可点
  const [installing, setInstalling] = useState(false)
  if (dismissed) return null
  if (activeTab === 'about') return null
  if (state.status === 'available' && !reminderEnabled) return null
  if (state.status !== 'available' && state.status !== 'downloaded') return null
  const downloaded = state.status === 'downloaded'
  const version = state.version

  const triggerInstall = (): void => {
    if (installing) return
    setInstalling(true)
    void window.electronAPI
      ?.installAutoUpdate?.()
      .then((triggered) => {
        if (!triggered) setInstalling(false)
      })
      .catch(() => setInstalling(false))
  }

  return (
    <StatusBanner
      tone="info"
      onDismiss={() => dismiss()}
      action={{
        label: downloaded ? (installing ? '正在安装…' : '重启并安装') : '查看',
        onClick: () => {
          if (downloaded) {
            triggerInstall()
            return
          }
          // 切到关于页：可下载更新 / 查看版本信息
          useUIStore.getState().setTab('about')
        },
      }}
    >
      <span style={{ flex: 1 }}>
        {downloaded
          ? (version ? `新版本 v${version} 已下载，重启后生效` : '新版本已下载，重启后生效')
          : (version
            ? `发现新版本 v${version}（当前 v${state.currentVersion}），可在「关于」页下载更新`
            : `发现新版本（当前 v${state.currentVersion}），可在「关于」页下载更新`)}
      </span>
    </StatusBanner>
  )
}
