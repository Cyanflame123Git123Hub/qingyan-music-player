/**
 * CoverSlideshow - 动态画册（封面图库「全部」页的内嵌大图轮播舞台）
 *
 * 纯 props 驱动，不依赖 store / IPC；与 CoverViewer（弹层阅览）并列复用 ViewerImage。
 * 性能约束（针对 100+ 张封面）：
 * - 舞台仅维持「当前帧 + 离场帧」两层 DOM，预取下一张原图（解码图片 ≤3 张）
 * - 底部缩略图带窗口化：按滚动位置只渲染视口 ± 缓冲项，256px 缩略图走主进程 LRU
 * - 转场为纯 CSS opacity / transform 合成动画，零第三方动画依赖
 * - 尊重 prefers-reduced-motion
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { resolveCoverUrl } from '@/utils/coverUrl'
import { Icon } from '@/components/Icon'
import type { ViewerImage } from './CoverViewer'

export type SlideshowEffect = 'fade' | 'slide' | 'kenburns'

export const SLIDESHOW_EFFECTS: ReadonlyArray<{ key: SlideshowEffect; label: string }> = [
  { key: 'fade', label: '淡入淡出' },
  { key: 'slide', label: '滑动切换' },
  { key: 'kenburns', label: '缩放推进' },
]

/** 轮播间隔选项（ms） */
const SLIDESHOW_SPEEDS = [1000, 3000, 5000, 8000] as const
/** 转场动画时长（ms） */
const TRANSITION_MS = 600
/** 缩略图带单项宽度（含 8px 间距） */
const THUMB_STRIDE = 72
const THUMB_SIZE = 64
/** 视口上下缓冲项数 */
const THUMB_OVERSCAN = 8

function toolBtn(active?: boolean): React.CSSProperties {
  return {
    display: 'flex', alignItems: 'center', gap: 4,
    background: active ? 'var(--accent-light)' : 'var(--glass-subtle)',
    border: `1px solid ${active ? 'var(--border-accent)' : 'var(--border-subtle)'}`,
    color: active ? 'var(--accent)' : 'var(--text-secondary)',
    borderRadius: 6, padding: '4px 8px', cursor: 'pointer', fontSize: 'var(--fs-xs)',
    transition: 'all var(--transition-fast)', whiteSpace: 'nowrap',
  }
}

export interface CoverSlideshowProps {
  images: ViewerImage[]
  /** 切回网格管理视图 */
  onSwitchToGrid: () => void
  /** 点击「放大阅览」打开弹层阅览并定位到当前图（可选） */
  onOpenViewer?: (index: number) => void
}

