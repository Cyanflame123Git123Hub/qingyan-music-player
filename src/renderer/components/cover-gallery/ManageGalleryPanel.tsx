/**
 * ManageGalleryPanel - 封面图库管理模块
 *
 * 职责边界：仅承担图库「管理能力」——上传、改名、删除、批量操作、手动关联、
 * 自动关联推断、按歌曲筛选（单歌曲管理模式：设主封面 / 重排 / 移除）。
 * 图片阅览（放大 / 幻灯片 / 时间轴）不在本模块内：通过 onOpenViewer 回调把
 * 纯数据图片列表交给上层，由独立可复用的 CoverViewer 模块承接（见 CoverViewer.tsx）。
 * 全部 IPC / store 交互经由 galleryService 统一接口，数据派生经由 useGalleryData。
 */

import { useEffect, useMemo, useState } from 'react'
import { useLibraryStore } from '@/stores/libraryStore'
import { resolveCoverUrl } from '@/utils/coverUrl'
import { Icon, type IconName } from '@/components/Icon'
import type { CoverFileInfo, Song } from '@/types'
import { useGalleryData, type GalleryItem, type SongGroup } from './useGalleryData'
import { galleryApi, convergeOwnersAfterDelete, updateSongCover } from './galleryService'
import type { ViewerImage } from './CoverViewer'

const btnS: React.CSSProperties = {
  background: 'var(--glass-subtle)', border: '1px solid var(--border-subtle)',
  color: 'var(--text-secondary)', borderRadius: 6, padding: '3px 8px',
  cursor: 'pointer', fontSize: 'var(--fs-xs)', transition: 'all var(--transition-fast)',
}

const accentBtnS: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 6,
  background: 'var(--accent)', border: 'none', color: 'var(--text-on-accent)',
  borderRadius: 8, padding: '6px 14px', cursor: 'pointer',
  fontSize: 'var(--fs-sm)', fontWeight: 600, transition: 'opacity var(--transition-fast)',
}

