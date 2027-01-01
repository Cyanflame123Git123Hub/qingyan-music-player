/**
 * LazyCover - 封面图懒加载组件（IntersectionObserver）
 *
 * 从 LibraryView / PlayerView 抽出：两视图原先各复制了一份，
 * 此处统一为单一实现，避免样式与行为漂移。
 */

import React, { useRef, useEffect, useState } from 'react'

interface LazyCoverProps {
  src: string
  alt: string
  /** 边长（正方形），默认 28 */
  size?: number
}

export const LazyCover = React.memo(function LazyCover({ src, alt, size = 28 }: LazyCoverProps) {
  const imgRef = useRef<HTMLImageElement>(null)
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const el = imgRef.current
    if (!el) return
    const observer = new IntersectionObserver(
      (entries) => {
        // M-2 修复：原实现加了 `&& el.src` 守卫，但本组件在 loaded=false 时
        // 故意不设置 img.src（`src={loaded ? src : undefined}`），导致 el.src 恒为
        // 空串、守卫恒 false、setLoaded(true) 永不触发、封面 opacity 永远停在 0。
        // 进入视口即触发加载（此时 props.src 可用，img.src 由 React 在下一渲染填充）。
        if (entries[0].isIntersecting) {
          setLoaded(true)
          observer.disconnect()
        }
      },
      { rootMargin: '100px' }
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // 封面路径失效 / 图片解码失败：回退到占位方块（避免显示浏览器裂图图标）
  if (failed) {
    return (
      <div
        role="img"
        aria-label={alt}
        title={alt}
        style={{
          width: size,
          height: size,
          borderRadius: 4,
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--glass-subtle, var(--bg-secondary))',
          border: '1px solid var(--border-subtle)',
          color: 'var(--text-muted)',
          fontSize: Math.max(10, Math.round(size * 0.45)),
          lineHeight: 1,
          boxShadow: 'var(--shadow-glass-sm)',
          userSelect: 'none',
        }}
      >
        ♪
      </div>
    )
  }

  return (
    <img
      ref={imgRef}
      src={loaded ? src : undefined}
      alt={alt}
      loading="lazy"
      onError={() => setFailed(true)}
      style={{
        width: size,
        height: size,
        borderRadius: 4,
        objectFit: 'cover',
        flexShrink: 0,
        boxShadow: 'var(--shadow-glass-sm)',
        opacity: loaded ? 1 : 0,
        transition: 'opacity var(--transition-fast)',
      }}
    />
  )
})

export default LazyCover
