/**
 * ManageGalleryPanel - 封面图库管理模块
 *
 * 职责边界：仅承担图库「管理能力」——上传、改名、删除、批量操作、手动关联、
 * 自动关联推断、按歌曲筛选（单歌曲管理模式：设主封面 / 重排 / 移除）。
 * 图片阅览（放大 / 幻灯片 / 时间轴）不在本模块内：通过 onOpenViewer 回调把
 * 纯数据图片列表交给上层，由独立可复用的 CoverViewer 模块承接（见 CoverViewer.tsx）。
 * 全部 IPC / store 交互经由 galleryService 统一接口，数据派生经由 useGalleryData。
 */

import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLibraryStore } from '@/stores/libraryStore'
import { useAudioStore } from '@/stores/audioStore'
import { resolveCoverUrl } from '@/utils/coverUrl'
import { filterSongCandidates } from '@/utils/songFilterCandidates'
import { resolveDetailTargets } from '@/utils/galleryDetailTargets'
import { computeAnchoredPosition } from '@/utils/popoverPosition'
import { Icon, type IconName } from '@/components/Icon'
import { SongDetailView } from '@/components/views/SongDetailView'
import { SongDetailPanel } from '@/components/views/SongDetailPanel'
import type { CoverFileInfo, Song } from '@/types'
import { useGalleryData, type GalleryItem, type GalleryLinkFilter, type SongGroup } from './useGalleryData'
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