function GalleryCard({ item, songs, onRefresh, onOpenViewer }: {
  item: GalleryItem
  songs: Song[]
  onRefresh: () => void
  /** 打开阅览模块：列表与索引由面板统一决定（以当前网格顺序整体传入） */
  onOpenViewer: () => void
}) {
  const [renaming, setRenaming] = useState(false)
  const [renameValue, setRenameValue] = useState(item.baseName)
  /** 手动关联目标（多选）：可一次把同一张封面关联到多首歌曲 */
  const [assocTargets, setAssocTargets] = useState<string[]>([])
  /** 手动关联搜索词（输入即过滤，替代 <select>） */
  const [assocQuery, setAssocQuery] = useState('')
  const [busy, setBusy] = useState(false)
  /** 手动关联后主进程回报的共享引用歌曲数（>0 时在卡片下方提示） */
  const [sharedCount, setSharedCount] = useState<number | null>(null)
  const updateSong = useLibraryStore((s) => s.updateSong)

  /** 歌曲 id → 歌曲（展示已关联歌曲名、判断是否已关联） */
  const songById = useMemo(() => new Map(songs.map((s) => [s.id, s])), [songs])
  /** 已引用该封面的歌曲名（含自动关联推断） */
  const ownerNames = item.refSongIds
    .map((id) => songById.get(id)?.title)
    .filter((t): t is string => Boolean(t))

  /** 手动关联：搜索词过滤歌曲（≤ 30 条，避免渲染大量 DOM）；未输入时显示最近 12 条 */
  const assocResults = useMemo(() => {
    const q = assocQuery.trim().toLowerCase()
    if (!q) return songs.slice(0, 12)
    return songs
      .filter((s) => s.title.toLowerCase().includes(q) || s.artist.toLowerCase().includes(q))
      .slice(0, 30)
  }, [songs, assocQuery])

  const applyError = (e: unknown, fallback: string) => console.warn('[CoverGallery]', fallback, e)

  /** 批量关联：逐首复制专有副本 + 登记关联 + 设主封面；已关联过的歌曲跳过 */
  const handleApplyAssociate = async () => {
    const targets = assocTargets.filter((id) => !item.refSongIds.includes(id))
    if (targets.length === 0 || busy) return
    setBusy(true)
    let shared = 0
    let done = 0
    try {
      for (const targetId of targets) {
        const res = await galleryApi.associateCover(item.path, targetId)
        if (!res) continue
        const target = songById.get(targetId)
        // primaryPath 需回写 song.cover（含播放中同步）
        if (target) await updateSongCover(target.id, res.primaryPath, updateSong)
        shared += res.sharedWith.reduce((n, e) => n + e.songIds.length, 0)
        done++
      }
      setSharedCount(shared > 0 ? shared : null)
      if (done > 0) onRefresh()
    } catch (e) {
      applyError(e, '关联失败')
    } finally {
      setBusy(false)
      setAssocTargets([])
    }
  }

  const handleRename = async () => {
    const next = renameValue.trim()
    if (!next || next === item.baseName || busy) { setRenaming(false); return }
    setBusy(true)
    try {
      // renameCover 的 songId 参数仅做非空校验（图库场景与具体歌曲无关）
      const dest = await galleryApi.renameCover(item.path, next)
      if (dest) onRefresh()
    } catch (e) {
      applyError(e, '重命名失败')
    } finally {
      setBusy(false)
      setRenaming(false)
    }
  }

  const handleDelete = async () => {
    if (busy) return
    setBusy(true)
    try {
      const ok = await galleryApi.deleteCover(item.path)
      if (ok) {
        // 主进程级联清理关联后，引用该文件的歌曲收敛到各自剩余主封面（含当前播放同步）
        await convergeOwnersAfterDelete(item.path, updateSong)
        onRefresh()
      }
    } catch (e) {
      applyError(e, '删除失败')
    } finally {
      setBusy(false)
    }
  }

  const url = resolveCoverUrl(item.path)

  return (
    <div style={{
      background: 'var(--glass-base)', border: '1px solid var(--border-glass)',
      borderRadius: 12, overflow: 'hidden', display: 'flex', flexDirection: 'column',
    }}>
      {/* 封面图（点击打开阅览模块） */}
      <div
        onClick={onOpenViewer}
        title="点击放大阅览"
        style={{ position: 'relative', aspectRatio: '1 / 1', background: 'var(--glass-subtle)', cursor: 'zoom-in' }}
      >
        {url ? (
          <img src={url} alt={item.name} loading="lazy"
            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
            onError={(e) => { (e.currentTarget as HTMLImageElement).style.opacity = '0' }}
          />
        ) : (
          <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
            <Icon name="Image" size="lg" />
          </div>
        )}
        {/* 删除按钮 */}
        <button onClick={(e) => { e.stopPropagation(); void handleDelete() }} disabled={busy} title="删除封面"
          style={{
            position: 'absolute', top: 6, right: 6, width: 24, height: 24,
            background: 'var(--scrim)', border: 'none', borderRadius: 6,
            color: 'var(--text-on-accent)', cursor: 'pointer', display: 'flex',
            alignItems: 'center', justifyContent: 'center',
          }}>
          <Icon name="Trash2" size="xs" />
        </button>
      </div>

      {/* 信息区 */}
      <div style={{ padding: '8px 10px 10px', display: 'flex', flexDirection: 'column', gap: 6 }}>
        {renaming ? (
          <div style={{ display: 'flex', gap: 4 }}>
            <input
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void handleRename(); if (e.key === 'Escape') setRenaming(false) }}
              autoFocus
              style={{
                flex: 1, minWidth: 0, background: 'var(--glass-strong)',
                border: '1px solid var(--border-accent)', borderRadius: 6,
                color: 'var(--text-primary)', fontSize: 'var(--fs-xs)', padding: '3px 6px', outline: 'none',
              }}
            />
            <button onClick={handleRename} disabled={busy} style={btnS} title="确认改名">✓</button>
            <button onClick={() => { setRenaming(false); setRenameValue(item.baseName) }} style={btnS} title="取消">✕</button>
          </div>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
            <span title={item.name} style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-primary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontWeight: 500 }}>
              {item.baseName}
            </span>
            <button onClick={() => setRenaming(true)} style={{ ...btnS, padding: '2px 6px' }} title="修改文件名">
              <Icon name="Pencil" size="xs" />
            </button>
          </div>
        )}

        {/* 关联状态：展示全部已关联歌曲（多歌共享时不再只显示第一首） */}
        <div style={{ fontSize: 'var(--fs-xs)', color: item.matchedSong ? 'var(--accent)' : 'var(--text-muted)', lineHeight: 1.5 }}>
          {ownerNames.length > 0
            ? `已关联：${ownerNames.slice(0, 2).join('、')}${ownerNames.length > 2 ? ` 等 ${ownerNames.length} 首` : ''}`
            : item.matchedSong ? `已关联：${item.matchedSong.title}` : '未关联歌曲'}
        </div>

        {/* 共享引用冲突提示：同一文件被多首歌曲引用 */}
        {item.refSongIds.length > 1 && (
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)' }}>
            ⚠ 共享：{item.refSongIds.length} 首歌曲引用
          </div>
        )}

        {/* 手动关联后的共享提示 */}
        {sharedCount !== null && (
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)' }}>
            该图同时被 {sharedCount} 首歌曲引用
          </div>
        )}

        {/* 手动关联：输入框 + 过滤结果（替代 <select>：歌曲多时原生下拉渲染上千 option
            是首帧卡顿主因之一；改为输入即过滤，只渲染匹配项，无默认展开开销） */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ display: 'flex', gap: 4 }}>
            <input
              value={assocQuery}
              onChange={(e) => setAssocQuery(e.target.value)}
              placeholder="输入歌名/歌手手动关联…"
              aria-label="手动关联歌曲搜索"
              style={{
                flex: 1, minWidth: 0, background: 'var(--glass-strong)',
                border: '1px solid var(--border-subtle)', borderRadius: 6,
                color: 'var(--text-primary)', fontSize: 'var(--fs-xs)', padding: '3px 6px', outline: 'none',
              }}
            />
            <button
              onClick={() => void handleApplyAssociate()}
              disabled={assocTargets.length === 0 || busy}
              style={{ ...btnS, opacity: assocTargets.length === 0 || busy ? 0.5 : 1 }}
              title="把该封面关联到所选歌曲（已关联的自动跳过）"
            >
              应用{assocTargets.length > 0 ? `（${assocTargets.length}）` : ''}
            </button>
          </div>
          {assocResults.length > 0 && (
            <div style={{
              display: 'flex', flexDirection: 'column', maxHeight: 140, overflowY: 'auto',
              border: '1px solid var(--border-subtle)', borderRadius: 6, background: 'var(--glass-base)',
            }}>
              {assocResults.map((s) => {
                const linked = item.refSongIds.includes(s.id)
                const selected = assocTargets.includes(s.id)
                return (
                  <button
                    key={s.id}
                    disabled={linked}
                    aria-pressed={selected}
                    title={linked ? '该歌曲已关联此封面' : '点击选择（可多选）'}
                    onClick={() => {
                      if (linked) return
                      setAssocTargets((prev) => selected ? prev.filter((id) => id !== s.id) : [...prev, s.id])
                    }}
                    style={{
                      display: 'flex', gap: 6, alignItems: 'center',
                      background: selected ? 'var(--accent-light)' : 'transparent',
                      border: 'none', borderLeft: selected ? '2px solid var(--accent)' : '2px solid transparent',
                      color: selected ? 'var(--accent)' : linked ? 'var(--text-muted)' : 'var(--text-secondary)',
                      opacity: linked ? 0.65 : 1,
                      cursor: linked ? 'default' : 'pointer', padding: '4px 8px', fontSize: 'var(--fs-xs)', textAlign: 'left',
                      width: '100%',
                    }}
                  >
                    <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {s.title} - {s.artist}
                    </span>
                    {linked
                      ? <span style={{ flexShrink: 0, fontSize: 'var(--fs-xs)' }}>已关联</span>
                      : selected && <Icon name="Check" size={11} />}
                  </button>
                )
              })}
            </div>
          )}
        </div>

        <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
          {(item.size / 1024).toFixed(0)} KB · {item.ext.slice(1).toUpperCase()}
        </div>
      </div>
    </div>
  )
}

