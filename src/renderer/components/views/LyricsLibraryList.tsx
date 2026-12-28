/**
 * LyricsLibraryList - 全库歌词管理列表
 *
 * 在未播放（无当前歌曲）时于歌词页展示，让歌词页不再是空态：
 * - 列出全部歌曲的歌词状态（已关联 / 缺失 / 未检测），支持按名称搜索与「仅看缺失」筛选
 * - 自动关联：按「同名 .lrc」推断歌词路径（inferLyricPath）并批量探测存在性
 * - 手动关联：从磁盘挑选一个 .lrc 文件绑定到歌曲（写入 song.lyricPath）
 * - 编辑保存：模态编辑器内修改歌词，保存走 lyric:write 落盘 + updateSong
 *   记录 lyricPath，并 invalidateLyricText 让正在显示的歌词视图即时刷新
 *
 * 行高与样式复用 LibraryView 的 CSS 变量口径，视觉与其他列表一致。
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { Song } from '@/types'
import { useLibraryStore, selectSortedSongs } from '@/stores/libraryStore'
import { useQueueStore } from '@/stores/queueStore'
import { useAudioStore } from '@/stores/audioStore'
import { useUIStore } from '@/stores/uiStore'
import { lyricCandidatesFor } from '@/utils/inferLyricPath'
import {
  countLyricLinkFilters,
  filterLyricLibrarySongs,
  lyricStatusOf,
  type LyricLinkFilter,
  type LyricStatus,
} from '@/utils/lyricLibraryFilter'
import { formatDuration, err } from '@/utils/helpers'
import { invalidateLyricText, loadLyricText } from '@/services/LyricCache'
import { LyricSyncEngine } from '@/services/LyricSyncEngine'
import { analyzeQuoteLines } from '@/utils/lyricQuoteAnalysis'
import { LyricCardModal } from '@/components/views/LyricCardModal'
import type { LyricLine } from '@/parsers/LyricParser'
import { Icon } from '@/components/Icon'
import { EmptyState } from '@/components/EmptyState'

/**
 * T24：计算歌曲的有效歌词路径（展示 / 编辑目标）。
 * 手动关联优先；否则取 lyricExistence 命中的首个存在候选路径；都没有时
 * 回落首选候选（同名 .lrc，供编辑器新建 / 手动关联使用）。
 */
function effectiveLyricPath(song: Song, entry?: { status: string; path?: string }): string | null {
  if (song.lyricPath) return song.lyricPath
  if (entry?.status === 'has' && entry.path) return entry.path
  const cands = lyricCandidatesFor(undefined, song.path)
  return cands.length > 0 ? cands[0] : null
}

/**
 * 编辑器专用：foundPath 为探测命中路径（字符串）时的有效歌词路径。
 * 手动关联优先；否则用命中路径；都没有时回落首选候选（供编辑器新建 / 手动关联）。
 */
function effectiveLyricPathWithFound(song: Song, foundPath?: string | null): string | null {
  if (song.lyricPath) return song.lyricPath
  if (foundPath) return foundPath
  const cands = lyricCandidatesFor(undefined, song.path)
  return cands.length > 0 ? cands[0] : null
}

/**
 * LyricsLibraryList - 主列表。
 * 不接 props：数据全部从 store 读取，作为歌词页无歌曲时的默认视图挂载。
 * 可选 onPlayAfter：点击某行播放后回调（父级据此切回歌词 tab，实现管理→播放闭环）。
 */
