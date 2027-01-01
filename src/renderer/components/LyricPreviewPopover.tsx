/**
 * LyricPreviewPopover - 歌词小窗（L7）
 *
 * 歌曲操作菜单「查看歌词」不再直接跳转歌词页，而是就地弹出只读歌词预览：
 * - 复用 LyricCache.loadLyricText 读取（按候选链 .lrc/.txt 依次探测，与歌词页同口径）
 * - LyricSyncEngine 解析出行文本，只读渲染（无进度条 / 无 seek），超高内部滚动
 * - 小窗内保留「在歌词页打开」次级入口；无歌词时给出空态 + 「去关联歌词」引导
 * - 挂载在 App 顶层（createPortal 到 body），fixed 视口定位并夹紧，Esc / 点击外部关闭；
 *   打开期间不改动 activeTab，不打断当前页面
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Song } from '@/types'
import { Icon } from '@/components/Icon'
import { useUIStore } from '@/stores/uiStore'
import { loadLyricText } from '@/services/LyricCache'
import { LyricSyncEngine } from '@/services/LyricSyncEngine'
import { lyricCandidatesFor } from '@/utils/inferLyricPath'
import { computeAnchoredPosition } from '@/utils/popoverPosition'
import type { LyricLine } from '@/parsers/LyricParser'

/** 小窗宽度（窄窗下由 maxWidth 兜底收窄） */
const POPOVER_WIDTH = 380

/** 顶层挂载点：读 uiStore.lyricPreview，无预览目标时不渲染 */
export function LyricPreviewPopover() {
  const preview = useUIStore((s) => s.lyricPreview)
  if (!preview) return null
  return (
    <LyricPreviewWindow
      key={`${preview.song.id}|${preview.song.lyricPath ?? ''}|${preview.song.path}`}
      song={preview.song}
      anchorX={preview.x}
      anchorY={preview.y}
    />
  )
}

