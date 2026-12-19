/**
 * CoverViewer - 封面图片阅览模块（独立可复用）
 *
 * 与管理模块完全解耦：不依赖任何 store / electronAPI，仅消费纯 props
 * （ViewerImage[] + 回调），可嵌入图库页、歌曲详情、播放器等任意业务场景。
 *
 * 三种阅览模式（共享同一份 images 与 currentIndex，切换无需重新加载资源）：
 * - zoom      单张放大阅览：鼠标滚轮缩放（1–8×）、按住拖拽平移、双击复位，
 *             任意尺寸图片 contain 自适应展示
 * - slideshow 幻灯片：自动轮播（速度 1/3/5/8s 可调）、播放/暂停、上一张/下一张
 * - timeline  动态浏览：按修改时间（上传顺序）升序分组的时间轴，缩略图懒加载，
 *             点击任意图跳入放大模式继续浏览
 *
 * 通用能力：键盘快捷键（←/→ 切换、+/- 缩放、空格播放/暂停、1/2/3 切模式、
 * Esc 关闭）、加载状态指示、异常图片兜底占位、工具栏 flex-wrap 响应式。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { resolveCoverUrl } from '@/utils/coverUrl'
import { Icon } from '@/components/Icon'

/** 阅览模块入参图片：与 CoverFileInfo 解耦的最小字段集（可复用于任意图片源） */
export interface ViewerImage {
  /** 图片绝对路径（经 resolveCoverUrl 转 local-media URL）或任意可直接加载的 URL */
  path: string
  /** 展示名 */
  name: string
  /** 修改时间（epoch ms，可选）：时间轴模式排序分组依据，缺省按传入顺序 */
  mtime?: number
  size?: number
  ext?: string
}

export type ViewerMode = 'zoom' | 'slideshow' | 'timeline'

/** 幻灯片轮播间隔选项（ms） */
const SLIDESHOW_SPEEDS = [1000, 3000, 5000, 8000] as const
const ZOOM_MIN = 1
const ZOOM_MAX = 8
const ZOOM_STEP = 1.2

/** 图片 URL 解析：阅览模块内唯一的路径消费点 */
function toUrl(img: ViewerImage): string | null {
  return resolveCoverUrl(img.path)
}

/* ── 工具栏按钮 ── */
function toolbarBtn(active?: boolean): React.CSSProperties {
  return {
    display: 'flex', alignItems: 'center', gap: 4,
    background: active ? 'var(--accent-light)' : 'var(--glass-subtle)',
    border: `1px solid ${active ? 'var(--border-accent)' : 'var(--border-subtle)'}`,
    color: active ? 'var(--accent)' : 'var(--text-secondary)',
    borderRadius: 6, padding: '4px 8px', cursor: 'pointer', fontSize: 'var(--fs-xs)',
    transition: 'all var(--transition-fast)', whiteSpace: 'nowrap',
  }
}

/* ── 懒加载缩略图（时间轴模式）：IntersectionObserver 进入视口后才设 src ── */
function LazyThumb({ img, onClick, index }: { img: ViewerImage; onClick: () => void; index: number }) {
  const ref = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  const url = toUrl(img)

  useEffect(() => {
    const el = ref.current
    if (!el || visible) return
    const ob = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting) {
        setVisible(true)
        ob.disconnect()
      }
    }, { rootMargin: '300px' })
    ob.observe(el)
    return () => ob.disconnect()
  }, [visible])

  return (
    <div
      ref={ref}
      onClick={onClick}
      title={`${img.name}（第 ${index + 1} 张）`}
      style={{
        position: 'relative', aspectRatio: '1 / 1', borderRadius: 8, overflow: 'hidden',
        background: 'var(--glass-subtle)', border: '1px solid var(--border-subtle)',
        cursor: 'pointer', transition: 'border-color var(--transition-fast)',
      }}
      onMouseEnter={(e) => { (e.currentTarget as HTMLDivElement).style.borderColor = 'var(--border-accent)' }}
      onMouseLeave={(e) => { (e.currentTarget as HTMLDivElement).style.borderColor = 'var(--border-subtle)' }}
    >
      {visible && url && !failed ? (
        <img src={url} alt={img.name} loading="lazy"
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', opacity: loaded ? 1 : 0, transition: 'opacity var(--transition-fast)' }}
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
        />
      ) : failed ? (
        <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)', gap: 2, fontSize: 'var(--fs-xs)' }}>
          <Icon name="ImageOff" size="sm" />
          <span style={{ maxWidth: '92%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{img.name}</span>
        </div>
      ) : (
        <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
          <Icon name="Image" size="sm" style={{ opacity: 0.4 }} />
        </div>
      )}
    </div>
  )
}

