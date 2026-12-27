/**
 * UpdateReminderBanner - 手动链路更新提醒横幅（自动更新未启用时）
 *
 * 消费 uiStore.updateNotice（由 useUpdateReminder 启动检查写入，或「关于」页手动检查发现新版本后写入）。
 * 仅在「更新提醒」开启、发现新版本时提示；不下载不安装，点「查看」到「关于」页手动前往下载。
 * 关于页内已有完整结果展示，停留在关于页时隐藏横幅避免重复提示。
 */

import { StatusBanner } from '@/components/StatusBanner'
import { useUIStore } from '@/stores/uiStore'
import { useSettingsStore } from '@/stores/settingsStore'

export function UpdateReminderBanner() {
  const notice = useUIStore((s) => s.updateNotice)
  const dismissed = useUIStore((s) => s.updateNoticeDismissed)
  const activeTab = useUIStore((s) => s.activeTab)
  const enabled = useSettingsStore((s) => s.updateReminderEnabled)
  if (!enabled || dismissed || activeTab === 'about') return null
  if (!notice || notice.status !== 'update-available') return null
  return (
    <StatusBanner
      tone="info"
      onDismiss={() => useUIStore.getState().dismissUpdateNotice()}
      action={{
        label: '查看',
        onClick: () => useUIStore.getState().setTab('about'),
      }}
    >
      <span style={{ flex: 1 }}>
        发现新版本 v{notice.latestVersion}（当前 v{notice.currentVersion}），可在「关于」页查看下载方式
      </span>
    </StatusBanner>
  )
}