function GalleryCard({ item, songs, onRefresh, onDeleted, onOpenViewer, onRequestDetail }: {
  item: GalleryItem
  songs: Song[]
  onRefresh: () => void
  /** 删除后的本地差量更新（由父级统一收敛关联歌曲封面） */
  onDeleted: (path: string) => void
  /** 打开阅览模块：列表与索引由面板统一决定（以当前网格顺序整体传入） */
  onOpenViewer: () => void
  /** 直达歌曲详情：单引用直跳、多引用选择、推断态确认由父级统一处理 */
  onRequestDetail: (item: GalleryItem, anchor: HTMLElement) => void
}) {
  const [renaming, setRenaming] = useState(false)
  const [renameValue, setRenameValue] = useState(item.baseName)
  /** 关联歌曲面板是否展开（默认收起，避免每张卡片常驻搜索/歌曲列表造成臃肿） */
  const [assocOpen, setAssocOpen] = useState(false)
  /** 手动关联目标（多选）：可一次把同一张封面关联到多首歌曲 */
  const [assocTargets, setAssocTargets] = useState<string[]>([])
  /** 手动关联搜索词（输入即过滤，替代 <select>） */
  const [assocQuery, setAssocQuery] = useState('')
  /** 关联结果提示（成功 / 已关联 / 失败） */
  const [assocNotice, setAssocNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const detailBtnRef = useRef<HTMLButtonElement>(null)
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

  const openAssocPanel = () => {
    setAssocOpen(true)
    setAssocQuery('')
    setAssocTargets([])
    setAssocNotice(null)
  }
  const closeAssocPanel = () => {
    setAssocOpen(false)
    setAssocQuery('')
    setAssocTargets([])
  }

  /** 批量关联：与歌曲详情「从图库选择」同一链路（共享引用不复制文件，原卡片即刻显示已关联） */
  const handleApplyAssociate = async () => {
    const targets = assocTargets.filter((id) => !item.refSongIds.includes(id))
    if (targets.length === 0 || busy) return
    setBusy(true)
    setAssocNotice(null)
    let linked = 0
    let duplicates = 0
    let missing = 0
    let shared = 0
    try {
      for (const targetId of targets) {
        const res = await galleryApi.linkCoversToSong(targetId, [item.name])
        if (!res) continue
        duplicates += res.duplicates.length
        missing += res.missing.length
        if (res.added.length > 0) {
          linked += res.added.length
          // primaryPath 需回写 song.cover（含播放中同步）
          if (res.primaryPath) await updateSongCover(targetId, res.primaryPath, updateSong)
          shared += res.sharedWith.reduce((n, e) => n + e.songIds.length, 0)
        }
      }
      if (linked > 0) {
        onRefresh()
        setAssocNotice(`已关联 ${linked} 首歌曲${shared > 0 ? `（${shared} 处共享引用）` : ''}`)
        closeAssocPanel()
      } else if (duplicates > 0) {
        setAssocNotice('所选歌曲均已关联此封面')
      } else if (missing > 0) {
        setAssocNotice('封面文件已不存在，请刷新图库后重试')
      } else {
        setAssocNotice('关联失败，请稍后重试')
      }
    } catch (e) {
      applyError(e, '关联失败')
      setAssocNotice('关联失败，请稍后重试')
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
        // 主进程级联清理关联后，本地差量移除卡片并收敛引用歌曲的主封面（无整表重拉抖动）
        onDeleted(item.path)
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

        {/* 关联状态三态：已关联（索引真值）/ 同名推断（待确认）/ 未关联，推断态不再冒充真关联 */}
        {item.linkState === 'linked' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{
              alignSelf: 'flex-start', padding: '1px 6px', borderRadius: 8,
              fontSize: 'var(--fs-xs)', fontWeight: 600,
              background: 'var(--accent-light)', color: 'var(--accent)',
              border: '1px solid var(--border-accent)',
            }}>
              已关联{item.refSongIds.length > 1 ? ` · ${item.refSongIds.length} 首共享` : ''}
            </span>
            <span title={ownerNames.join('、')} style={{
              fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', lineHeight: 1.5,
              whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
            }}>
              {ownerNames.length > 0 ? ownerNames.join('、') : '关联歌曲已不在曲库'}
            </span>
          </div>
        ) : item.linkState === 'inferred' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{
              alignSelf: 'flex-start', padding: '1px 6px', borderRadius: 8,
              fontSize: 'var(--fs-xs)',
              background: 'var(--glass-subtle)', color: 'var(--text-secondary)',
              border: '1px solid var(--border-subtle)',
            }}>
              同名推断 · 待确认
            </span>
            <span title={`疑似对应「${item.matchedSong?.title ?? ''}」，点击「关联歌曲」确认`} style={{
              fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', lineHeight: 1.5,
              whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
            }}>
              疑似：{item.matchedSong?.title}（需手动确认）
            </span>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{
              alignSelf: 'flex-start', padding: '1px 6px', borderRadius: 8,
              fontSize: 'var(--fs-xs)', color: 'var(--text-muted)',
              border: '1px dashed var(--border-subtle)',
            }}>
              未关联
            </span>
            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', lineHeight: 1.5 }}>
              点击「关联歌曲」绑定
            </span>
          </div>
        )}

        {/* 关联结果提示 */}
        {assocNotice && (
          <div style={{ fontSize: 'var(--fs-xs)', color: /失败|不存在/.test(assocNotice) ? 'var(--danger)' : 'var(--accent)' }}>
            {assocNotice}
          </div>
        )}

        {/* 关联歌曲 / 直达歌曲详情（单引用直跳、多引用选择、推断态确认） */}
        <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          <button
            type="button"
            onClick={() => (assocOpen ? closeAssocPanel() : openAssocPanel())}
            aria-expanded={assocOpen}
            title={assocOpen ? '收起关联歌曲面板' : '把该封面关联到歌曲（共享引用，不复制文件；可多选）'}
            style={{ ...btnS, display: 'flex', alignItems: 'center', gap: 4 }}
          >
            <Icon name="Link" size="xs" /> {assocOpen ? '收起关联' : '关联歌曲'}
          </button>
          {item.linkState !== 'unlinked' && (
            <button
              ref={detailBtnRef}
              type="button"
              onClick={() => { if (detailBtnRef.current) onRequestDetail(item, detailBtnRef.current) }}
              title="查看关联歌曲详情"
              style={{ ...btnS, display: 'flex', alignItems: 'center', gap: 4 }}
            >
              <Icon name="Info" size="xs" /> 查看详情
            </button>
          )}
        </div>
        {assocOpen && (
          <div style={{
            display: 'flex', flexDirection: 'column', gap: 4, padding: 6, borderRadius: 8,
            background: 'var(--glass-subtle)', border: '1px solid var(--border-subtle)',
          }}>
            <div style={{ display: 'flex', gap: 4 }}>
              <input
                value={assocQuery}
                onChange={(e) => setAssocQuery(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Escape') closeAssocPanel() }}
                placeholder="搜索歌名 / 歌手…"
                aria-label={`关联歌曲搜索：${item.baseName}`}
                autoFocus
                style={{
                  flex: 1, minWidth: 0, background: 'var(--glass-strong)',
                  border: '1px solid var(--border-subtle)', borderRadius: 6,
                  color: 'var(--text-primary)', fontSize: 'var(--fs-xs)', padding: '3px 6px', outline: 'none',
                }}
              />
              <button
                type="button"
                onClick={() => void handleApplyAssociate()}
                disabled={assocTargets.length === 0 || busy}
                style={{ ...btnS, opacity: assocTargets.length === 0 || busy ? 0.5 : 1, whiteSpace: 'nowrap' }}
                title="把该封面关联到所选歌曲（已关联的自动跳过）"
              >
                关联{assocTargets.length > 0 ? `（${assocTargets.length}）` : ''}
              </button>
            </div>
            {assocResults.length > 0 ? (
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
                      type="button"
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
            ) : (
              <div style={{ padding: '6px 4px', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
                {songs.length === 0 ? '曲库暂无歌曲，请先添加音乐' : '没有匹配的歌曲'}
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
              <span>已选 {assocTargets.length} 首</span>
              <button type="button" onClick={closeAssocPanel} style={btnS}>取消</button>
            </div>
          </div>
        )}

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
function SongTimelineGroup({ group, onOpenViewer, onManage, onOpenDetail }: {
  group: SongGroup
  onOpenViewer: (images: ViewerImage[], index: number) => void
  onManage: (songId: string) => void
  onOpenDetail?: (song: Song) => void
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
        {group.song && onOpenDetail ? (
          <button
            type="button"
            onClick={() => { if (group.song) onOpenDetail(group.song) }}
            title={`查看「${group.song.title}」详情`}
            style={{
              background: 'none', border: 'none', padding: 0, textAlign: 'left', cursor: 'pointer',
              fontSize: 'var(--fs-sm)', fontWeight: 600, color: 'var(--text-primary)',
              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
            }}
          >
            {group.song.title}
          </button>
        ) : (
          <span style={{ fontSize: 'var(--fs-sm)', fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={group.song?.title ?? group.songId}>
            {group.song?.title ?? '（歌曲已删除）'}
          </span>
        )}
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
  /** 关联状态筛选：首页默认已关联；三态切换覆盖全量 / 仅未关联 / 仅已关联 */
  const [linkFilter, setLinkFilter] = useState<GalleryLinkFilter>('linked')
  /** 图库独立搜索词（与音乐库/歌词库全局搜索解耦，支持文件名 / 关联歌曲名与歌手） */
  const [galleryQuery, setGalleryQuery] = useState('')
  const deferredGalleryQuery = useDeferredValue(galleryQuery)
  /** 视图模式：timeline（默认，按歌曲聚合多封面的时间轴列表）/ grid（全量封面网格） */
  const [viewMode, setViewMode] = useState<'timeline' | 'grid'>('timeline')
  /** 按歌曲筛选：空串 = 全部歌曲（网格模式）；songId = 单歌曲管理模式 */
  const [songFilter, setSongFilter] = useState('')
  /** 歌曲筛选输入框显示文本（与 songFilter 解耦：输入中绝不改 songFilter，选中候选才切换） */
  const [songFilterLabel, setSongFilterLabel] = useState('')
  /** 按歌曲筛选候选下拉（模糊匹配 ≤30 条，点击直传 song.id） */
  const [songDropdownOpen, setSongDropdownOpen] = useState(false)
  const [songDropdownIndex, setSongDropdownIndex] = useState(-1)
  const songFilterBoxRef = useRef<HTMLDivElement>(null)
  /** 单歌曲模式当前预览的封面文件名（基名） */
  const [previewName, setPreviewName] = useState<string | null>(null)
  /** 页面内提示条（共享引用 / 重复跳过） */
  const [notice, setNotice] = useState<string | null>(null)
  /** 单歌曲模式操作互斥 */
  const [busy, setBusy] = useState(false)
  /** 单歌曲模式：当前预览封面的「关联歌曲」面板状态 */
  const [assocOpen, setAssocOpen] = useState(false)
  const [assocTargets, setAssocTargets] = useState<string[]>([])
  const [assocQuery, setAssocQuery] = useState('')
  const [assocNotice, setAssocNotice] = useState<string | null>(null)

  const {
    items, associations, loading, refresh, applyLocalDelete,
    songCovers, songLoading, loadSongMode,
    songGroups, linkCounts,
  } = useGalleryData(updateSong, linkFilter, deferredGalleryQuery)

  /** 详情直达：单引用直接打开；多引用 / 推断态弹锚定候选浮层 */
  const [detailSong, setDetailSong] = useState<Song | null>(null)
  const [editingSong, setEditingSong] = useState<Song | null>(null)
  const [detailPicker, setDetailPicker] = useState<{
    kind: 'multiple' | 'inferred'
    songs: Song[]
    anchor: { left: number; right: number; top: number; bottom: number }
  } | null>(null)
  const closeDetailPicker = () => setDetailPicker(null)

  useEffect(() => {
    if (!detailPicker) return
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') closeDetailPicker() }
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement
      if (target.closest('[data-gallery-detail-picker]')) return
      closeDetailPicker()
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('mousedown', onMouseDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('mousedown', onMouseDown)
    }
  }, [detailPicker])

  /** 卡片「查看详情」入口：按 resolveDetailTargets 分流 */
  const handleRequestDetail = (item: GalleryItem, anchor: HTMLElement) => {
    const targets = resolveDetailTargets(item, songs)
    if (targets.kind === 'single') {
      setDetailSong(targets.songs[0])
      return
    }
    if (targets.kind === 'multiple' || targets.kind === 'inferred') {
      const rect = anchor.getBoundingClientRect()
      setDetailPicker({
        kind: targets.kind,
        songs: targets.songs,
        anchor: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
      })
    }
  }

  /** 网格卡片删除 → 本地差量 + 主封面收敛（无整表重拉） */
  const handleCardDeleted = async (deletedPath: string) => {
    const delta = applyLocalDelete(deletedPath)
    await convergeOwnersAfterDelete(deletedPath, updateSong, delta)
  }

  const songs = useMemo(() => Array.from(songsMap.values()), [songsMap])

  /** 单歌曲模式默认预览：优先上次选择；无效或未选择时回落到第一张（进入管理即可直接查看与关联） */
  const effectivePreviewName = previewName && songCovers.some((c) => c.name === previewName)
    ? previewName
    : songCovers[0]?.name ?? null
  const previewItem = songCovers.find((c) => c.name === effectivePreviewName) ?? null
  const previewUrl = previewItem ? resolveCoverUrl(previewItem.path) : null
  const previewIsPrimary = previewItem ? previewItem.name === associations[songFilter]?.primary : false

  /** 当前预览封面已被哪些歌曲引用（关联面板据此标记已关联并避免重复提交） */
  const previewLinkedIds = useMemo(() => {
    const name = previewItem?.name
    if (!name) return [] as string[]
    return Object.entries(associations)
      .filter(([, entry]) => entry.order.includes(name))
      .map(([id]) => id)
  }, [associations, previewItem?.name])

  /** 关联面板歌曲候选：未关联歌曲优先；支持搜索过滤并限制渲染数量 */
  const previewAssocResults = useMemo(() => {
    const linked = new Set(previewLinkedIds)
    const ordered = [...songs].sort((a, b) => Number(linked.has(a.id)) - Number(linked.has(b.id)))
    const q = assocQuery.trim().toLowerCase()
    const filtered = q
      ? ordered.filter((s) => s.title.toLowerCase().includes(q) || s.artist.toLowerCase().includes(q))
      : ordered
    return filtered.slice(0, q ? 30 : 12)
  }, [songs, assocQuery, previewLinkedIds])

  const closeAssocPanel = () => {
    setAssocOpen(false)
    setAssocQuery('')
    setAssocTargets([])
  }
  const resetAssocState = () => {
    closeAssocPanel()
    setAssocNotice(null)
  }
  const openAssocPanel = () => {
    if (!previewItem) return
    setAssocOpen(true)
    setAssocQuery('')
    setAssocTargets([])
    setAssocNotice(null)
  }

  /** 模糊候选（≤30 条）；仅下拉打开时计算，避免上千首歌每次渲染排序 */
  const songCandidates = useMemo(
    () => (songDropdownOpen ? filterSongCandidates(songs, songFilterLabel) : []),
    [songDropdownOpen, songs, songFilterLabel],
  )

  /** 点击外部关闭候选下拉 */
  useEffect(() => {
    if (!songDropdownOpen) return
    const onMouseDown = (e: MouseEvent) => {
      if (!songFilterBoxRef.current?.contains(e.target as Node)) setSongDropdownOpen(false)
    }
    document.addEventListener('mousedown', onMouseDown)
    return () => document.removeEventListener('mousedown', onMouseDown)
  }, [songDropdownOpen])

  /** 选中候选：直传 song.id 进入单歌曲管理模式（重名歌曲按 ID 区分） */
  const selectSongCandidate = (song: Song) => {
    setSongFilter(song.id)
    setSongFilterLabel(`${song.title} - ${song.artist ?? ''}`)
    setSongDropdownOpen(false)
    setSongDropdownIndex(-1)
    setPreviewName(null)
    setNotice(null)
    resetAssocState()
  }

  /** 退出单歌曲管理模式（唯一出口，避免清空分支与按钮重复） */
  const exitSongMode = () => {
    setSongFilter('')
    setSongFilterLabel('')
    setSongDropdownOpen(false)
    setSongDropdownIndex(-1)
    setPreviewName(null)
    setNotice(null)
    resetAssocState()
    void refresh()
  }

  /** 输入中只更新文本与候选下拉，绝不改动 songFilter（保护已选管理态） */
  const handleSongFilterInput = (raw: string) => {
    setSongFilterLabel(raw)
    setSongDropdownOpen(true)
    setSongDropdownIndex(-1)
  }

  /** 键盘上下 / 回车 / Esc 操作候选下拉 */
  const handleSongFilterKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') { setSongDropdownOpen(false); return }
    if (e.key === 'ArrowDown' && !songDropdownOpen) { setSongDropdownOpen(true); return }
    if (!songDropdownOpen || songCandidates.length === 0) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setSongDropdownIndex((i) => (i + 1) % songCandidates.length)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setSongDropdownIndex((i) => (i <= 0 ? songCandidates.length - 1 : i - 1))
    } else if (e.key === 'Enter' && songDropdownIndex >= 0) {
      e.preventDefault()
      selectSongCandidate(songCandidates[songDropdownIndex])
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
        if (previewItem?.name === file) {
          setPreviewName(null)
          resetAssocState()
        }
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
    const item = previewItem
    if (!item) return
    setBusy(true)
    try {
      const ok = await galleryApi.deleteCover(item.path)
      if (ok) {
        const delta = applyLocalDelete(item.path)
        await convergeOwnersAfterDelete(item.path, updateSong, delta)
        setPreviewName(null)
        resetAssocState()
        await reloadSongMode()
      }
    } catch (e) {
      console.warn('[CoverGallery]', '删除封面失败', e)
    } finally {
      setBusy(false)
    }
  }

  /** 单歌曲模式：把当前预览封面关联到所选的其他歌曲（共享引用，不复制文件，原预览保持不切走） */
  const handleApplyAssocToSongs = async () => {
    if (!previewItem || busy) return
    const coverName = previewItem.name
    const coverBaseName = coverName.replace(/\.[^.]+$/, '')
    const targets = assocTargets.filter((id) => !previewLinkedIds.includes(id))
    if (targets.length === 0) return
    setBusy(true)
    setAssocNotice(null)
    let linked = 0
    let duplicates = 0
    let missing = 0
    let shared = 0
    try {
      for (const targetId of targets) {
        const res = await galleryApi.linkCoversToSong(targetId, [coverName])
        if (!res) continue
        duplicates += res.duplicates.length
        missing += res.missing.length
        if (res.added.length > 0) {
          linked += res.added.length
          // primaryPath 需回写 song.cover（含播放中同步）
          if (res.primaryPath) await updateSongCover(targetId, res.primaryPath, updateSong)
          shared += res.sharedWith.reduce((n, e) => n + e.songIds.length, 0)
        }
      }
      if (linked > 0) {
        await refresh()
        await reloadSongMode()
        setNotice(`已将「${coverBaseName}」关联到 ${linked} 首歌曲${shared > 0 ? `（${shared} 处共享引用）` : ''}`)
        closeAssocPanel()
      } else if (duplicates > 0) {
        setAssocNotice('所选歌曲均已关联此封面')
      } else if (missing > 0) {
        setAssocNotice('封面文件已不存在，请刷新图库后重试')
      } else {
        setAssocNotice('关联失败，请稍后重试')
      }
    } catch (e) {
      console.warn('[CoverGallery]', '关联歌曲失败', e)
      setAssocNotice('关联失败，请稍后重试')
    } finally {
      setBusy(false)
      setAssocTargets([])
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

  /** 缩略图/卡片 → 阅览模块：图片列表 = 展示顺序全量列表，定位到被点击项 */
  const openViewerAt = (list: CoverFileInfo[], clicked: CoverFileInfo) => {
    onOpenViewer(
      list.map((c) => ({ path: c.path, name: c.name, mtime: c.mtime, size: c.size, ext: c.ext })),
      Math.max(0, list.findIndex((c) => c.path === clicked.path)),
    )
  }

  return (
    <>
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', gap: 12, paddingBottom: 'var(--player-bar-height)' }}>
      {/* 工具栏 */}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexShrink: 0, flexWrap: 'wrap' }}>
        <h2 style={{ margin: 0, fontSize: 'var(--fs-lg)' }}>封面图库</h2>
        <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>
          {songFilter ? `${songCovers.length} 张` : `${viewMode === 'timeline' ? songGroups.length : items.length} 张`}
        </span>
        {/* 图库独立搜索：匹配封面文件名、关联歌曲名/歌手；单歌曲管理模式下隐藏避免口径分叉 */}
        {!songFilter && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <input
              value={galleryQuery}
              onChange={(e) => setGalleryQuery(e.target.value)}
              placeholder="搜索封面 / 关联歌曲…"
              title="搜索封面文件名、关联歌曲名或歌手"
              aria-label="搜索封面图库"
              style={{
                background: 'var(--glass-strong)', border: '1px solid var(--border-subtle)', borderRadius: 8,
                color: 'var(--text-primary)', fontSize: 'var(--fs-sm)', padding: '6px 8px', outline: 'none',
                width: 180,
              }}
            />
            {galleryQuery && (
              <button
                type="button"
                onClick={() => setGalleryQuery('')}
                title="清除搜索"
                aria-label="清除封面图库搜索"
                style={{ ...btnS, padding: '4px 7px' }}
              >
                ✕
              </button>
            )}
          </div>
        )}
        {/* 按歌曲筛选：模糊候选下拉（≤30 条），点击/回车直传 song.id；
            输入中仅更新文本与候选，保留当前 songFilter 管理态。 */}
        <div ref={songFilterBoxRef} style={{ position: 'relative' }}>
          <input
            value={songFilterLabel}
            onChange={(e) => handleSongFilterInput(e.target.value)}
            onFocus={() => setSongDropdownOpen(true)}
            onKeyDown={handleSongFilterKeyDown}
            placeholder="按歌曲筛选…"
            title="输入歌名/歌手模糊查找，从候选中选择歌曲"
            aria-label="按歌曲筛选"
            aria-expanded={songDropdownOpen}
            aria-autocomplete="list"
            style={{
              background: 'var(--glass-strong)', border: '1px solid var(--border-subtle)', borderRadius: 8,
              color: 'var(--text-primary)', fontSize: 'var(--fs-sm)', padding: '6px 8px', outline: 'none',
              maxWidth: 200, width: 160,
            }}
          />
          {songDropdownOpen && songCandidates.length > 0 && (
            <div
              role="listbox"
              aria-label="歌曲筛选候选"
              style={{
                position: 'absolute', top: 'calc(100% + 6px)', left: 0, zIndex: 1200,
                width: 260, maxHeight: 280, overflowY: 'auto',
                background: 'var(--glass-base)', backdropFilter: 'blur(var(--blur-md))',
                WebkitBackdropFilter: 'blur(var(--blur-md))',
                border: '1px solid var(--border-subtle)', borderRadius: 8,
                boxShadow: 'var(--shadow-glass-md)', padding: '4px 0',
              }}
            >
              {songCandidates.map((cand, idx) => (
                <button
                  key={cand.id}
                  type="button"
                  role="option"
                  aria-selected={songDropdownIndex === idx}
                  onClick={() => selectSongCandidate(cand)}
                  style={{
                    display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2,
                    width: '100%', padding: '6px 10px', border: 'none', textAlign: 'left',
                    background: songDropdownIndex === idx ? 'var(--bg-hover)' : 'transparent',
                    color: 'var(--text-primary)', cursor: 'pointer', fontSize: 'var(--fs-xs)',
                  }}
                >
                  <span style={{ fontSize: 'var(--fs-sm)' }}>{cand.title}</span>
                  <span style={{ color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' }}>
                    {cand.artist || '未知歌手'} · {cand.path.split(/[\\/]/).pop() ?? cand.path}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
        {/* 管理页（时间轴 → 管理）：退出入口归属当前管理层级，返回封面图库总览（保留原时间轴/网格视图） */}
        {songFilter && (
          <button
            type="button"
            onClick={exitSongMode}
            title={filterSong ? `退出「${filterSong.title}」的封面管理，返回封面图库` : '退出当前歌曲封面管理，返回封面图库'}
            style={{ ...btnS, display: 'flex', alignItems: 'center', gap: 4 }}
          >
            <Icon name="ArrowLeft" size="xs" />
            退出管理页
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
        {/* 关联状态三态筛选：全部 / 未关联 / 已关联（首页默认已关联）；单歌曲管理时隐藏避免全库计数脱节 */}
        {!songFilter && (
        <div style={{ display: 'flex', gap: 4 }} role="group" aria-label="关联状态筛选">
          {([
            { key: 'all', label: '全部', count: linkCounts.all, title: '全部封面（含同名推断待确认）' },
            { key: 'unlinked', label: '未关联', count: linkCounts.unlinked, title: '仅显示无关联且无同名推断的封面' },
            { key: 'linked', label: '已关联', count: linkCounts.linked, title: '仅显示已建立关联索引的封面（默认）' },
          ] as const).map((opt) => {
            const on = linkFilter === opt.key
            return (
              <button
                key={opt.key}
                onClick={() => {
                  setLinkFilter(opt.key)
                  // 时间轴仅含已关联歌曲；选中「未关联」时自动切到网格视图直接呈现结果
                  if (opt.key === 'unlinked' && viewMode === 'timeline') setViewMode('grid')
                }}
                aria-pressed={on}
                title={opt.title}
                style={{
                  display: 'flex', alignItems: 'center', gap: 4,
                  background: on ? 'var(--accent-light)' : 'var(--glass-subtle)',
                  border: `1px solid ${on ? 'var(--border-accent)' : 'var(--border-subtle)'}`,
                  color: on ? 'var(--accent)' : 'var(--text-secondary)',
                  borderRadius: 8, padding: '6px 10px', cursor: 'pointer', fontSize: 'var(--fs-sm)',
                  transition: 'all var(--transition-fast)',
                }}
              >
                {opt.label}
                <span style={{ fontSize: 'var(--fs-xs)', color: on ? 'var(--accent)' : 'var(--text-muted)' }}>
                  {opt.count}
                </span>
              </button>
            )
          })}
        </div>
        )}
        {/* 视图切换：时间轴（默认，按歌曲聚合多封面）/ 网格（全量封面）；单歌曲管理时隐藏 */}
        {!songFilter && (
          <div style={{ display: 'flex', gap: 4 }} role="group" aria-label="视图切换">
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
                {filterSong ? (
                  <button
                    type="button"
                    onClick={() => setDetailSong(filterSong)}
                    title={`查看「${filterSong.title}」详情`}
                    style={{
                      background: 'none', border: 'none', padding: 0, cursor: 'pointer',
                      fontSize: 'var(--fs-sm)', fontWeight: 600, color: 'var(--text-primary)',
                    }}
                  >
                    {filterSong.title}
                  </button>
                ) : (
                  <span style={{ fontSize: 'var(--fs-sm)', fontWeight: 600, color: 'var(--text-primary)' }}>未知歌曲</span>
                )}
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
                  {previewItem && previewLinkedIds.length > 0 && (
                    <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)', lineHeight: 1.5 }}>
                      已关联：
                      {previewLinkedIds
                        .map((id) => songsMap.get(id)?.title)
                        .filter((t): t is string => Boolean(t))
                        .slice(0, 3)
                        .join('、')}
                      {previewLinkedIds.length > 3 ? ` 等 ${previewLinkedIds.length} 首` : ''}
                    </div>
                  )}
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      onClick={() => (assocOpen ? closeAssocPanel() : openAssocPanel())}
                      disabled={busy || !previewItem}
                      aria-expanded={assocOpen && !!previewItem}
                      style={{
                        ...btnS, display: 'flex', alignItems: 'center', gap: 4,
                        opacity: busy || !previewItem ? 0.5 : 1,
                        cursor: busy || !previewItem ? 'not-allowed' : 'pointer',
                      }}
                      title={previewItem ? '把当前预览封面关联到其他歌曲（共享引用，不复制文件；可多选）' : '请先点击下方缩略图选择封面'}
                    >
                      <Icon name="Link" size="xs" /> {assocOpen ? '收起关联' : '关联歌曲'}
                    </button>
                    <button onClick={() => void handleDeletePreview()} disabled={busy || !previewItem}
                      style={{ ...btnS, display: 'flex', alignItems: 'center', gap: 4, opacity: busy || !previewItem ? 0.5 : 1 }}
                      title="物理删除该封面文件（主进程级联清理全部关联引用）">
                      <Icon name="Trash2" size="xs" /> 删除文件
                    </button>
                  </div>
                  {assocNotice && (
                    <div style={{ fontSize: 'var(--fs-xs)', color: /失败|不存在/.test(assocNotice) ? 'var(--danger)' : 'var(--accent)' }}>
                      {assocNotice}
                    </div>
                  )}
                </div>
              </div>

              {/* 单歌曲模式「关联歌曲」面板：把当前预览的图库封面共享关联到其他歌曲 */}
              {assocOpen && previewItem && (
                <div style={{
                  display: 'flex', flexDirection: 'column', gap: 8, padding: 10, borderRadius: 10,
                  background: 'var(--glass-subtle)', border: '1px solid var(--border-accent)',
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>
                    <Icon name="Link" size="xs" style={{ color: 'var(--accent)', flexShrink: 0 }} />
                    <span style={{ flex: 1, minWidth: 0 }}>
                      将「<span style={{ color: 'var(--text-primary)', fontWeight: 600 }}>{previewItem.name}</span>」关联到其他歌曲（共享引用，不复制文件）
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <input
                      value={assocQuery}
                      onChange={(e) => setAssocQuery(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Escape') closeAssocPanel() }}
                      placeholder="搜索歌名 / 歌手…"
                      aria-label={`关联歌曲搜索：${previewItem.name.replace(/\.[^.]+$/, '')}`}
                      autoFocus
                      style={{
                        flex: '1 1 180px', minWidth: 0, maxWidth: 360, background: 'var(--glass-strong)',
                        border: '1px solid var(--border-subtle)', borderRadius: 6,
                        color: 'var(--text-primary)', fontSize: 'var(--fs-xs)', padding: '5px 8px', outline: 'none',
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => void handleApplyAssocToSongs()}
                      disabled={assocTargets.length === 0 || busy}
                      style={{ ...btnS, padding: '5px 10px', opacity: assocTargets.length === 0 || busy ? 0.5 : 1, whiteSpace: 'nowrap' }}
                      title="把该封面关联到所选歌曲（已关联的自动跳过）"
                    >
                      关联{assocTargets.length > 0 ? `（${assocTargets.length}）` : ''}
                    </button>
                    <button type="button" onClick={closeAssocPanel} style={btnS}>取消</button>
                  </div>
                  {previewAssocResults.length > 0 ? (
                    <div style={{
                      display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(240px, 100%), 1fr))',
                      gap: 4, maxHeight: 180, overflowY: 'auto', padding: 4,
                      border: '1px solid var(--border-subtle)', borderRadius: 6, background: 'var(--glass-base)',
                    }}>
                      {previewAssocResults.map((s) => {
                        const linked = previewLinkedIds.includes(s.id)
                        const selected = assocTargets.includes(s.id)
                        return (
                          <button
                            key={s.id}
                            type="button"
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
                  ) : (
                    <div style={{ padding: '6px 4px', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
                      {songs.length === 0 ? '曲库暂无歌曲，请先添加音乐' : '没有匹配的歌曲'}
                    </div>
                  )}
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
                    已选 {assocTargets.length} 首 · 已关联歌曲自动跳过
                  </div>
                </div>
              )}

              {/* 缩略图横排 */}
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {songCovers.map((c, i) => (
                  <SongCoverThumb
                    key={c.path}
                    item={c}
                    isPrimary={c.name === associations[songFilter]?.primary}
                    active={c.name === effectivePreviewName}
                    isFirst={i === 0}
                    isLast={i === songCovers.length - 1}
                    busy={busy}
                    onSelect={() => { setPreviewName(c.name); resetAssocState() }}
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
              <div>{galleryQuery || linkFilter !== 'all' ? '当前筛选下没有封面' : '图库为空'}</div>
              <div style={{ fontSize: 'var(--fs-sm)', marginTop: 4 }}>
                {galleryQuery || linkFilter !== 'all'
                  ? '可清除搜索或切换到「全部」查看其余封面'
                  : '点击「上传封面」添加图片；文件名与歌曲同名会自动关联，也可在卡片中点击「关联歌曲」手动关联'}
              </div>
              {(galleryQuery || linkFilter !== 'all') && (
                <button
                  onClick={() => { setGalleryQuery(''); setLinkFilter('all') }}
                  style={{ ...accentBtnS, margin: '12px auto 0' }}
                >
                  查看全部封面
                </button>
              )}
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
                  onDeleted={(path) => void handleCardDeleted(path)}
                  onRequestDetail={handleRequestDetail}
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
              {linkFilter === 'unlinked' ? (
                <>
                  <div>「未关联」封面不显示在时间轴</div>
                  <div style={{ fontSize: 'var(--fs-sm)', marginTop: 4 }}>
                    时间轴按歌曲聚合已关联封面；请切换到「网格」视图查看未关联封面
                  </div>
                  <button
                    onClick={() => setViewMode('grid')}
                    style={{ ...accentBtnS, margin: '12px auto 0' }}
                  >
                    切到网格视图
                  </button>
                </>
              ) : galleryQuery ? (
                <>
                  <div>没有匹配的关联歌曲封面</div>
                  <button
                    onClick={() => setGalleryQuery('')}
                    style={{ ...accentBtnS, margin: '12px auto 0' }}
                  >
                    清除搜索
                  </button>
                </>
              ) : (
                <>
                  <div>暂无已关联歌曲的封面</div>
                  <div style={{ fontSize: 'var(--fs-sm)', marginTop: 4 }}>
                    上传封面并在「网格」视图卡片中点击「关联歌曲」后，此处将按歌曲聚合、时间轴列出其全部封面
                  </div>
                </>
              )}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              {songGroups.map((g) => (
                <SongTimelineGroup
                  key={g.songId}
                  group={g}
                  onOpenViewer={onOpenViewer}
                  onOpenDetail={setDetailSong}
                  onManage={(songId) => { setSongFilter(songId); setPreviewName(null); setNotice(null); resetAssocState() }}
                />
              ))}
            </div>
          )
        )}
      </div>
    </div>
    {detailPicker && typeof document !== 'undefined' && (() => {
      const height = 70 + detailPicker.songs.length * 34
      const pos = computeAnchoredPosition(
        detailPicker.anchor,
        { width: 280, height },
        { width: window.innerWidth, height: window.innerHeight },
      )
      return createPortal(
        <div
          data-gallery-detail-picker
          role="dialog"
          aria-label={detailPicker.kind === 'inferred' ? '同名推断确认' : '选择关联歌曲'}
          style={{
            position: 'fixed', left: pos.left, top: pos.top, width: 280, zIndex: 9999,
            background: 'var(--modal-surface)', border: '1px solid var(--border-glass)',
            borderRadius: 10, padding: 10, boxShadow: 'var(--shadow-glass-lg)',
            display: 'flex', flexDirection: 'column', gap: 6,
          }}
        >
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
            {detailPicker.kind === 'inferred'
              ? '此封面仅为同名推断，尚未确认真关联。可先确认关联，或直接查看详情：'
              : '该封面被多首歌曲共享，选择查看详情：'}
          </div>
          {detailPicker.songs.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => { setDetailSong(s); closeDetailPicker() }}
              style={{
                ...btnS, textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                display: 'flex', alignItems: 'center', gap: 6,
              }}
              title={`${s.title} - ${s.artist}`}
            >
              <Icon name="Music" size="xs" style={{ flexShrink: 0 }} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {s.title} - {s.artist}
              </span>
            </button>
          ))}
        </div>,
        document.body,
      )
    })()}
    {detailSong && (
      <SongDetailView
        song={detailSong}
        onClose={() => setDetailSong(null)}
        onEdit={(target) => { setDetailSong(null); setEditingSong(target) }}
        onPlay={(target) => {
          const audio = useAudioStore.getState()
          audio.setSong(target)
          void audio.play()
        }}
      />
    )}
    {editingSong && <SongDetailPanel song={editingSong} onClose={() => setEditingSong(null)} />}
    </>
  )
}