/* ── 单张放大视图：滚轮缩放 + 拖拽平移 + contain 自适应 ── */
function ZoomStage({ img, zoom, offset, setZoom, setOffset, onLoaded, onError, failed, loading }: {
  img: ViewerImage
  zoom: number
  offset: { x: number; y: number }
  setZoom: (updater: (z: number) => number) => void
  setOffset: (updater: (o: { x: number; y: number }) => { x: number; y: number }) => void
  onLoaded: () => void
  onError: () => void
  failed: boolean
  loading: boolean
}) {
  const stageRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ px: number; py: number } | null>(null)
  /** 平移中标志（state）：渲染期决定是否关闭 transform 过渡（ref 不可在渲染期读取） */
  const [panning, setPanning] = useState(false)
  const url = toUrl(img)

  const clampOffset = useCallback((o: { x: number; y: number }, scale: number): { x: number; y: number } => {
    const rect = stageRef.current?.getBoundingClientRect()
    if (!rect || scale <= 1) return { x: 0, y: 0 }
    const maxX = (rect.width * (scale - 1)) / 2
    const maxY = (rect.height * (scale - 1)) / 2
    return {
      x: Math.max(-maxX, Math.min(maxX, o.x)),
      y: Math.max(-maxY, Math.min(maxY, o.y)),
    }
  }, [])

  return (
    <div
      ref={stageRef}
      data-no-drag
      style={{
        flex: 1, minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
        overflow: 'hidden', position: 'relative', cursor: zoom > 1 ? 'grab' : 'default',
        background: 'var(--glass-base)',
      }}
      onWheel={(e) => {
        e.preventDefault()
        setZoom((z) => {
          const next = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, e.deltaY < 0 ? z * ZOOM_STEP : z / ZOOM_STEP))
          if (next <= ZOOM_MIN) return ZOOM_MIN
          return next
        })
        setOffset((o) => clampOffset(o, zoom))
      }}
      onDoubleClick={() => {
        setZoom((z) => (z > 1.05 ? 1 : 2.5))
        setOffset(() => ({ x: 0, y: 0 }))
      }}
      onPointerDown={(e) => {
        if (zoom <= 1) return
        dragRef.current = { px: e.clientX, py: e.clientY }
        setPanning(true)
        ;(e.currentTarget as HTMLDivElement).style.cursor = 'grabbing'
        ;(e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        const drag = dragRef.current
        if (!drag) return
        const dx = e.clientX - drag.px
        const dy = e.clientY - drag.py
        dragRef.current = { px: e.clientX, py: e.clientY }
        setOffset((o) => clampOffset({ x: o.x + dx, y: o.y + dy }, zoom))
      }}
      onPointerUp={(e) => {
        dragRef.current = null
        setPanning(false)
        ;(e.currentTarget as HTMLDivElement).style.cursor = zoom > 1 ? 'grab' : 'default'
      }}
    >
      {failed ? (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, color: 'var(--text-muted)' }}>
          <Icon name="ImageOff" size="xl" />
          <div style={{ fontSize: 'var(--fs-sm)' }}>图片无法加载</div>
          <div style={{ fontSize: 'var(--fs-xs)', wordBreak: 'break-all', maxWidth: 320, textAlign: 'center' }}>{img.name}</div>
        </div>
      ) : (
        <>
          <img
            key={img.path}
            src={url ?? undefined}
            alt={img.name}
            draggable={false}
            onLoad={onLoaded}
            onError={onError}
            style={{
              maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', display: 'block',
              userSelect: 'none',
              transform: `translate(${offset.x}px, ${offset.y}px) scale(${zoom})`,
              transition: panning ? 'none' : 'transform var(--transition-fast)',
              opacity: loading ? 0 : 1,
            }}
          />
          {loading && (
            <div style={{
              position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
              pointerEvents: 'none', color: 'var(--text-muted)',
            }}>
              <span style={{
                width: 28, height: 28, borderRadius: '50%',
                border: '3px solid var(--border-subtle)', borderTopColor: 'var(--accent)',
                animation: 'cv-spin 0.8s linear infinite', display: 'block',
              }} />
            </div>
          )}
        </>
      )}
      {/* 缩放指示 */}
      {zoom > 1.001 && (
        <div style={{
          position: 'absolute', bottom: 10, right: 10, padding: '3px 10px', borderRadius: 12,
          background: 'var(--scrim)', color: 'var(--text-on-accent)', fontSize: 'var(--fs-xs)',
          pointerEvents: 'none',
        }}>
          {Math.round(zoom * 100)}% · 双击复位
        </div>
      )}
      <style>{`@keyframes cv-spin { to { transform: rotate(360deg) } }`}</style>
    </div>
  )
}