/** 单歌曲模式缩略图操作小按钮 */
function ThumbAction({ icon, title, onClick, disabled }: {
  icon: IconName
  title: string
  onClick: () => void
  disabled?: boolean
}) {
  return (
    <button
      title={title}
      disabled={disabled}
      onClick={onClick}
      style={{
        width: 15, height: 15, padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
        background: 'var(--glass-strong)', border: '1px solid var(--border-subtle)', borderRadius: 4,
        color: 'var(--text-primary)', cursor: disabled ? 'not-allowed' : 'pointer',
      }}
    >
      <Icon name={icon} size={11} />
    </button>
  )
}

/** 单歌曲模式缩略图：主封面 ⭐ 徽标，hover 显示 设主封面 / 左移 / 右移 / 从歌曲移除 操作条 */
function SongCoverThumb({ item, isPrimary, active, isFirst, isLast, busy, onSelect, onSetPrimary, onMove, onRemove }: {
  item: CoverFileInfo
  isPrimary: boolean
  active: boolean
  isFirst: boolean
  isLast: boolean
  busy: boolean
  onSelect: () => void
  onSetPrimary: () => void
  onMove: (dir: -1 | 1) => void
  onRemove: () => void
}) {
  const [hovered, setHovered] = useState(false)
  const url = resolveCoverUrl(item.path)
  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={onSelect}
      title={item.name}
      style={{
        position: 'relative', width: 64, height: 64, flexShrink: 0,
        borderRadius: 8, overflow: 'hidden', background: 'var(--glass-subtle)',
        border: `2px solid ${active ? 'var(--border-accent)' : 'var(--border-subtle)'}`,
        cursor: 'pointer', transition: 'border-color var(--transition-fast)',
      }}
    >
      {url ? (
        <img src={url} alt={item.name} loading="lazy"
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
          onError={(e) => { (e.currentTarget as HTMLImageElement).style.opacity = '0' }}
        />
      ) : (
        <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
          <Icon name="Image" size="sm" />
        </div>
      )}
      {/* 主封面 ⭐ 徽标 */}
      {isPrimary && (
        <span
          title="主封面"
          style={{
            position: 'absolute', top: 2, left: 2, width: 16, height: 16,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            background: 'var(--scrim)', borderRadius: 4, color: 'var(--accent)',
          }}
        >
          <Icon name="Star" size={11} />
        </span>
      )}
      {/* hover 操作条 */}
      {hovered && (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            position: 'absolute', left: 0, right: 0, bottom: 0, display: 'flex',
            gap: 1, justifyContent: 'center', padding: 2, background: 'var(--scrim)',
          }}
        >
          {!isPrimary && <ThumbAction icon="Star" title="设为主封面" disabled={busy} onClick={onSetPrimary} />}
          {!isFirst && <ThumbAction icon="ArrowLeft" title="左移" disabled={busy} onClick={() => onMove(-1)} />}
          {!isLast && <ThumbAction icon="ArrowRight" title="右移" disabled={busy} onClick={() => onMove(1)} />}
          <ThumbAction icon="X" title="从歌曲移除" disabled={busy} onClick={onRemove} />
        </div>
      )}
    </div>
  )
}