export function LyricsLibraryList({
  onPlayAfter,
  query = '',
  linkFilter = 'linked',
  detecting = false,
  targetSongId = null,
  onClearFilter,
  onClearQuery,
}: {
  onPlayAfter?: () => void
  /** 歌词库独立搜索词，由父级标题行提供 */
  query?: string
  /** 三态筛选：全部 / 已关联（默认）/ 仅看缺失 */
  linkFilter?: LyricLinkFilter
  /** 首帧真实态探测中：避免默认「已关联」闪空态 */
  detecting?: boolean
  /** 「去关联歌词」带入的目标歌曲 ID：定位并高亮其行内「关联」入口 */
  targetSongId?: string | null
  onClearFilter?: () => void
  onClearQuery?: () => void
} = {}) {
  const songs = useLibraryStore((s) => s.songs)
  const updateSong = useLibraryStore((s) => s.updateSong)
  // L3 口径统一：歌词真实存在性改消费曲库级缓存（libraryStore.lyricExistence），
  // 删除本组件自建 statusMap 与独立 statFiles 探测——与音乐库筛选、
  // 播放页统计卡同口径；缓存由 refreshLyricExistence 维护（歌曲集合变化 / 文件监听 / 手动关联）。
  const lyricExistence = useLibraryStore((s) => s.lyricExistence)
  // 挂载时补一次刷新（与 PlayerView/LibraryView 同款：服务层按候选路径缓存，无重复 IPC）
  const refreshLyricExistence = useLibraryStore((s) => s.refreshLyricExistence)
  useEffect(() => {
    void refreshLyricExistence()
  }, [refreshLyricExistence])
  // 正在编辑歌词的歌曲（命中路径取自 lyricExistence，供编辑器定位实际文件）
  const [editingSong, setEditingSong] = useState<{ song: Song; foundPath: string | null } | null>(null)
  /** 歌词库行内「金句卡片」入口：加载该歌歌词后打开卡片生成器 */
  const [cardTarget, setCardTarget] = useState<{ song: Song; lines: LyricLine[] } | null>(null)

  // 由 lyricExistence 派生每首歌的状态（has/missing/unknown，与音乐库同口径）
  const statusOf = (songId: string): LyricStatus => lyricStatusOf(songId, lyricExistence)
  /** 该歌命中的歌词路径（编辑目标 / 徽标 tooltip）；null = 未命中 */
  const foundPathOf = (songId: string): string | null => {
    const e = lyricExistence.get(songId)
    return e?.status === 'has' ? e.path ?? null : null
  }

  // 排序 + 搜索 + 三态筛选（单一真源纯函数，与音乐库歌词口径一致）
  const sortedSongs = useMemo(() => selectSortedSongs(songs), [songs])
  const songList = useMemo(
    () => filterLyricLibrarySongs(sortedSongs, query, linkFilter, lyricExistence),
    [sortedSongs, query, linkFilter, lyricExistence],
  )
  /** 三态全库计数（不随搜索变化，供计数行展示；分段按钮计数由父级同函数派生） */
  const counts = useMemo(
    () => countLyricLinkFilters(sortedSongs, lyricExistence),
    [sortedSongs, lyricExistence],
  )

  // 「去关联歌词」目标定位：滚动到目标行、短暂高亮并消费掉目标 ID
  const setLyricLibraryTargetSongId = useUIStore((s) => s.setLyricLibraryTargetSongId)
  const [highlightedSongId, setHighlightedSongId] = useState<string | null>(null)
  /** 高亮清理定时器独立持有：清空 targetSongId 会让定位 effect 重跑，不能在那里 cleanup 掉定时器 */
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const rowRefs = useRef<Map<string, HTMLTableRowElement>>(new Map())
  const registerRowRef = useCallback((id: string, el: HTMLTableRowElement | null) => {
    if (el) rowRefs.current.set(id, el)
    else rowRefs.current.delete(id)
  }, [])
  useEffect(() => {
    if (!targetSongId) return
    const row = rowRefs.current.get(targetSongId)
    if (!row) return
    row.scrollIntoView({ block: 'center', behavior: 'instant' })
    setHighlightedSongId(targetSongId)
    setLyricLibraryTargetSongId(null)
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current)
    highlightTimerRef.current = setTimeout(() => {
      highlightTimerRef.current = null
      setHighlightedSongId(null)
    }, 1400)
  }, [targetSongId, songList, setLyricLibraryTargetSongId])
  useEffect(() => () => {
    if (highlightTimerRef.current) {
      clearTimeout(highlightTimerRef.current)
      highlightTimerRef.current = null
    }
  }, [])

  // 播放列表中第 index 首（与 LibraryView.playFromLibrary 同口径：队列与当前歌曲同时设置）
  const handlePlay = (index: number) => {
    if (songList.length === 0) return
    const idx = Math.min(Math.max(0, index), songList.length - 1)
    useQueueStore.getState().setQueue(songList, idx)
    useAudioStore.getState().setSong(songList[idx])
    void useAudioStore.getState().play()
    onPlayAfter?.()
  }

  /** 查看歌词：就地弹出歌词小窗预览（与音乐库「更多」同口径，锚点取「更多」按钮） */
  const handleViewLyric = (song: Song, anchorX: number, anchorY: number) => {
    useUIStore.getState().setLyricPreview({ song, x: anchorX, y: anchorY })
  }

  /** 更多下拉：按行打开，展示专辑信息 + 查看歌词 + 原操作按钮 */
  const [moreMenu, setMoreMenu] = useState<{ song: Song; x: number; y: number } | null>(null)
  const openMoreMenu = (song: Song, e: React.MouseEvent<HTMLButtonElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    setMoreMenu({ song, x: rect.right - 220, y: rect.bottom + 4 })
  }

  /** 查看专辑：切到音乐库并按专辑筛选（LibraryFilter.album 子串匹配） */
  const handleViewAlbum = (song: Song) => {
    const album = song.album?.trim()
    if (!album) return
    const ui = useUIStore.getState()
    ui.setLibraryFilter({ album })
    ui.setSearchQuery('')
    ui.setTab('library')
  }

  // 手动关联：挑一个 .lrc / .txt 文件绑定到歌曲（持久化 lyricPath）。
  // 关联后 libraryStore.updateSong 内部已触发 refreshLyricExistence，
  // 曲库级缓存自动刷新，本组件直接读 lyricExistence，无需本地 statusMap。
  const handleAssociate = async (song: Song) => {
    try {
      const picked = await window.electronAPI.openFiles(undefined, { '歌词文件': ['lrc', 'txt'] })
      const chosen = picked[0]
      if (!chosen) return
      await updateSong(song.id, { lyricPath: chosen })
      invalidateLyricText(chosen)
      useUIStore.getState().pushAudioError?.(`已为《${song.title}》关联歌词`)
    } catch (e) {
      err('[LyricsLibrary] associate failed:', e)
    }
  }

  /** 歌词库直达金句卡片：按有效歌词路径加载并解析，无有效金句时给出提示 */
  const handleOpenCard = async (song: Song) => {
    const entry = lyricExistence.get(song.id)
    const path = effectiveLyricPath(song, entry)
    if (!path || statusOf(song.id) !== 'has') {
      useUIStore.getState().pushAudioError?.(`《${song.title}》暂无可用歌词，无法生成金句卡片`)
      return
    }
    try {
      const text = await loadLyricText(path)
      const engine = new LyricSyncEngine()
      if (text) engine.loadFromLRC(text)
      const lines = engine.getLines()
      if (analyzeQuoteLines(lines, 4).indexes.length === 0) {
        useUIStore.getState().pushAudioError?.(`《${song.title}》未分析出可用金句`)
        return
      }
      setCardTarget({ song, lines })
    } catch (e) {
      err('[LyricsLibrary] open card failed:', e)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* 搜索与三态分段已上移到歌词页标题行；此处显示全库口径计数与当前结果数 */}
      <div style={{
        padding: '8px 20px',
        borderBottom: '1px solid var(--border-subtle)',
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        fontSize: 'var(--fs-xs)',
        color: 'var(--text-muted)',
      }}>
        <span>共 {counts.all} 首 · 已关联 {counts.linked} · 缺失 {counts.missing} · 当前 {songList.length} 首</span>
        {query.trim() && <span>· 搜索「{query.trim()}」</span>}
        {linkFilter !== 'all' && <span style={{ color: 'var(--accent)' }}>· {linkFilter === 'linked' ? '已关联' : '仅看缺失'}</span>}
      </div>

      {/* 歌曲列表 */}
      <div style={{ flex: 1, overflow: 'auto' }}>
        {detecting ? (
          <EmptyState
            icon="Loader"
            compact
            busy
            title="正在检测歌词文件…"
            description="即将按歌词文件磁盘真实态筛选歌曲"
          />
        ) : songList.length === 0 ? (
          <EmptyState
            icon={query.trim() ? 'SearchX' : 'FileQuestion'}
            compact
            title={sortedSongs.length === 0 ? '曲库为空' : '当前筛选下无歌曲'}
            description={sortedSongs.length === 0
              ? '先在音乐库中添加音乐文件夹'
              : '可切换「全部」或清除搜索词查看其它歌曲'}
            actions={sortedSongs.length > 0 ? [
              { label: '查看全部', onClick: onClearFilter ?? (() => {}), primary: true },
              ...(query.trim() && onClearQuery ? [{ label: '清除搜索', onClick: onClearQuery }] : []),
            ] : undefined}
          />
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ position: 'sticky', top: 0, background: 'var(--glass-panel)' }}>
                <Th style={{ width: 36, textAlign: 'center' }}>{' '}</Th>
                <Th>歌曲</Th>
                <Th style={{ minWidth: 80 }}>歌手</Th>
                <Th>歌词</Th>
                <Th style={{ width: 56, textAlign: 'right' }}>时长</Th>
                <Th style={{ width: 56, textAlign: 'center' }}>更多</Th>
              </tr>
            </thead>
            <tbody>
              {songList.map((song, idx) => {
                const status = statusOf(song.id)
                return (
                  <tr
                    key={song.id}
                    ref={(el) => registerRowRef(song.id, el)}
                    style={{
                      borderBottom: '1px solid var(--border-subtle)',
                      background: highlightedSongId === song.id ? 'var(--accent-light)' : undefined,
                    }}
                  >
                    <td style={{ ...cellStyle, width: 36, textAlign: 'center', padding: '5px 4px' }}>
                      <button
                        onClick={() => handlePlay(idx)}
                        title="播放此歌"
                        aria-label={`播放 ${song.title}`}
                        style={{ ...iconBtn, color: 'var(--accent)', padding: 2 }}
                      ><Icon name="Play" size="xs" /></button>
                    </td>
                    <td style={{ ...cellStyle, padding: '5px 12px' }}>
                      <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
                        <span style={{ fontSize: 'var(--fs-md)', fontWeight: 500 }}>{song.title}</span>
                      </div>
                    </td>
                    <td style={{ ...cellStyle, padding: '5px 12px', color: 'var(--text-secondary)', fontSize: 'var(--fs-sm)', maxWidth: 120 }}>
                      <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
                        {song.artist || '—'}
                      </div>
                    </td>
                    <td style={{ ...cellStyle, padding: '5px 12px' }}>
                      <StatusBadge status={status} path={effectiveLyricPath(song, lyricExistence.get(song.id))} />
                    </td>
                    <td style={{ ...cellStyle, padding: '5px 12px', textAlign: 'right', whiteSpace: 'nowrap', color: 'var(--text-secondary)' }}>
                      {song.duration > 0 ? formatDuration(song.duration) : '-:--'}
                    </td>
                    <td style={{ ...cellStyle, textAlign: 'center', whiteSpace: 'nowrap', padding: '5px 8px' }}>
                      <button
                        onClick={(e) => openMoreMenu(song, e)}
                        title="更多"
                        aria-label={`更多 ${song.title}`}
                        aria-haspopup="menu"
                        style={{ ...rowBtn, marginLeft: 0, padding: '3px 6px' }}
                      >
                        <Icon name="MoreVertical" size="xs" />
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* 歌词编辑器（模态） */}
      {editingSong && (
        <LyricEditor
          song={editingSong.song}
          foundPath={editingSong.foundPath}
          onClose={() => setEditingSong(null)}
          onSaved={(ok) => { if (ok) setEditingSong(null) }}
        />
      )}

      {/* 歌词库直达金句卡片（与播放页生成的卡片共用同一模态与记录库） */}
      {cardTarget && (
        <LyricCardModal
          song={cardTarget.song}
          lines={cardTarget.lines}
          onClose={() => setCardTarget(null)}
        />
      )}

      {/* 更多下拉：专辑信息 + 查看歌词 + 关联/编辑/金句卡片 */}
      {moreMenu && (
        <MoreLyricsMenu
          song={moreMenu.song}
          x={moreMenu.x}
          y={moreMenu.y}
          onClose={() => setMoreMenu(null)}
          onAssociate={() => { void handleAssociate(moreMenu.song); setMoreMenu(null) }}
          onEdit={() => { setEditingSong({ song: moreMenu.song, foundPath: foundPathOf(moreMenu.song.id) }); setMoreMenu(null) }}
          onCard={() => { void handleOpenCard(moreMenu.song); setMoreMenu(null) }}
          onViewLyric={() => { handleViewLyric(moreMenu.song, moreMenu.x + 200, moreMenu.y); setMoreMenu(null) }}
          onViewAlbum={() => { handleViewAlbum(moreMenu.song); setMoreMenu(null) }}
          status={statusOf(moreMenu.song.id)}
        />
      )}
    </div>
  )
}

/* ===== 状态徽标 ===== */

function StatusBadge({ status, path }: { status: LyricStatus; path: string | null }) {
  const map: Record<LyricStatus, { label: string; color: string; icon: 'CheckCircle2' | 'XCircle' | 'CircleDashed' }> = {
    has: { label: '已关联', color: 'var(--success, var(--accent))', icon: 'CheckCircle2' },
    missing: { label: '缺失', color: 'var(--danger)', icon: 'XCircle' },
    unknown: { label: '未检测', color: 'var(--text-muted)', icon: 'CircleDashed' },
  }
  const m = map[status]
  return (
    <span
      title={path ?? undefined}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        fontSize: 'var(--fs-xs)',
        color: m.color,
        maxWidth: 150,
      }}
    >
      <Icon name={m.icon} size="xs" />
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.label}</span>
    </span>
  )
}

