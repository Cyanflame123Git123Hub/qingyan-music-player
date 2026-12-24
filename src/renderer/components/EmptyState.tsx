/**
 * EmptyState - 统一空态 / 占位组件
 *
 * 音乐库、播放页、歌单、歌词库等视图的「没有内容」展示此前各写一套
 * （整页居中块 / 居中纯文本 / 行内小字三种形态，padding 40/60 不等、字号与图标尺寸各异）。
 * 该组件把结构、尺寸、配色、无障碍语义收敛为一处：
 * - 图标与标题使用设计 token（--fs-4xl / --fs-3xl），随「字体大小」设置缩放
 * - compact 用于迷你视图 / 窄容器（更小的图标与内边距）
 * - actions 统一主次按钮样式，避免各视图自写 border-accent / border-subtle 多套
 *
 * 只负责渲染，不持有状态；是否展示由调用方决定。
 */

import React from 'react'
import { Icon, type IconName } from '@/components/Icon'

export interface EmptyStateAction {
  label: string
  onClick: () => void
  /** 主操作：强调色描边 + 浅底；其余为次要操作 */
  primary?: boolean
}

interface EmptyStateProps {
  icon: IconName
  title: React.ReactNode
  description?: React.ReactNode
  actions?: EmptyStateAction[]
  /** error：图标改用危险色；默认 muted */
  tone?: 'muted' | 'error'
  /** 迷你视图 / 窄容器：缩小图标与内边距 */
  compact?: boolean
  /** 加载中转圈（仅配合 Loader 图标使用） */
  busy?: boolean
}

export function EmptyState({
  icon,
  title,
  description,
  actions,
  tone = 'muted',
  compact = false,
  busy = false,
}: EmptyStateProps) {
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      style={{
        minHeight: '100%',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: compact ? '24px 16px' : '48px 20px',
        textAlign: 'center',
        color: 'var(--text-muted)',
      }}
    >
      {busy && <style>{`@keyframes qy-empty-spin { to { transform: rotate(360deg) } }`}</style>}
      <Icon
        name={icon}
        size={42}
        style={{
          color: tone === 'error' ? 'var(--danger)' : 'var(--text-muted)',
          opacity: tone === 'error' ? 1 : 0.45,
          // 尺寸走 token：跟随 --font-scale，而不是固定 32px
          width: compact ? 'var(--fs-2xl)' : 'var(--fs-4xl)',
          height: compact ? 'var(--fs-2xl)' : 'var(--fs-4xl)',
          ...(busy ? { animation: 'qy-empty-spin 1s linear infinite' } : {}),
        }}
      />
      <div
        style={{
          marginTop: compact ? 10 : 14,
          fontSize: compact ? 'var(--fs-xl)' : 'var(--fs-3xl)',
          fontWeight: 600,
          color: 'var(--text-primary)',
          lineHeight: 1.4,
          maxWidth: 560,
          wordBreak: 'break-word',
        }}
      >
        {title}
      </div>
      {description && (
        <div
          style={{
            marginTop: 8,
            fontSize: 'var(--fs-sm)',
            color: 'var(--text-muted)',
            lineHeight: 1.6,
            maxWidth: 520,
          }}
        >
          {description}
        </div>
      )}
      {actions && actions.length > 0 && (
        <div style={{ display: 'flex', gap: 8, marginTop: 16, flexWrap: 'wrap', justifyContent: 'center' }}>
          {actions.map((action) => (
            <button
              key={action.label}
              onClick={action.onClick}
              style={{
                padding: compact ? '4px 12px' : '6px 16px',
                fontSize: 'var(--fs-sm)',
                borderRadius: 6,
                cursor: 'pointer',
                color: action.primary ? 'var(--accent)' : 'var(--text-primary)',
                background: action.primary ? 'var(--accent-light)' : 'var(--glass-subtle)',
                border: '1px solid ' + (action.primary ? 'var(--border-accent)' : 'var(--border-subtle)'),
                transition: 'background var(--transition-fast)',
              }}
            >
              {action.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