/* ── 时间轴分组：按 mtime 升序（上传顺序），缺省按传入顺序 ── */
function groupByDay(images: ViewerImage[]): Array<{ label: string; items: Array<{ img: ViewerImage; index: number }> }> {
  const groups = new Map<string, Array<{ img: ViewerImage; index: number }>>()
  images.forEach((img, index) => {
    const label = img.mtime
      ? new Date(img.mtime).toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
      : '未知时间'
    const list = groups.get(label)
    if (list) list.push({ img, index })
    else groups.set(label, [{ img, index }])
  })
  // mtime 缺省（'未知时间'）组排最后，其余按日期升序（早→晚，即上传顺序）
  return Array.from(groups.entries())
    .sort(([a], [b]) => {
      if (a === '未知时间') return 1
      if (b === '未知时间') return -1
      return a.localeCompare(b)
    })
    .map(([label, items]) => ({ label, items }))
}

export function CoverViewer({ images, initialIndex = 0, onClose, embedded = false }: CoverViewerProps) {
  const [mode, setMode] = useState<ViewerMode>('zoom')
  /** 当前图片索引：三种模式共享，切换模式不重载资源 */
  const [index, setIndex] = useState(() => Math.min(Math.max(0, initialIndex), Math.max(0, images.length - 1)))
  const [zoom, setZoomState] = useState(1)
  const [offset, setOffsetState] = useState({ x: 0, y: 0 })
  const [playing, setPlaying] = useState(false)
  const [speedIdx, setSpeedIdx] = useState(1) // 默认 3s
  /** 当前图加载/失败状态（按路径记忆，来回切换不闪烁） */
  const [loadedMap, setLoadedMap] = useState<Record<string, boolean>>({})
  const [failedMap, setFailedMap] = useState<Record<string, boolean>>({})

  const current = images[index] ?? null
  const loading = current ? !loadedMap[current.path] && !failedMap[current.path] : false
  const failed = current ? !!failedMap[current.path] : false

  const setZoom = useCallback((updater: (z: number) => number) => setZoomState(updater), [])
  const setOffset = useCallback((updater: (o: { x: number; y: number }) => { x: number; y: number }) => setOffsetState(updater), [])

  const go = useCallback((delta: 1 | -1) => {
    setIndex((i) => (images.length === 0 ? 0 : (i + delta + images.length) % images.length))
    setZoomState(1)
    setOffsetState({ x: 0, y: 0 })
  }, [images.length])

  const jumpTo = useCallback((i: number) => {
    setIndex(i)
    setZoomState(1)
    setOffsetState({ x: 0, y: 0 })
    setMode('zoom')
  }, [])

  // 幻灯片自动轮播
  useEffect(() => {
    if (mode !== 'slideshow' || !playing || images.length <= 1) return
    const id = setInterval(() => go(1), SLIDESHOW_SPEEDS[speedIdx])
    return () => clearInterval(id)
  }, [mode, playing, speedIdx, go, images.length])

  // 键盘快捷键
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { onClose?.(); return }
      if (e.key === 'ArrowRight') { go(1); return }
      if (e.key === 'ArrowLeft') { go(-1); return }
      if (mode === 'slideshow' && e.key === ' ') { e.preventDefault(); setPlaying((p) => !p); return }
      if (e.key === '+' || e.key === '=') { setZoomState((z) => Math.min(ZOOM_MAX, z * ZOOM_STEP)); return }
      if (e.key === '-') { setZoomState((z) => Math.max(ZOOM_MIN, z / ZOOM_STEP)); return }
      if (e.key === '1') setMode('zoom')
      if (e.key === '2') setMode('slideshow')
      if (e.key === '3') setMode('timeline')
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [mode, go, onClose])

  const timelineGroups = useMemo(() => groupByDay(images), [images])

  return (
    <div
      role="dialog"
      aria-label="封面阅览"
      style={{
        position: embedded ? 'absolute' : 'fixed',
        inset: embedded ? 0 : 0,
        display: 'flex', flexDirection: 'column',
        background: embedded ? 'var(--glass-panel)' : 'var(--scrim-backdrop, var(--bg-primary))',
        backdropFilter: embedded ? undefined : 'blur(8px)',
        WebkitBackdropFilter: embedded ? undefined : 'blur(8px)',
        zIndex: embedded ? 5 : 2000,
        ...(embedded ? {} : { padding: 12 }),
      }}
    >
      {/* 顶部工具栏（右侧预留 48px：避免被右上角悬浮关闭按钮遮挡） */}
      <div style={{
        display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap',
        padding: '8px 48px 8px 10px', flexShrink: 0, borderBottom: '1px solid var(--border-subtle)',
      }}>
        {/* 模式切换（共享 index，无感切换） */}
        <button onClick={() => setMode('zoom')} style={toolbarBtn(mode === 'zoom')} title="单张放大阅览（滚轮缩放 / 拖拽查看，快捷键 1）">
          <Icon name="ZoomIn" size="xs" /> 放大
        </button>
        <button onClick={() => setMode('slideshow')} style={toolbarBtn(mode === 'slideshow')} title="幻灯片浏览（快捷键 2）">
          <Icon name="Images" size="xs" /> 幻灯片
        </button>
        <button onClick={() => setMode('timeline')} style={toolbarBtn(mode === 'timeline')} title="按时间轴浏览（快捷键 3）">
          <Icon name="History" size="xs" /> 时间轴
        </button>

        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', margin: '0 4px', fontFamily: 'var(--font-mono, monospace)' }}>
          {images.length > 0 ? `${index + 1} / ${images.length}` : '0 / 0'}
        </span>
        <span title={current?.name} style={{
          flex: 1, minWidth: 60, fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)',
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
          marginRight: 4,
        }}>
          {current?.name ?? '—'}
        </span>

        {/* 幻灯片控制（仅幻灯片模式显示） */}
        {mode === 'slideshow' && (
          <>
            <button onClick={() => setPlaying((p) => !p)} style={toolbarBtn(playing)} title={playing ? '暂停轮播（空格）' : '开始轮播（空格）'}>
              <Icon name={playing ? 'Pause' : 'Play'} size="xs" /> {playing ? '暂停' : '轮播'}
            </button>
            <select
              value={speedIdx}
              onChange={(e) => setSpeedIdx(Number(e.target.value))}
              title="轮播速度"
              style={{
                background: 'var(--glass-strong)', border: '1px solid var(--border-subtle)', borderRadius: 6,
                color: 'var(--text-primary)', fontSize: 'var(--fs-xs)', padding: '3px 4px', outline: 'none',
              }}
            >
              {SLIDESHOW_SPEEDS.map((ms, i) => (
                <option key={ms} value={i}>{ms / 1000}s / 张</option>
              ))}
            </select>
          </>
        )}

        {/* 上一张 / 下一张 */}
        {mode !== 'timeline' && (
          <>
            <button onClick={() => go(-1)} style={{ ...toolbarBtn(), flexShrink: 0 }} title="上一张（←）" disabled={images.length <= 1}>
              <Icon name="ChevronLeft" size="xs" />
            </button>
            <button onClick={() => go(1)} style={{ ...toolbarBtn(), flexShrink: 0 }} title="下一张（→）" disabled={images.length <= 1}>
              <Icon name="ChevronRight" size="xs" />
            </button>
          </>
        )}
      </div>

      {/* 右上角悬浮关闭按钮：脱离工具栏流式布局，工具栏换行 / 窄屏被挤满时仍可点关闭（旧版关闭按钮是工具栏末尾流内元素，换行后看起来像消失） */}
      {onClose && (
        <button
          onClick={() => onClose?.()}
          title="关闭阅览（Esc）"
          aria-label="关闭阅览"
          style={{
            position: 'absolute', top: 8, right: 10, zIndex: 10,
            width: 30, height: 30, display: 'flex', alignItems: 'center', justifyContent: 'center',
            background: 'var(--glass-strong)', border: '1px solid var(--border-glass)',
            color: 'var(--text-secondary)', cursor: 'pointer', borderRadius: 8,
            transition: 'all var(--transition-fast)',
          }}
          onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-primary)'; (e.currentTarget as HTMLButtonElement).style.borderColor = 'var(--border-highlight)' }}
          onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-secondary)'; (e.currentTarget as HTMLButtonElement).style.borderColor = 'var(--border-glass)' }}
        >
          <Icon name="X" size="sm" />
        </button>
      )}

      {/* 内容区 */}
      {images.length === 0 ? (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 8, color: 'var(--text-muted)' }}>
          <Icon name="Image" size="xl" style={{ opacity: 0.4 }} />
          <span style={{ fontSize: 'var(--fs-sm)' }}>没有可阅览的图片</span>
        </div>
      ) : mode === 'timeline' ? (
        /* 时间轴模式：按日分组的懒加载网格 */
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 18 }}>
          {timelineGroups.map((g) => (
            <div key={g.label} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Icon name="Clock" size="xs" style={{ color: 'var(--accent)' }} />
                <span style={{ fontSize: 'var(--fs-xs)', fontWeight: 600, color: 'var(--text-secondary)', fontFamily: 'var(--font-mono, monospace)' }}>{g.label}</span>
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{g.items.length} 张</span>
                <div style={{ flex: 1, height: 1, background: 'var(--border-subtle)' }} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(110px, 1fr))', gap: 8 }}>
                {g.items.map(({ img, index: i }) => (
                  <LazyThumb key={img.path} img={img} index={i} onClick={() => jumpTo(i)} />
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : (
        /* 放大 / 幻灯片模式：同一舞台，幻灯片定时切图 */
        <ZoomStage
          img={current}
          zoom={zoom}
          offset={offset}
          setZoom={setZoom}
          setOffset={setOffset}
          onLoaded={() => current && setLoadedMap((m) => ({ ...m, [current.path]: true }))}
          onError={() => current && setFailedMap((m) => ({ ...m, [current.path]: true }))}
          failed={failed}
          loading={loading}
        />
      )}

      {/* 幻灯片缩略图导轨（幻灯片模式显示，点击跳转） */}
      {mode === 'slideshow' && images.length > 0 && (
        <div style={{
          flexShrink: 0, display: 'flex', gap: 6, padding: '8px 12px', overflowX: 'auto',
          borderTop: '1px solid var(--border-subtle)',
        }}>
          {images.map((img, i) => (
            <div
              key={img.path}
              onClick={() => setIndex(i)}
              title={img.name}
              style={{
                width: 44, height: 44, flexShrink: 0, borderRadius: 6, overflow: 'hidden',
                border: `2px solid ${i === index ? 'var(--border-accent)' : 'var(--border-subtle)'}`,
                background: 'var(--glass-subtle)', cursor: 'pointer', opacity: i === index ? 1 : 0.6,
              }}
            >
              <img src={toUrl(img) ?? undefined} alt="" loading="lazy"
                style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export interface CoverViewerProps {
  images: ViewerImage[]
  /** 初始定位的图片索引 */
  initialIndex?: number
  /** 关闭回调（不传则隐藏关闭按钮） */
  onClose?: () => void
  /** 内嵌模式：填满最近的定位父容器；默认全屏模态 */
  embedded?: boolean
}