/* ===== 更多下拉 ===== */

interface MoreLyricsMenuProps {
  song: Song
  x: number
  y: number
  status: LyricStatus
  onClose: () => void
  onAssociate: () => void
  onEdit: () => void
  onCard: () => void
  onViewLyric: () => void
  onViewAlbum: () => void
}

function MoreLyricsMenu({ song, x, y, status, onClose, onAssociate, onEdit, onCard, onViewLyric, onViewAlbum }: MoreLyricsMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ x, y })

  useLayoutEffect(() => {
    const el = menuRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const maxX = Math.max(8, window.innerWidth - rect.width - 8)
    const maxY = Math.max(8, window.innerHeight - rect.height - 8)
    setPos({ x: Math.min(Math.max(8, x), maxX), y: Math.min(Math.max(8, y), maxY) })
  }, [x, y])

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      const el = menuRef.current
      if (el && !el.contains(e.target as Node)) onClose()
    }
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('mousedown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', onClose)
    window.addEventListener('blur', onClose)
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', onClose)
      window.removeEventListener('blur', onClose)
    }
  }, [onClose])

  const isAlbumSame = song.album?.trim() && song.album.trim().toLowerCase() === song.title.trim().toLowerCase()
  const albumLabel = !song.album?.trim() || isAlbumSame ? '—' : song.album
  const showAlbumViewable = !!(song.album?.trim() && !isAlbumSame)

  const moreItemStyle: React.CSSProperties = {
    width: '100%', display: 'flex', alignItems: 'center', gap: 8,
    padding: '7px 10px', borderRadius: 6, border: 'none',
    background: 'transparent', color: 'var(--text-primary)',
    fontSize: 'var(--fs-sm)', cursor: 'pointer', textAlign: 'left',
  }

  // portal 到 body：app-main 带 backdrop-filter，会为 fixed 后代创建包含块，
  // 若留在视图树内则 left/top 相对 app-main 而非视口，导致右列「更多」菜单整体超出右边界
  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={`更多 ${song.title?.trim() || '未命名歌曲'}`}
      style={{
        position: 'fixed', left: pos.x, top: pos.y, width: 200, zIndex: 1200,
        maxHeight: 'calc(100vh - 16px)', overflowY: 'auto',
        padding: 6, borderRadius: 10,
        background: 'var(--glass-panel, var(--bg-secondary))',
        backdropFilter: 'blur(var(--blur-md, 12px))',
        WebkitBackdropFilter: 'blur(var(--blur-md, 12px))',
        border: '1px solid var(--border-glass, var(--border-subtle))',
        boxShadow: '0 12px 32px var(--shadow-deep)',
      }}
    >
      <div style={{ padding: '4px 8px 6px', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', overflow: 'hidden' }}>
        <button
          onClick={showAlbumViewable ? onViewAlbum : undefined}
          style={{
            display: 'flex', alignItems: 'center', gap: 6, width: '100%',
            background: 'none', border: 'none', cursor: showAlbumViewable ? 'pointer' : 'default',
            padding: '4px 6px', borderRadius: 6, textAlign: 'left',
            color: showAlbumViewable ? 'var(--accent)' : 'var(--text-muted)',
            fontSize: 'var(--fs-xs)',
            opacity: showAlbumViewable ? 1 : 0.55,
            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
          }}
          title={showAlbumViewable ? `查看专辑：${albumLabel}` : '无专辑信息'}
        >
          <Icon name="Disc3" size="xs" style={{ flexShrink: 0, opacity: showAlbumViewable ? 0.8 : 0.4 }} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {showAlbumViewable ? `查看专辑：${albumLabel}` : `专辑：${albumLabel}`}
          </span>
        </button>
      </div>
      <button role="menuitem" onClick={onViewLyric} style={moreItemStyle}>
        <Icon name="FileText" size="xs" style={{ flexShrink: 0 }} /> 查看歌词
      </button>
      <button role="menuitem" onClick={onAssociate} style={moreItemStyle}>
        <Icon name="Link" size="xs" style={{ flexShrink: 0 }} /> 关联歌词文件
      </button>
      <button role="menuitem" onClick={onEdit} style={moreItemStyle}>
        <Icon name="Pencil" size="xs" style={{ flexShrink: 0, color: 'var(--accent)' }} /> 编辑歌词
      </button>
      <button role="menuitem" onClick={onCard} disabled={status !== 'has'} style={{ ...moreItemStyle, opacity: status === 'has' ? 1 : 0.45, cursor: status === 'has' ? 'pointer' : 'not-allowed' }}>
        <Icon name="Share2" size="xs" style={{ flexShrink: 0 }} /> 金句卡片
      </button>
    </div>,
    document.body,
  )
}
const cellStyle: CSSProperties = {
  padding: '8px 12px',
  fontSize: 'var(--fs-md)',
  color: 'var(--text-primary)',
}
const iconBtn: CSSProperties = {
  background: 'transparent',
  border: 'none',
  cursor: 'pointer',
  padding: 4,
  borderRadius: 6,
  marginRight: 6,
  display: 'inline-flex',
  verticalAlign: 'middle',
}
const rowBtn: CSSProperties = {
  background: 'transparent',
  border: '1px solid var(--border-subtle)',
  borderRadius: 6,
  color: 'var(--text-secondary)',
  cursor: 'pointer',
  fontSize: 'var(--fs-xs)',
  padding: '4px 8px',
  marginLeft: 6,
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
}

