/**
 * StatusBanner - 统一状态提醒条
 *
 * 此前状态提醒有三套实现：音乐库内联横幅（无圆角、手写 ×）、设置面板圆角条、
 * 播放条上方 Toast（浮层）。三者的圆角、padding、边框色、关闭按钮、无障碍语义各不相同。
 * 本组件把「常驻类提醒」收敛为一处：
 * - tone 决定配色（全部走语义 token，亮暗主题自动适配）
 * - shape=strip：全宽贴边（列表页顶部状态条）；shape=card：卡片式（面板内）
 * - compact：迷你视图 / 窄容器，缩小字号与内边距
 * - action：右侧主操作（如「取消扫描」）；onDismiss：关闭按钮
 *
 * 瞬时反馈（操作成功等）仍走 uiStore 的 Toast，不在此组件范围内。
 */

import React from 'react'
import { Icon, type IconName } from '@/components/Icon'

export type StatusTone = 'info' | 'success' | 'warning' | 'error' | 'loading'

interface ToneStyle {
  icon: IconName
  color: string
  background: string
  border: string
  spin?: boolean
}

/** 语义色全部取自 index.css token；亮色主题在 [data-theme='light'] 覆盖 */
const TONE_STYLE: Record<StatusTone, ToneStyle> = {
  info: { icon: 'Info', color: 'var(--accent)', background: 'var(--accent-light)', border: 'var(--border-accent)' },
  loading: { icon: 'Loader', color: 'var(--accent)', background: 'var(--accent-light)', border: 'var(--border-accent)', spin: true },
  success: { icon: 'CheckCircle2', color: 'var(--text-secondary)', background: 'var(--success-bg)', border: 'var(--success-border)' },
  warning: { icon: 'AlertTriangle', color: 'var(--text-secondary)', background: 'var(--warning-bg)', border: 'var(--warning-border)' },
  error: { icon: 'AlertTriangle', color: 'var(--danger)', background: 'var(--danger-bg-strong)', border: 'var(--danger-border)' },
}

export interface StatusBannerAction {
  label: string
  onClick: () => void
}

interface StatusBannerProps {
  tone: StatusTone
  children: React.ReactNode
  /** 右侧操作按钮（如「取消扫描」） */
  action?: StatusBannerAction
  /** 关闭按钮；不传则不渲染 */
  onDismiss?: () => void
  /** strip（默认）：全宽贴边；card：圆角卡片 */
  shape?: 'strip' | 'card'
  /** 迷你视图 / 窄容器 */
  compact?: boolean
}

export function StatusBanner({
  tone,
  children,
  action,
  onDismiss,
  shape = 'strip',
  compact = false,
}: StatusBannerProps) {
  const style = TONE_STYLE[tone]
  const isCard = shape === 'card'
  const fontSize = compact ? 'var(--fs-xs)' : 'var(--fs-sm)'

  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: compact ? 8 : 10,
        flexShrink: 0,
        fontSize,
        color: style.color,
        background: style.background,
        padding: isCard
          ? (compact ? '6px 10px' : '8px 12px')
          : (compact ? '4px 12px' : '6px 20px'),
        ...(isCard
          ? { borderRadius: 8, border: `1px solid ${style.border}` }
          : { borderBottom: `1px solid ${style.border}` }),
      }}
    >
      {style.spin && <style>{`@keyframes qy-banner-spin { to { transform: rotate(360deg) } }`}</style>}
      <Icon
        name={style.icon}
        size={compact ? 'xs' : 'sm'}
        style={{ flexShrink: 0, ...(style.spin ? { animation: 'qy-banner-spin 1s linear infinite' } : {}) }}
      />
      <div
        style={{
          flex: 1,
          minWidth: 0,
          // strip 单行（列表顶部状态条）；card 允许换行（面板内的确认说明）
          ...(isCard
            ? { wordBreak: 'break-word', lineHeight: 1.6 }
            : { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
        }}
      >
        {children}
      </div>
      {action && (
        <button
          type="button"
          onClick={action.onClick}
          style={{
            flexShrink: 0,
            padding: compact ? '1px 8px' : '2px 10px',
            fontSize,
            color: 'currentColor',
            background: 'transparent',
            border: '1px solid currentColor',
            borderRadius: 'var(--radius-sm)',
            cursor: 'pointer',
          }}
        >
          {action.label}
        </button>
      )}
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          title="关闭提示"
          aria-label="关闭提示"
          style={{
            flexShrink: 0,
            background: 'transparent',
            border: 'none',
            color: 'currentColor',
            cursor: 'pointer',
            fontSize: compact ? 'var(--fs-sm)' : 'var(--fs-body)',
            padding: '2px 6px',
            lineHeight: 1,
            opacity: 0.75,
          }}
        >
          ×
        </button>
      )}
    </div>
  )
}