/** 打开阅览模块的统一出口：传纯数据图片列表 + 初始索引，管理模块自身不渲染阅览 UI */
export type OpenCoverViewer = (images: ViewerImage[], index: number) => void

/**
 * 时间轴聚合组：一首歌曲的全部关联封面，按修改时间升序横排（时间轴），主封面星标标记。
 * 左侧歌曲信息 + 日期（轴点），右侧该组封面时间轴；点击封面进阅览模块，点「管理」进单歌曲管理模式。
 */
function SongTimelineGroup({ group, onOpenViewer, onManage }: {
  group: SongGroup
  onOpenViewer: (images: ViewerImage[], index: number) => void
  onManage: (songId: string) => void
}) {
  const dateLabel = group.covers[0]?.mtime
    ? new Date(group.covers[0].mtime).toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
    : '未知时间'
  const openViewer = (idx: number) => {
    onOpenViewer(
      group.covers.map((c) => ({ path: c.path, name: c.name, mtime: c.mtime, size: c.size, ext: c.ext })),
      idx,
    )
  }
  return (
    <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: '10px 0', borderBottom: '1px solid var(--border-subtle)' }}>
      {/* 左：歌曲信息 + 日期（时间轴轴点） */}
      <div style={{ width: 180, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 4, paddingTop: 4 }}>
        <span style={{ fontSize: 'var(--fs-sm)', fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={group.song?.title ?? group.songId}>
          {group.song?.title ?? '（歌曲已删除）'}
        </span>
        {group.song?.artist && (
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{group.song.artist}</span>
        )}
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 'var(--fs-xs)', color: 'var(--accent)' }}>
          <Icon name="Clock" size="xs" />{dateLabel}
        </div>
        <button onClick={() => onManage(group.songId)} style={{ ...btnS, alignSelf: 'flex-start', marginTop: 2 }} title="进入该歌曲封面管理">
          <Icon name="Settings" size="xs" /> 管理
        </button>
      </div>
      {/* 右：该组封面按时间轴横排（mtime 升序），主封面 ⭐ */}
      <div style={{ flex: 1, display: 'flex', gap: 8, overflowX: 'auto', paddingTop: 4 }}>
        {group.covers.map((c, i) => {
          const isPrimary = c.name === group.primary
          return (
            <div key={c.path} onClick={() => openViewer(i)} title={isPrimary ? `${c.name}（主封面）` : c.name}
              style={{ position: 'relative', width: 64, height: 64, flexShrink: 0, borderRadius: 8, overflow: 'hidden', background: 'var(--glass-subtle)', border: `2px solid ${isPrimary ? 'var(--border-accent)' : 'var(--border-subtle)'}`, cursor: 'zoom-in' }}>
              {resolveCoverUrl(c.path) ? (
                <img src={resolveCoverUrl(c.path) ?? undefined} alt={c.name} loading="lazy"
                  style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                  onError={(e) => { (e.currentTarget as HTMLImageElement).style.opacity = '0' }} />
              ) : (
                <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}><Icon name="Image" size="sm" /></div>
              )}
              {isPrimary && (
                <span style={{ position: 'absolute', top: 2, left: 2, width: 16, height: 16, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--scrim)', borderRadius: 4, color: 'var(--accent)' }} title="主封面"><Icon name="Star" size={11} /></span>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function ManageGalleryPanel({ onOpenViewer }: { onOpenViewer: OpenCoverViewer }) {
  const updateSong = useLibraryStore((s) => s.updateSong)
  const songsMap = useLibraryStore((s) => s.songs)
  const [uploading, setUploading] = useState(false)
  const [filterUnlinked, setFilterUnlinked] = useState(false)
  /** 视图模式：timeline（默认，按歌曲聚合多封面的时间轴列表）/ grid（全量封面网格） */
  const [viewMode, setViewMode] = useState<'timeline' | 'grid'>('timeline')
  /** 按歌曲筛选：空串 = 全部歌曲（网格模式）；songId = 单歌曲管理模式 */
  const [songFilter, setSongFilter] = useState('')
  /** 歌曲筛选输入框显示文本（与 songFilter 解耦：输入中未命中时保留原文，命中则写回 songId） */
  const [songFilterLabel, setSongFilterLabel] = useState('')
  /** 单歌曲模式当前预览的封面文件名（基名） */
  const [previewName, setPreviewName] = useState<string | null>(null)
  /** 页面内提示条（共享引用 / 重复跳过） */
  const [notice, setNotice] = useState<string | null>(null)
  /** 单歌曲模式操作互斥 */
  const [busy, setBusy] = useState(false)

  const {
    items, associations, loading, refresh,
    songCovers, songLoading, loadSongMode,
    songGroups,
  } = useGalleryData(updateSong, filterUnlinked)

  const songs = useMemo(() => Array.from(songsMap.values()), [songsMap])

  // 单歌曲模式下同步输入框显示文本为「歌名 - 歌手」，退出则清空
  // setTimeout 宏任务延迟：避免在 effect 体内同步 setState（react-hooks/set-state-in-effect）
  useEffect(() => {
    const id = setTimeout(() => {
      if (songFilter) {
        const s = songsMap.get(songFilter)
        setSongFilterLabel(s ? `${s.title} - ${s.artist}` : '')
      } else {
        setSongFilterLabel('')
      }
    }, 0)
    return () => clearTimeout(id)
  }, [songFilter, songsMap])

  /** 歌曲筛选输入处理：精确匹配 songId / 歌名-歌手标签则进入单歌曲管理；
      清空输入则退回图库模式并刷新；其余情况仅作临时文本（不触发加载） */
  const handleSongFilterInput = (raw: string) => {
    setSongFilterLabel(raw)
    if (raw.trim() === '') {
      if (songFilter) { setSongFilter(''); setPreviewName(null); setNotice(null); void refresh() }
      return
    }
    // 精确命中当前筛选歌曲的显示标签 → 已选中，不重复处理
    const current = songsMap.get(songFilter)
    if (current && raw === `${current.title} - ${current.artist}`) return
    // 尝试在全部歌曲中精确匹配「标题 - 歌手」
    const q = raw.trim().toLowerCase()
    const exact = songs.find((s) => `${s.title} - ${s.artist}`.toLowerCase() === q)
    if (exact) {
      setSongFilter(exact.id)
      setPreviewName(null)
      setNotice(null)
    } else if (songFilter) {
      // 文本被改写但未命中任何歌曲：退回图库模式，保留输入文本以便继续搜索
      setSongFilter('')
      setPreviewName(null)
      setNotice(null)
    }
  }

  /** 单歌曲模式操作后刷新（主封面收敛在 loadSongMode 内完成） */
  const reloadSongMode = async () => {
    if (!songFilter) return
    await loadSongMode(songFilter)
  }

  useEffect(() => {
    // 按歌曲筛选变化：进入单歌曲管理模式时加载该歌曲全部关联封面（仅筛选变化时加载）
    if (!songFilter) return
    let alive = true
    // setTimeout 宏任务延迟：避免在 effect 体内同步 setState（react-hooks/set-state-in-effect）
    const id = setTimeout(() => {
      if (!alive) return
      void loadSongMode(songFilter, () => alive)
        .catch((e) => console.warn('[CoverGallery]', '加载歌曲封面失败', e))
    }, 0)
    return () => { alive = false; clearTimeout(id) }
  }, [songFilter, loadSongMode])

  // ===== 单歌曲模式操作 =====

  /** 设为主封面：setPrimaryCover 后由 loadSongMode 收敛 song.cover（含播放中同步） */
  const handleSetPrimary = async (file: string) => {
    if (!songFilter || busy) return
    setBusy(true)
    try {
      const p = await galleryApi.setPrimary(songFilter, file)
      if (p) setPreviewName(file)
      await reloadSongMode()
    } catch (e) {
      console.warn('[CoverGallery]', '设置主封面失败', e)
    } finally {
      setBusy(false)
    }
  }

  /** 左移/右移：按重排后的基名数组重排展示顺序（主封面不变） */
  const handleMove = async (file: string, dir: -1 | 1) => {
    if (!songFilter || busy) return
    const idx = songCovers.findIndex((c) => c.name === file)
    const target = idx + dir
    if (idx < 0 || target < 0 || target >= songCovers.length) return
    setBusy(true)
    try {
      const names = songCovers.map((c) => c.name)
      ;[names[idx], names[target]] = [names[target], names[idx]]
      const ok = await galleryApi.reorder(songFilter, names)
      if (ok) await reloadSongMode()
    } catch (e) {
      console.warn('[CoverGallery]', '重排封面失败', e)
    } finally {
      setBusy(false)
    }
  }

  /** 从歌曲移除一张封面关联（文件保留在图库；主封面被移除时 song.cover 收敛为新主封面/undefined） */
  const handleRemoveFromSong = async (file: string) => {
    if (!songFilter || busy) return
    setBusy(true)
    try {
      const ok = await galleryApi.removeFromSong(songFilter, file)
      if (ok) {
        if (previewName === file) setPreviewName(null)
        await reloadSongMode()
      }
    } catch (e) {
      console.warn('[CoverGallery]', '移除封面关联失败', e)
    } finally {
      setBusy(false)
    }
  }

  /** 批量添加：多选图片 → addCoversToSong；sharedWith / duplicates 非空时页面内提示 */
  const handleAddCovers = async () => {
    if (!songFilter || busy) return
    const paths = await galleryApi.openImageFiles()
    if (paths.length === 0) return
    setBusy(true)
    try {
      const res = await galleryApi.addCoversToSong(songFilter, paths)
      const parts: string[] = []
      if (res.sharedWith.length > 0) {
        parts.push(`以下图片同时被其他歌曲引用：${res.sharedWith.map((e) => `${e.file}（${e.songIds.length} 首歌曲）`).join('、')}`)
      }
      if (res.duplicates.length > 0) {
        parts.push(`已跳过重复添加：${res.duplicates.join('、')}`)
      }
      setNotice(parts.length > 0 ? parts.join('；') : null)
      // primaryPath 变化时（含首次添加）由 loadSongMode 收敛 song.cover
      await reloadSongMode()
    } catch (e) {
      console.warn('[CoverGallery]', '批量添加封面失败', e)
    } finally {
      setBusy(false)
    }
  }

  /** 删除当前预览的封面文件（主进程级联清理全部关联引用与零引用专有副本） */
  const handleDeletePreview = async () => {
    if (!songFilter || busy) return
    const item = songCovers.find((c) => c.name === previewName)
    if (!item) return
    setBusy(true)
    try {
      const ok = await galleryApi.deleteCover(item.path)
      if (ok) {
        await convergeOwnersAfterDelete(item.path, updateSong)
        setPreviewName(null)
        await reloadSongMode()
      }
    } catch (e) {
      console.warn('[CoverGallery]', '删除封面失败', e)
    } finally {
      setBusy(false)
    }
  }

  /** 图库直传：复制图片进 covers 目录（供同名自动关联） */
  const handleUpload = async () => {
    const paths = await galleryApi.openImageFiles()
    if (paths.length === 0) return
    setUploading(true)
    try {
      for (const p of paths) await galleryApi.uploadToGallery(p)
      await refresh()
    } finally {
      setUploading(false)
    }
  }

  // ===== 单歌曲模式派生数据 =====

  const filterSong = songFilter ? songsMap.get(songFilter) ?? null : null
  const previewItem = songCovers.find((c) => c.name === previewName) ?? null
  const previewUrl = previewItem ? resolveCoverUrl(previewItem.path) : null
  const previewIsPrimary = previewItem ? previewItem.name === associations[songFilter]?.primary : false

  /** 缩略图/卡片 → 阅览模块：图片列表 = 展示顺序全量列表，定位到被点击项 */
  const openViewerAt = (list: CoverFileInfo[], clicked: CoverFileInfo) => {
    onOpenViewer(
      list.map((c) => ({ path: c.path, name: c.name, mtime: c.mtime, size: c.size, ext: c.ext })),
      Math.max(0, list.findIndex((c) => c.path === clicked.path)),
    )
  }

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', gap: 12, paddingBottom: 'var(--player-bar-height)' }}>
      {/* 工具栏 */}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexShrink: 0 }}>
        <h2 style={{ margin: 0, fontSize: 'var(--fs-lg)' }}>封面图库</h2>
        <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>
          {songFilter ? `${songCovers.length} 张` : `${items.length} 张`}
        </span>
        {/* 按歌曲筛选：选中歌曲进入单歌曲管理模式。
            歌曲多时（上千）原生 <select> 渲染全部 option 是首帧卡顿来源，
            改为输入过滤：默认占位，输入歌名/歌手后才渲染匹配项（≤30 条）。 */}
        <input
          value={songFilterLabel}
          onChange={(e) => handleSongFilterInput(e.target.value)}
          placeholder="按歌曲筛选…"
          title="输入歌名/歌手筛选，进入该歌曲封面管理"
          aria-label="按歌曲筛选"
          style={{
            background: 'var(--glass-strong)', border: '1px solid var(--border-subtle)', borderRadius: 8,
            color: 'var(--text-primary)', fontSize: 'var(--fs-sm)', padding: '6px 8px', outline: 'none',
            maxWidth: 200, width: 160,
          }}
        />
        {/* 单歌曲管理模式：显式退出入口（清空输入框 / 点「退出管理」均可返回图库总览） */}
        {songFilter && filterSong && (
          <button
            onClick={() => { setSongFilter(''); setSongFilterLabel(''); setPreviewName(null); setNotice(null); void refresh() }}
            title="退出该歌曲管理，返回图库总览"
            style={{ ...btnS, display: 'flex', alignItems: 'center', gap: 4 }}
          >
            <Icon name="ArrowLeft" size="xs" />
            退出管理：{filterSong.title}
          </button>
        )}
        <button
          onClick={handleUpload}
          disabled={uploading}
          style={{
            marginLeft: 'auto', ...accentBtnS,
            cursor: uploading ? 'not-allowed' : 'pointer', opacity: uploading ? 0.7 : 1,
          }}
        >
          <Icon name="Upload" size="xs" />
          {uploading ? '上传中…' : '上传封面'}
        </button>
        <button
          onClick={() => setFilterUnlinked((v) => !v)}
          aria-pressed={filterUnlinked}
          style={{
            display: 'flex', alignItems: 'center', gap: 4,
            background: filterUnlinked ? 'var(--accent-light)' : 'var(--glass-subtle)',
            border: `1px solid ${filterUnlinked ? 'var(--border-accent)' : 'var(--border-subtle)'}`,
            color: filterUnlinked ? 'var(--accent)' : 'var(--text-secondary)',
            borderRadius: 8, padding: '6px 12px', cursor: 'pointer', fontSize: 'var(--fs-sm)',
            transition: 'all var(--transition-fast)',
          }}
          title="只显示未关联歌曲的封面"
        >
          <Icon name="Unlink" size="xs" />
          未关联
        </button>
        {/* 视图切换：时间轴（默认，按歌曲聚合多封面）/ 网格（全量封面）；单歌曲管理时隐藏 */}
        {!songFilter && (
          <div style={{ display: 'flex', gap: 4, marginLeft: 'auto' }} role="group" aria-label="视图切换">
            <button
              onClick={() => setViewMode('timeline')}
              aria-pressed={viewMode === 'timeline'}
              style={{
                display: 'flex', alignItems: 'center', gap: 4,
                background: viewMode === 'timeline' ? 'var(--accent-light)' : 'var(--glass-subtle)',
                border: `1px solid ${viewMode === 'timeline' ? 'var(--border-accent)' : 'var(--border-subtle)'}`,
                color: viewMode === 'timeline' ? 'var(--accent)' : 'var(--text-secondary)',
                borderRadius: 8, padding: '6px 10px', cursor: 'pointer', fontSize: 'var(--fs-sm)',
                transition: 'all var(--transition-fast)',
              }}
              title="按歌曲聚合关联的多封面，时间轴列表显示（默认）"
            >
              <Icon name="Clock" size="xs" />
              时间轴
            </button>
            <button
              onClick={() => setViewMode('grid')}
              aria-pressed={viewMode === 'grid'}
              style={{
                display: 'flex', alignItems: 'center', gap: 4,
                background: viewMode === 'grid' ? 'var(--accent-light)' : 'var(--glass-subtle)',
                border: `1px solid ${viewMode === 'grid' ? 'var(--border-accent)' : 'var(--border-subtle)'}`,
                color: viewMode === 'grid' ? 'var(--accent)' : 'var(--text-secondary)',
                borderRadius: 8, padding: '6px 10px', cursor: 'pointer', fontSize: 'var(--fs-sm)',
                transition: 'all var(--transition-fast)',
              }}
              title="全量封面网格视图"
            >
              <Icon name="LayoutGrid" size="xs" />
              网格
            </button>
          </div>
        )}
      </div>

      {/* 页面内提示条（共享引用 / 重复跳过） */}
      {notice && (
        <div
          style={{
            flexShrink: 0, display: 'flex', alignItems: 'center', gap: 8,
            padding: '6px 10px', borderRadius: 8,
            background: 'var(--accent-light)', border: '1px solid var(--border-accent)',
            color: 'var(--accent)', fontSize: 'var(--fs-xs)',
          }}
        >
          <Icon name="AlertTriangle" size="xs" style={{ flexShrink: 0 }} />
          <span style={{ flex: 1, minWidth: 0 }}>{notice}</span>
          <button onClick={() => setNotice(null)} style={{ ...btnS, flexShrink: 0 }} title="关闭提示">✕</button>
        </div>
      )}

      {/* 内容区 */}
      <div style={{
        flex: 1, overflow: 'auto', borderRadius: 12,
        border: '1px solid var(--border-glass)', background: 'var(--glass-base)',
        padding: 12,
      }}>
        {songFilter ? (
          /* ===== 单歌曲管理模式 ===== */
          songLoading && songCovers.length === 0 ? (
            <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)' }}>正在加载歌曲封面…</div>
          ) : songCovers.length === 0 ? (
            <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)' }}>
              <div>该歌曲暂无关联封面</div>
              <div style={{ fontSize: 'var(--fs-sm)', marginTop: 4 }}>
                点击「批量添加」为本歌曲关联多张封面（第一张默认为主封面）
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              {/* 歌曲信息 + 批量添加 */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Icon name="Music" size="sm" style={{ flexShrink: 0 }} />
                <span style={{ fontSize: 'var(--fs-sm)', fontWeight: 600, color: 'var(--text-primary)' }}>
                  {filterSong ? filterSong.title : '未知歌曲'}
                </span>
                {filterSong && (
                  <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{filterSong.artist}</span>
                )}
                <button onClick={() => void handleAddCovers()} disabled={busy}
                  style={{ marginLeft: 'auto', ...accentBtnS, opacity: busy ? 0.7 : 1, cursor: busy ? 'not-allowed' : 'pointer' }}>
                  <Icon name="Images" size="xs" />
                  批量添加
                </button>
              </div>

              {/* 大预览图（点击进入阅览模块） + 信息 */}
              <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                <div
                  onClick={() => previewItem && openViewerAt(songCovers, previewItem)}
                  title="点击放大阅览"
                  style={{
                    width: 260, aspectRatio: '1 / 1', flexShrink: 0, borderRadius: 12, overflow: 'hidden',
                    background: 'var(--glass-subtle)', border: '1px solid var(--border-glass)', cursor: 'zoom-in',
                  }}
                >
                  {previewUrl ? (
                    <img src={previewUrl} alt={previewItem?.name ?? ''} loading="lazy"
                      style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                      onError={(e) => { (e.currentTarget as HTMLImageElement).style.opacity = '0' }}
                    />
                  ) : (
                    <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
                      <Icon name="Image" size="lg" />
                    </div>
                  )}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 200 }}>
                  <div title={previewItem?.name} style={{
                    fontSize: 'var(--fs-sm)', color: 'var(--text-primary)', fontWeight: 500,
                    wordBreak: 'break-all',
                  }}>
                    {previewItem?.name ?? '未选择封面'}
                  </div>
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
                    {previewItem ? `${(previewItem.size / 1024).toFixed(0)} KB · ${previewItem.ext.slice(1).toUpperCase()}` : '点击下方缩略图切换预览'}
                  </div>
                  {previewIsPrimary && (
                    <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)', display: 'flex', alignItems: 'center', gap: 4 }}>
                      <Icon name="Star" size="xs" /> 当前主封面
                    </div>
                  )}
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button onClick={() => void handleDeletePreview()} disabled={busy || !previewItem}
                      style={{ ...btnS, display: 'flex', alignItems: 'center', gap: 4, opacity: busy || !previewItem ? 0.5 : 1 }}
                      title="物理删除该封面文件（主进程级联清理全部关联引用）">
                      <Icon name="Trash2" size="xs" /> 删除文件
                    </button>
                  </div>
                </div>
              </div>

              {/* 缩略图横排 */}
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {songCovers.map((c, i) => (
                  <SongCoverThumb
                    key={c.path}
                    item={c}
                    isPrimary={c.name === associations[songFilter]?.primary}
                    active={c.name === previewName}
                    isFirst={i === 0}
                    isLast={i === songCovers.length - 1}
                    busy={busy}
                    onSelect={() => setPreviewName(c.name)}
                    onSetPrimary={() => void handleSetPrimary(c.name)}
                    onMove={(dir) => void handleMove(c.name, dir)}
                    onRemove={() => void handleRemoveFromSong(c.name)}
                  />
                ))}
              </div>
            </div>
          )
        ) : viewMode === 'grid' ? (
          /* ===== 图库网格模式 ===== */
          loading ? (
            <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)' }}>正在加载封面图库…</div>
          ) : items.length === 0 ? (
            <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)' }}>
              <div>图库为空</div>
              <div style={{ fontSize: 'var(--fs-sm)', marginTop: 4 }}>
                点击「上传封面」添加图片；文件名与歌曲同名会自动关联，也可手动关联
              </div>
            </div>
          ) : (
            <div style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))',
              gap: 12,
            }}>
              {items.map((item) => (
                <GalleryCard
                  key={item.path}
                  item={item}
                  songs={songs}
                  onRefresh={() => void refresh()}
                  onOpenViewer={() => {
                    // 以当前筛选后的网格顺序整体传入，阅览内可连续翻页
                    onOpenViewer(
                      items.map((it) => ({ path: it.path, name: it.name, mtime: it.mtime, size: it.size, ext: it.ext })),
                      Math.max(0, items.findIndex((it) => it.path === item.path)),
                    )
                  }}
                />
              ))}
            </div>
          )
        ) : (
          /* ===== 时间轴聚合模式（默认）：一首歌 → 其全部关联封面，按时间轴列表显示 ===== */
          loading ? (
            <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)' }}>正在加载封面图库…</div>
          ) : songGroups.length === 0 ? (
            <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)' }}>
              <div>暂无已关联歌曲的封面</div>
              <div style={{ fontSize: 'var(--fs-sm)', marginTop: 4 }}>
                上传封面并关联到歌曲后，此处将按歌曲聚合、时间轴列出其全部封面
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              {songGroups.map((g) => (
                <SongTimelineGroup
                  key={g.songId}
                  group={g}
                  onOpenViewer={onOpenViewer}
                  onManage={(songId) => { setSongFilter(songId); setPreviewName(null); setNotice(null) }}
                />
              ))}
            </div>
          )
        )}
      </div>
    </div>
  )
}
