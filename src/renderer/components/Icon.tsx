/**
 * Icon - 统一图标封装组件
 *
 * 基于 lucide-react，提供一致的设计规范：
 * - 主线条宽：2px（默认 strokeWidth）
 * - 圆角端点：round caps/joins
 * - 颜色继承：currentColor（自动适配 CSS color）
 * - 默认尺寸：24×24
 *
 * 支持大小预设：xs(14) sm(16) md(20) lg(24) xl(32)
 */

import * as Lucide from 'lucide-react'
import React from 'react'

export type IconName = keyof typeof Lucide

const SIZE_MAP: Record<string, number> = {
  xs: 14,
  sm: 16,
  md: 20,
  lg: 24,
  xl: 32,
}

interface IconProps {
  name: IconName
  size?: number | 'xs' | 'sm' | 'md' | 'lg' | 'xl'
  strokeWidth?: number
  className?: string
  style?: React.CSSProperties
  /** 图标激活/高亮状态（ Accent 色） */
  active?: boolean
  /** 禁用状态 */
  disabled?: boolean
}

export const Icon = React.memo(function Icon({
  name,
  size = 'md',
  strokeWidth = 2,
  className = '',
  style,
  active,
  disabled,
}: IconProps) {
  const resolvedSize = typeof size === 'number' ? size : (SIZE_MAP[size] ?? 20)
  const LucideIcon = Lucide[name] as React.ElementType

  if (!LucideIcon) {
    console.warn(`[Icon] Unknown icon name: "${name}"`)
    return null
  }

  const resolvedStyle: React.CSSProperties = {
    color: disabled
      ? 'var(--text-muted)'
      : active
        ? 'var(--accent)'
        : 'currentColor',
    width: resolvedSize,
    height: resolvedSize,
    ...style,
  }

  return (
    <LucideIcon
      className={className}
      style={resolvedStyle}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  )
})