export function CoverSlideshow({ images, onSwitchToGrid, onOpenViewer }: CoverSlideshowProps) {
  const [index, setIndex] = useState(0)
  /** 离场帧索引；null 表示动画已结束，只渲染一层 */
  const [leavingIndex, setLeavingIndex] = useState<number | null>(null)
  const [transitionId, setTransitionId] = useState(0)
  const [playing, setPlaying] = useState(true)
  const [speedIdx, setSpeedIdx] = useState(1) // 默认 3s
  const [effect, setEffect] = useState<SlideshowEffect>('fade')
  /** 缩略图带滚动位置（驱动窗口化渲染） */
  const [scrollLeft, setScrollLeft] = useState(0)
  const [viewportWidth, setViewportWidth] = useState(600)
  const stripRef = useRef<HTMLDivElement>(null)

  const count = images.length
  const safeIndex = count === 0 ? 0 : Math.min(index, count - 1)
  const current = images[safeIndex] ?? null
  const leaving = leavingIndex !== null && leavingIndex !== safeIndex ? images[leavingIndex] ?? null : null
  const speedMs = SLIDESHOW_SPEEDS[speedIdx]

  /** 跳转到指定索引：保留上一帧作为离场层，动画结束后清除 */
  const jumpTo = useCallback((target: number) => {
    if (target < 0 || target >= count || target === safeIndex) return
    setLeavingIndex(safeIndex)
    setIndex(target)
    setTransitionId((id) => id + 1)
  }, [count, safeIndex])

  const go = useCallback((delta: 1 | -1) => {
    if (count <= 1) return
    jumpTo((safeIndex + delta + count) % count)
  }, [count, safeIndex, jumpTo])

  // 缩略图带宽度随容器变化更新（驱动窗口化范围）
  useEffect(() => {
    const el = stripRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ob = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width
      if (width) setViewportWidth(width)
    })
    ob.observe(el)
    return () => ob.disconnect()
  }, [count])

  // 自动轮播：仅多图 + 播放中时启动
  useEffect(() => {
    if (!playing || count <= 1) return
    const id = setInterval(() => go(1), speedMs)
    return () => clearInterval(id)
  }, [playing, count, speedMs, go])

  // 离场动画结束后释放离场层（同时防止快速连点导致旧定时器误清新离场层）
  useEffect(() => {
    if (leavingIndex === null) return
    const id = setTimeout(() => setLeavingIndex(null), TRANSITION_MS)
    return () => clearTimeout(id)
  }, [transitionId, leavingIndex])

  // 预取下一张原图（保证切帧无白屏；仅一张，不批量解码）
  useEffect(() => {
    if (count <= 1) return
    const nextUrl = resolveCoverUrl(images[(safeIndex + 1) % count]?.path)
    if (!nextUrl) return
    const img = new Image()
    img.src = nextUrl
    return () => { img.src = '' }
  }, [images, safeIndex, count])

  // 当前项滚入缩略图带视口（窗口化下直接算 scrollLeft，无需等待 DOM 节点）
  useEffect(() => {
    const el = stripRef.current
    if (!el) return
    const target = Math.max(0, safeIndex * THUMB_STRIDE - el.clientWidth / 2 + THUMB_SIZE / 2)
    if (Math.abs(el.scrollLeft - target) > THUMB_STRIDE) {
      el.scrollLeft = target
      setScrollLeft(target)
    }
  }, [safeIndex])

  // 键盘快捷键（←/→ 切换、空格播放暂停）
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (e.key === 'ArrowRight') { go(1); return }
      if (e.key === 'ArrowLeft') { go(-1); return }
      if (e.key === ' ') { e.preventDefault(); setPlaying((p) => !p) }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [go])

  const inAnim = useMemo(() => {
    if (effect === 'slide') return 'cvss-slide-in 0.6s ease both'
    if (effect === 'kenburns') return `cvss-fade-in 0.5s ease both, cvss-kenburns ${Math.max(speedMs, 3000)}ms linear both`
    return 'cvss-fade-in 0.6s ease both'
  }, [effect, speedMs])

  const outAnim = effect === 'slide' ? 'cvss-slide-out 0.6s ease both' : 'cvss-fade-out 0.6s ease both'
  const currentUrl = resolveCoverUrl(current?.path)
  const leavingUrl = resolveCoverUrl(leaving?.path)

  // 缩略图带窗口范围（仅渲染视口 ± 8 项）
  const start = Math.max(0, Math.floor(scrollLeft / THUMB_STRIDE) - THUMB_OVERSCAN)
  const end = Math.min(count, Math.ceil((scrollLeft + viewportWidth) / THUMB_STRIDE) + THUMB_OVERSCAN)
  const visibleThumbs = useMemo(() => {
    const list: number[] = []
    for (let i = start; i < end; i++) list.push(i)
    return list
  }, [start, end])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, gap: 10 }}>
      {/* 顶部工具栏 */}
      <div style={{
        display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', flexShrink: 0,
        padding: '6px 8px', borderRadius: 10,
        background: 'var(--glass-subtle)', border: '1px solid var(--border-glass)',
      }}>
        <span style={{ fontSize: 'var(--fs-sm)', fontWeight: 600, color: 'var(--text-primary)' }}>动态画册</span>
        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', fontFamily: 'var(--font-mono, monospace)' }}>
          {count > 0 ? `${safeIndex + 1} / ${count}` : '0 / 0'}
        </span>
        <span title={current?.name} style={{
          flex: 1, minWidth: 60, fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)',
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        }}>
          {current?.name ?? '—'}
        </span>
        <button onClick={() => setPlaying((p) => !p)} disabled={count <= 1}
          style={{ ...toolBtn(playing), opacity: count <= 1 ? 0.5 : 1 }} title={playing ? '暂停轮播（空格）' : '开始轮播（空格）'}>
          <Icon name={playing ? 'Pause' : 'Play'} size="xs" /> {playing ? '暂停' : '轮播'}
        </button>
        <select value={speedIdx} onChange={(e) => setSpeedIdx(Number(e.target.value))}
          title="轮播速度" aria-label="轮播速度"
          style={{ background: 'var(--glass-strong)', fontSize: 'var(--fs-xs)', padding: '3px 4px', borderRadius: 6, color: 'var(--text-secondary)' }}>
          {SLIDESHOW_SPEEDS.map((ms, i) => (
            <option key={ms} value={i}>{ms / 1000}s</option>
          ))}
        </select>
        <select value={effect} onChange={(e) => setEffect(e.target.value as SlideshowEffect)}
          title="切换特效" aria-label="切换特效"
          style={{ background: 'var(--glass-strong)', fontSize: 'var(--fs-xs)', padding: '3px 4px', borderRadius: 6, color: 'var(--text-secondary)' }}>
          {SLIDESHOW_EFFECTS.map((it) => (
            <option key={it.key} value={it.key}>{it.label}</option>
          ))}
        </select>
        <button onClick={() => go(-1)} disabled={count <= 1} style={toolBtn()} title="上一张（←）">
          <Icon name="ChevronLeft" size="xs" />
        </button>
        <button onClick={() => go(1)} disabled={count <= 1} style={toolBtn()} title="下一张（→）">
          <Icon name="ChevronRight" size="xs" />
        </button>
        {onOpenViewer && current && (
          <button onClick={() => onOpenViewer(safeIndex)} style={toolBtn()} title="放大阅览当前封面">
            <Icon name="ZoomIn" size="xs" /> 放大
          </button>
        )}
        <button onClick={onSwitchToGrid} style={toolBtn()} title="切回网格管理（改名 / 关联 / 删除）">
          <Icon name="LayoutGrid" size="xs" /> 返回管理
        </button>
      </div>

      {/* 大图舞台：仅当前帧 + 离场帧两层 */}
      <div style={{
        flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden', borderRadius: 12,
        background: 'var(--glass-base)', border: '1px solid var(--border-glass)',
      }}>
        {count === 0 ? (
          <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 8, color: 'var(--text-muted)' }}>
            <Icon name="Image" size="xl" style={{ opacity: 0.4 }} />
            <span style={{ fontSize: 'var(--fs-sm)' }}>暂无可轮播的封面</span>
          </div>
        ) : (
          <>
            {leaving && leavingUrl && (
              <img key={`out-${leaving.path}-${transitionId}`} src={leavingUrl} alt=""
                className="cvss-out" aria-hidden draggable={false}
                style={{
                  position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain',
                  animation: outAnim, pointerEvents: 'none', userSelect: 'none',
                }}
              />
            )}
            {current && currentUrl && (
              <img key={`in-${current.path}-${transitionId}`} src={currentUrl} alt={current.name}
                className="cvss-in" draggable={false}
                style={{
                  position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain',
                  animation: inAnim, userSelect: 'none',
                }}
              />
            )}
            {/* 底部浮层：文件名 + 序号 */}
            <div style={{
              position: 'absolute', left: 0, right: 0, bottom: 0, padding: '16px 14px 8px',
              background: 'linear-gradient(transparent, var(--scrim))',
              display: 'flex', alignItems: 'center', gap: 8, pointerEvents: 'none',
            }}>
              <span style={{
                fontSize: 'var(--fs-xs)', color: 'var(--text-on-accent)',
                overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
              }}>
                {current?.name}
              </span>
              <span style={{ marginLeft: 'auto', fontSize: 'var(--fs-xs)', color: 'var(--text-on-accent)', opacity: 0.8 }}>
                {safeIndex + 1} / {count}
              </span>
            </div>
          </>
        )}
      </div>

      {/* 底部缩略图带：窗口化渲染 + 256px 缩略图 */}
      {count > 0 && (
        <div
          ref={stripRef}
          data-testid="slideshow-thumb-strip"
          onScroll={(e) => {
            setScrollLeft(e.currentTarget.scrollLeft)
            setViewportWidth(e.currentTarget.clientWidth)
          }}
          style={{
            flexShrink: 0, height: THUMB_SIZE + 12, overflowX: 'auto', overflowY: 'hidden',
            borderRadius: 10, padding: '6px 0', background: 'var(--glass-subtle)',
            border: '1px solid var(--border-glass)',
          }}
        >
          <div style={{ position: 'relative', width: count * THUMB_STRIDE, height: THUMB_SIZE }}>
            {visibleThumbs.map((i) => {
              const img = images[i]
              const thumbUrl = resolveCoverUrl(img.path, 256)
              const active = i === safeIndex
              return (
                <button
                  key={img.path}
                  type="button"
                  onClick={() => jumpTo(i)}
                  title={`${img.name}（第 ${i + 1} 张）`}
                  aria-label={`跳转第 ${i + 1} 张：${img.name}`}
                  aria-pressed={active}
                  style={{
                    position: 'absolute', left: i * THUMB_STRIDE + 4, top: 0,
                    width: THUMB_SIZE, height: THUMB_SIZE, padding: 0,
                    borderRadius: 6, overflow: 'hidden', cursor: 'pointer',
                    background: 'var(--glass-base)',
                    border: `2px solid ${active ? 'var(--border-accent)' : 'var(--border-subtle)'}`,
                    opacity: active ? 1 : 0.65,
                    transition: 'opacity var(--transition-fast), border-color var(--transition-fast)',
                  }}
                >
                  {thumbUrl ? (
                    <img src={thumbUrl} alt="" loading="lazy" draggable={false}
                      style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
                  ) : (
                    <Icon name="Image" size="xs" style={{ opacity: 0.4 }} />
                  )}
                </button>
              )
            })}
          </div>
        </div>
      )}

      <style>{`
        @keyframes cvss-fade-in { from { opacity: 0 } to { opacity: 1 } }
        @keyframes cvss-fade-out { from { opacity: 1 } to { opacity: 0 } }
        @keyframes cvss-slide-in { from { opacity: 0; transform: translateX(40px) } to { opacity: 1; transform: translateX(0) } }
        @keyframes cvss-slide-out { from { opacity: 1; transform: translateX(0) } to { opacity: 0; transform: translateX(-40px) } }
        @keyframes cvss-kenburns { from { transform: scale(1) } to { transform: scale(1.12) } }
        @media (prefers-reduced-motion: reduce) {
          .cvss-in, .cvss-out { animation-duration: 0.01ms !important; }
        }
      `}</style>
    </div>
  )
}