function LyricPreviewWindow({ song, anchorX, anchorY }: { song: Song; anchorX: number; anchorY: number }) {
  const [lines, setLines] = useState<LyricLine[]>([])
  const [loading, setLoading] = useState(true)
  const boxRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)

  const close = useCallback(() => {
    useUIStore.getState().setLyricPreview(null)
  }, [])

  // 歌词加载：按候选链（手动关联优先 → 同名 / 变体 .lrc/.txt）探测存在性后读取
  useEffect(() => {
    let cancelled = false
    const run = async () => {
      const cands = lyricCandidatesFor(song.lyricPath, song.path)
      let text: string | null = null
      for (const p of cands) {
        let target = p
        try {
          const stat = window.electronAPI?.statFiles
          if (stat) {
            const entry = (await stat([p])).get(p)
            if (entry?.exists !== true) continue
            target = entry.realPath ?? p
          }
        } catch {
          continue
        }
        const loaded = await loadLyricText(target)
        if (loaded) { text = loaded; break }
      }
      if (cancelled) return
      if (text) {
        const engine = new LyricSyncEngine()
        engine.loadFromLRC(text)
        setLines(engine.getLines())
      } else {
        setLines([])
      }
      setLoading(false)
    }
    void run()
    return () => { cancelled = true }
  }, [song.path, song.lyricPath])

  // 视口夹紧定位：先按锚点算首帧，渲染后按实际尺寸再夹紧一次，避免越界
  useLayoutEffect(() => {
    const el = boxRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const computed = computeAnchoredPosition(
      { left: anchorX, right: anchorX, top: anchorY, bottom: anchorY },
      { width: POPOVER_WIDTH, height: rect.height },
      { width: window.innerWidth, height: window.innerHeight },
      { gap: 2 },
    )
    setPos((prev) => (prev && prev.left === computed.left && prev.top === computed.top ? prev : { left: computed.left, top: computed.top }))
  }, [anchorX, anchorY, lines, loading])

  // Esc / 外部点击关闭（捕获阶段，避免被宿主 onClick 抢先）
  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      const el = boxRef.current
      if (el && !el.contains(event.target as Node)) close()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    document.addEventListener('mousedown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [close])

  const handleOpenInLyricsPage = useCallback(() => {
    const ui = useUIStore.getState()
    // 聚焦该曲并切到歌词页「歌词」分段（不改变播放）
    ui.setLyricFocusSong(song)
    ui.setLyricTabOverride('lyrics')
    ui.setTab('lyrics')
    ui.setLyricPreview(null)
  }, [song])

  const handleGoAssociate = useCallback(() => {
    const ui = useUIStore.getState()
    // 无歌词 → 到歌词库列表并带入目标 songId：歌词库临时切「全部」、定位高亮该曲行内「关联」入口
    ui.setLyricFocusSong(null)
    ui.setLyricLibraryTargetSongId(song.id)
    ui.setLyricTabOverride('library')
    ui.setTab('lyrics')
    ui.setLyricPreview(null)
  }, [song.id])

  const hasLyric = lines.length > 0

  return createPortal(
    <div
      ref={boxRef}
      role="dialog"
      aria-label={`歌词预览：${song.title}`}
      style={{
        position: 'fixed',
        left: pos?.left ?? Math.max(8, anchorX - POPOVER_WIDTH),
        top: pos?.top ?? Math.max(8, anchorY),
        visibility: pos ? 'visible' : 'hidden',
        zIndex: 1210,
        width: POPOVER_WIDTH,
        maxWidth: 'calc(100vw - 16px)',
        maxHeight: '55vh',
        display: 'flex',
        flexDirection: 'column',
        borderRadius: 10,
        border: '1px solid var(--border-glass, var(--border-subtle))',
        background: 'var(--glass-panel, var(--bg-secondary))',
        backdropFilter: 'blur(var(--blur-md, 12px))',
        WebkitBackdropFilter: 'blur(var(--blur-md, 12px))',
        boxShadow: '0 12px 32px var(--shadow-deep)',
        overflow: 'hidden',
      }}
    >
      {/* 头部：歌曲信息 + 关闭 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px', borderBottom: '1px solid var(--border-subtle)', flexShrink: 0 }}>
        <Icon name="FileText" size="sm" style={{ color: 'var(--accent)', flexShrink: 0 }} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 'var(--fs-sm)', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {song.title?.trim() || '未命名歌曲'}
          </div>
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {song.artist?.trim() || '未知艺术家'}
          </div>
        </div>
        <button
          onClick={close}
          title="关闭歌词预览"
          aria-label="关闭歌词小窗"
          style={{
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            padding: 4, borderRadius: 6, border: 'none', background: 'transparent',
            color: 'var(--text-muted)', cursor: 'pointer', flexShrink: 0,
          }}
        >
          <Icon name="X" size="sm" />
        </button>
      </div>

      {/* 正文：只读歌词行（无进度条 / 无 seek） */}
      <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '10px 14px' }}>
        {loading ? (
          <div style={{ padding: '18px 0', textAlign: 'center', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>加载中…</div>
        ) : hasLyric ? (
          <div>
            {lines.map((line, i) => (
              <div
                key={i}
                style={{
                  padding: '3px 0',
                  fontSize: 'var(--fs-sm)',
                  lineHeight: 1.7,
                  color: 'var(--text-secondary)',
                  wordBreak: 'break-word',
                }}
              >
                {line.text}
              </div>
            ))}
          </div>
        ) : (
          <div style={{ padding: '20px 8px', textAlign: 'center', color: 'var(--text-muted)' }}>
            <Icon name="Music" size="lg" style={{ opacity: 0.4 }} />
            <div style={{ marginTop: 8, fontSize: 'var(--fs-sm)' }}>暂无歌词</div>
            <div style={{ marginTop: 4, fontSize: 'var(--fs-xs)' }}>可在歌词库为该曲关联 .lrc / .txt 歌词文件</div>
          </div>
        )}
      </div>

      {/* 底部操作：在歌词页打开（次级入口）；无歌词时给出关联引导 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderTop: '1px solid var(--border-subtle)', flexShrink: 0 }}>
        <span style={{ flex: 1, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          歌词预览（只读）
        </span>
        {!loading && !hasLyric && (
          <button
            onClick={handleGoAssociate}
            title="到歌词库为该曲关联歌词文件"
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 4,
              padding: '4px 10px', borderRadius: 6, cursor: 'pointer',
              border: '1px solid var(--border-accent, var(--border-subtle))',
              background: 'var(--accent-light, transparent)', color: 'var(--accent)',
              fontSize: 'var(--fs-xs)', fontWeight: 500,
            }}
          >
            <Icon name="Link" size="xs" /> 去关联歌词
          </button>
        )}
        <button
          onClick={handleOpenInLyricsPage}
          title="在歌词页打开完整歌词"
          style={{
            display: 'inline-flex', alignItems: 'center', gap: 4,
            padding: '4px 10px', borderRadius: 6, cursor: 'pointer',
            border: '1px solid var(--border-subtle)', background: 'transparent',
            color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)',
          }}
        >
          <Icon name="ExternalLink" size="xs" /> 在歌词页打开
        </button>
      </div>
    </div>,
    document.body,
  )
}