function Th({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  return (
    <th style={{
      padding: '8px 12px',
      fontSize: 'var(--fs-xs)',
      fontWeight: 600,
      color: 'var(--text-muted)',
      textAlign: 'left',
      borderBottom: '1px solid var(--border)',
      ...style,
    }}>{children}</th>
  )
}

/* ===== 歌词编辑器模态 ===== */

interface LyricEditorProps {
  song: Song
  /** T24：探测命中的歌词路径（可能 .lrc/.txt），编辑目标优先用它 */
  foundPath?: string | null
  onClose: () => void
  onSaved: (ok: boolean) => void
}

function LyricEditor({ song, foundPath, onClose, onSaved }: LyricEditorProps) {
  const updateSong = useLibraryStore((s) => s.updateSong)
  const [text, setText] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [dirty, setDirty] = useState(false)
  const target = effectiveLyricPathWithFound(song, foundPath ?? undefined)

  useEffect(() => {
    let cancelled = false
    const run = async () => {
      if (!target) { setText(''); setLoading(false); return }
      const content = await loadLyricText(target)
      if (cancelled) return
      setText(content ?? '')
      setLoading(false)
    }
    void run()
    return () => { cancelled = true }
  }, [target])

  const handleSave = async () => {
    if (saving || !target) return
    setSaving(true)
    try {
      const ok = await window.electronAPI.writeLyricFile(target, text)
      if (ok) {
        // 记录 lyricPath（若此前是同名推断、非手动关联，落盘后固化为显式关联）
        if (song.lyricPath !== target) {
          await updateSong(song.id, { lyricPath: target }).catch(() => {})
        }
        invalidateLyricText(target)
        onSaved(true)
      } else {
        useUIStore.getState().pushAudioError?.('歌词保存失败（路径越权或写入被拒）')
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      role="dialog"
      aria-label={`编辑 ${song.title} 歌词`}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'var(--modal-scrim)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1000,
        padding: 20,
      }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(720px, 94vw)',
          height: 'min(560px, 82vh)',
          background: 'var(--modal-surface)',
          border: '1px solid var(--border-glass)',
          borderRadius: 14,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          boxShadow: '0 24px 64px var(--shadow-deep)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '14px 18px', borderBottom: '1px solid var(--border)' }}>
          <Icon name="Music" size="sm" style={{ color: 'var(--accent)' }} />
          <div style={{ flex: 1, overflow: 'hidden' }}>
            <div style={{ fontSize: 'var(--fs-lg)', fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{song.title}</div>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {song.artist} · {target ?? '无歌词路径'}
            </div>
          </div>
          <button onClick={onClose} title="关闭" aria-label="关闭编辑器" style={{ ...iconBtn, color: 'var(--text-muted)' }}><Icon name="X" size="sm" /></button>
        </div>

        <div style={{ flex: 1, padding: '14px 18px', overflow: 'auto' }}>
          {loading ? (
            <div style={{ textAlign: 'center', padding: 40, color: 'var(--text-muted)' }}>加载中…</div>
          ) : (
            <textarea
              value={text}
              onChange={(e) => { setText(e.target.value); setDirty(true) }}
              placeholder="在此编辑 LRC 歌词（每行 [mm:ss.xx] 歌词）"
              aria-label="歌词内容"
              spellCheck={false}
              style={{
                width: '100%',
                height: '100%',
                boxSizing: 'border-box',
                resize: 'none',
                background: 'var(--bg-input, var(--glass))',
                border: '1px solid var(--border-subtle)',
                borderRadius: 8,
                color: 'var(--text-primary)',
                fontFamily: 'Consolas, "Courier New", monospace',
                fontSize: 'var(--fs-md)',
                lineHeight: 1.6,
                padding: 12,
                outline: 'none',
              }}
            />
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 18px', borderTop: '1px solid var(--border)' }}>
          <span style={{ flex: 1, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
            {dirty ? '有未保存的修改' : '与文件一致'}
          </span>
          <button onClick={onClose} style={rowBtn}>取消</button>
          <button
            onClick={() => void handleSave()}
            disabled={saving || loading || !target}
            style={{ ...rowBtn, color: target ? 'var(--accent)' : 'var(--text-muted)', opacity: saving || loading || !target ? 0.6 : 1 }}
            title={target ? '保存歌词' : '该歌曲没有可写入的歌词路径'}
          >
            <Icon name={saving ? 'Loader' : 'Save'} size="xs" /> {saving ? '保存中…' : '保存'}
          </button>
        </div>
      </div>
    </div>
  )
}
