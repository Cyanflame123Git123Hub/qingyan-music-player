/**
 * UsageTipsDialog - 启动使用提示（独立首层小窗）
 *
 * 从欢迎页拆出的 3 条操作提示，独立于欢迎页以首层模态小窗展示：
 * - 欢迎页只保留品牌问候与「开始使用」入口
 * - 进入应用后弹出本小窗；勾选「关闭此提示不再显示此页」后写入
 *   settingsStore.showUsageTips=false，下次启动不再弹出
 * - 可在「帮助 → 使用教程」中恢复（恢复时设置 true 并立即弹出）
 */
import { useState } from 'react'
import { Icon, type IconName } from '@/components/Icon'
import { Modal } from '@/components/Modal'
import { useSettingsStore } from '@/stores/settingsStore'

const TIPS: ReadonlyArray<{ icon: IconName; label: string }> = [
  { icon: 'Play', label: '点击歌曲即可播放' },
  { icon: 'LayoutGrid', label: '左键切换布局 / 右键循环' },
  { icon: 'Settings', label: '设置页可设为默认播放器' },
]

export interface UsageTipsDialogProps {
  onClose: () => void
}

export function UsageTipsDialog({ onClose }: UsageTipsDialogProps) {
  const updateSetting = useSettingsStore((s) => s.updateSetting)
  const [dontShowAgain, setDontShowAgain] = useState(false)

  const handleClose = () => {
    if (dontShowAgain) updateSetting('showUsageTips', false)
    onClose()
  }

  return (
    <Modal
      onClose={handleClose}
      ariaLabel="使用提示"
      zIndex={2100}
      panelStyle={{ width: 440, padding: '1.5rem 1.75rem' }}
    >
      <div data-testid="usage-tips-dialog">
        <div style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: '1.125rem',
        }}>
          <h3 style={{
            margin: 0,
            fontSize: 'var(--fs-lg)',
            fontWeight: 700,
            color: 'var(--text-primary)',
          }}>
            使用提示
          </h3>
          <button
            type="button"
            aria-label="关闭使用提示"
            onClick={handleClose}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 28,
              height: 28,
              borderRadius: 8,
              border: '1px solid transparent',
              background: 'transparent',
              color: 'var(--text-muted)',
              cursor: 'pointer',
            }}
          >
            <Icon name="X" size="sm" />
          </button>
        </div>

        <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {TIPS.map((tip, index) => (
            <li key={tip.label} style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.875rem',
              padding: '0.75rem 0',
              borderBottom: index < TIPS.length - 1 ? '1px solid var(--border-subtle)' : 'none',
              color: 'var(--text-primary)',
              fontSize: 'var(--fs-md)',
            }}>
              <Icon name={tip.icon} size="md" style={{ color: 'var(--accent-soft)', flexShrink: 0 }} />
              <span>{tip.label}</span>
            </li>
          ))}
        </ul>

        <label style={{
          marginTop: '1.25rem',
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          color: 'var(--text-muted)',
          fontSize: 'var(--fs-xs)',
          cursor: 'pointer',
          userSelect: 'none',
        }}>
          <input
            type="checkbox"
            checked={dontShowAgain}
            onChange={(e) => setDontShowAgain(e.target.checked)}
            style={{ width: 14, height: 14, accentColor: 'var(--accent)', flexShrink: 0 }}
          />
          关闭此提示不再显示此页（可在「帮助-使用教程」中恢复）
        </label>

        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '1.25rem' }}>
          <button
            type="button"
            onClick={handleClose}
            style={{
              padding: '0.5rem 1.5rem',
              fontSize: 'var(--fs-sm)',
              fontWeight: 600,
              color: 'var(--text-on-accent)',
              background: 'var(--hero-gradient)',
              border: 'none',
              borderRadius: '50px',
              cursor: 'pointer',
            }}
          >
            知道了
          </button>
        </div>
      </div>
    </Modal>
  )
}

export default UsageTipsDialog
