/**
 * Logo - 青焰音乐日记品牌标志
 *
 * 设计规格：
 * - 火焰 + 音符融合造型，象征"青焰"（青色火焰）
 * - 渐变色：主品牌色 var(--accent) → var(--accent-soft) → var(--accent-soft)
 * - 支持多种尺寸（16px ~ 256px）
 * - 圆角矩形背景，适配深色/浅色主题
 *
 * 视觉优化 v2：
 * - 优化火焰贝塞尔曲线，形变更流畅
 * - 增加光晕层和粒子装饰
 * - 改进音符位置比例关系
 */

import React from 'react'

interface LogoProps {
  size?: number
  /** 'full' = 图标+文字, 'icon' = 仅图形, 'wordmark' = 仅文字 */
  variant?: 'full' | 'icon' | 'wordmark'
  showText?: boolean
  className?: string
  style?: React.CSSProperties
  /** 是否显示光晕效果（仅在较大尺寸下明显） */
  glow?: boolean
}

export const Logo = React.memo(function Logo({
  size = 32,
  variant = 'full',
  showText = true,
  className = '',
  style,
  glow = false,
}: LogoProps) {
  const isIconOnly = variant === 'icon'
  const isWordmarkOnly = variant === 'wordmark'
  const showGlow = glow && size >= 24

  if (isWordmarkOnly) {
    const wordmarkFontSize = Math.round(size * 0.45)
    return (
      <span
        className={className}
        style={{
          ...style,
          fontSize: wordmarkFontSize,
          fontWeight: 800,
          background: 'var(--hero-gradient)',
          WebkitBackgroundClip: 'text',
          WebkitTextFillColor: 'transparent',
          letterSpacing: '-0.02em',
          lineHeight: 1.2,
          display: 'block',
        }}
      >
        青焰音乐日记
      </span>
    )
  }

  return (
    <div
      className={className}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: isIconOnly ? 0 : Math.max(6, size * 0.2),
        ...style,
      }}
    >
      {!isWordmarkOnly && (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          style={{ flexShrink: 0, display: 'block' }}
        >
          <defs>
            {/* 火焰渐变：青 → 紫 → 粉 */}
            <linearGradient id="logoFlameGrad_v2" x1="6" y1="2" x2="18" y2="19" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="var(--accent)" />
              <stop offset="55%" stopColor="var(--accent-soft)" />
              <stop offset="100%" stopColor="var(--accent-soft)" />
            </linearGradient>
            {/* 内焰高光 */}
            <linearGradient id="logoFlameHighlight_v2" x1="8.5" y1="7" x2="15.5" y2="19.5" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#ffffff" stopOpacity="0.7" />
              <stop offset="60%" stopColor="#ffffff" stopOpacity="0.15" />
              <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
            </linearGradient>
            {/* 音符渐变（反向） */}
            <linearGradient id="logoNoteGrad_v2" x1="9.5" y1="16.5" x2="4.5" y2="21.5" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="var(--accent-soft)" />
              <stop offset="100%" stopColor="var(--accent)" />
            </linearGradient>
            {/* 连接线渐变 */}
            <linearGradient id="logoLineGrad_v2" x1="9.2" y1="17.5" x2="15.7" y2="14.2" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="var(--accent-soft)" />
              <stop offset="100%" stopColor="var(--accent)" />
            </linearGradient>
            {/* 光晕滤镜 */}
            <filter id="logoGlow_v2" x="-50%" y="-50%" width="200%" height="200%">
              <feGaussianBlur stdDeviation={Math.max(0.5, size / 48)} result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>
          {showGlow && <g filter="url(#logoGlow_v2)" opacity="0.6">
            <path
              d="M12 2C8.5 6 6 9 6 13a6 6 0 0 0 12 0c0-4-3-7-6-11z"
              fill="url(#logoFlameGrad_v2)"
            />
          </g>}
          {/* 火焰主体 */}
          <path
            d="M12 2C8.5 6 6 9 6 13a6 6 0 0 0 12 0c0-4-3-7-6-11z"
            fill="url(#logoFlameGrad_v2)"
            opacity="0.95"
          />
          {/* 内焰高光 */}
          <path
            d="M12 7c-2 2.5-3.5 4.5-3.5 6.5a3.5 3.5 0 0 0 7 0C15.5 11.5 14 9.5 12 7z"
            fill="url(#logoFlameHighlight_v2)"
            opacity="0.85"
          />
          {/* 音符圆点 - 左下 */}
          <circle cx="7" cy="19" r="2.5" fill="url(#logoNoteGrad_v2)" />
          {/* 音符圆点 - 右上（较小） */}
          <circle cx="17.5" cy="16" r="1.8" fill="url(#logoNoteGrad_v2)" opacity="0.8" />
          {/* 音符连接线 */}
          <line x1="9.2" y1="17.5" x2="15.7" y2="14.2" stroke="url(#logoLineGrad_v2)" strokeWidth="1.2" strokeLinecap="round" />
          {/* 装饰性火花 */}
          <circle cx="4" cy="8" r="0.6" fill="var(--accent-soft)" opacity="0.6" />
          <circle cx="19.5" cy="5.5" r="0.5" fill="var(--accent-soft)" opacity="0.5" />
          <circle cx="16" cy="2" r="0.4" fill="var(--accent)" opacity="0.7" />
        </svg>
      )}
      {!isIconOnly && showText && (
        <span
          style={{
            fontSize: 'var(--fs-xs)',
            fontWeight: 700,
            color: 'var(--text-primary)',
            letterSpacing: '-0.01em',
            lineHeight: 1.2,
            whiteSpace: 'nowrap',
          }}
        >
          青焰音乐日记
        </span>
      )}
    </div>
  )
})
