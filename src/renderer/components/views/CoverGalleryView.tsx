/**
 * CoverGalleryView - 封面图库
 *
 * 功能：
 * - 查看与管理 covers 目录内全部封面（网格布局，按修改时间降序）
 * - 自动关联：封面文件基名 ↔ 歌曲标题（songId 或同名归一化匹配），展示匹配结果
 * - 修改文件名（重命名后重新匹配歌曲）
 * - 手动关联：下拉选择歌曲 → 应用为该歌曲封面（写入 song.cover，动态背景即时联动）
 * - 删除封面 / 从本地上传新封面到图库
 * - 关联到当前播放歌曲时，同步刷新 audioStore.currentSong，动态背景即刻换肤
 */

import { useEffect, useMemo, useState } from 'react'
import { useLibraryStore } from '@/stores/libraryStore'
import { useAudioStore } from '@/stores/audioStore'
import { useUIStore } from '@/stores/uiStore'
import { resolveCoverUrl } from '@/utils/coverUrl'
import { Icon } from '@/components/Icon'
import type { CoverFileInfo, Song } from '@/types'

/** 文件名基名归一化（同名自动关联）：小写、去空白与常见分隔符 */
function normalizeName(s: string): string {
  return s.toLowerCase().replace(/[\s\-_.（）()【】[\]]+/g, '')
}

interface GalleryItem extends CoverFileInfo {
  /** 文件名基名（去扩展名） */
  baseName: string
  /** 自动/ID 匹配到的歌曲 */
  matchedSong: Song | null
}

const btnS: React.CSSProperties = {
  background: 'var(--glass-subtle)', border: '1px solid var(--border-subtle)',
  color: 'var(--text-secondary)', borderRadius: 6, padding: '3px 8px',
  cursor: 'pointer', fontSize: 'var(--fs-xs)', transition: 'all var(--transition-fast)',
}

function GalleryCard({ item, songs, onRefresh }: { item: GalleryItem; songs: Song[]; onRefresh: () => void }) {
  const [renaming, setRenaming] = useState(false)
  const [renameValue, setRenameValue] = useState(item.baseName)
  const [assocTarget, setAssocTarget] = useState('')
  const [busy, setBusy] = useState(false)
  const updateSong = useLibraryStore((s) => s.updateSong)

  const applyError = (e: unknown, fallback: string) => console.warn('[CoverGallery]', fallback, e)

  const handleApplyAssociate = async () => {
    if (!assocTarget || busy) return
    setBusy(true)
    try {
      const dest = await window.electronAPI.associateCover(item.path, assocTarget)
      if (dest) {
        const target = songs.find((s) => s.id === assocTarget)
        if (target) {
          await updateSong(target.id, { cover: dest, updatedAt: Date.now() })
          // 当前正在播放这首歌时同步刷新 currentSong，动态背景即刻换肤
          const audio = useAudioStore.getState()
          if (audio.currentSong?.id === target.id) {
            useAudioStore.setState({ currentSong: { ...audio.currentSong, cover: dest } })
          }
        }
        onRefresh()
      }
    } catch (e) {
      applyError(e, '关联失败')
    } finally {
      setBusy(false)
      setAssocTarget('')
    }
  }

  const handleRename = async () => {
    const next = renameValue.trim()
    if (!next || next === item.baseName || busy) { setRenaming(false); return }
    setBusy(true)
    try {
      // renameCover 的 songId 参数仅做非空校验（图库场景与具体歌曲无关）
      const dest = await window.electronAPI.renameCover('gallery', item.path, next)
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
      const ok = await window.electronAPI.deleteCover(item.path)
      if (ok) {
        // 若该封面正被某首歌引用，清空其 cover 引用（当前播放歌同时刷新，背景回落主题）
        const owner = songs.find((s) => s.cover === item.path)
        if (owner) {
          await updateSong(owner.id, { cover: undefined, updatedAt: Date.now() })
          const audio = useAudioStore.getState()
          if (audio.currentSong?.id === owner.id) {
            useAudioStore.setState({ currentSong: { ...audio.currentSong, cover: undefined } })
          }
        }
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
      {/* 封面图 */}
      <div style={{ position: 'relative', aspectRatio: '1 / 1', background: 'var(--glass-subtle)' }}>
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
        <button onClick={handleDelete} disabled={busy} title="删除封面"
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

        {/* 关联状态 */}
        <div style={{ fontSize: 'var(--fs-xs)', color: item.matchedSong ? 'var(--accent)' : 'var(--text-muted)' }}>
          {item.matchedSong ? `自动关联：${item.matchedSong.title}` : '未关联歌曲'}
        </div>

        {/* 手动关联 */}
        <div style={{ display: 'flex', gap: 4 }}>
          <select
            value={assocTarget}
            onChange={(e) => setAssocTarget(e.target.value)}
            style={{
              flex: 1, minWidth: 0, background: 'var(--glass-strong)',
              border: '1px solid var(--border-subtle)', borderRadius: 6,
              color: 'var(--text-primary)', fontSize: 'var(--fs-xs)', padding: '3px 4px', outline: 'none',
            }}
          >
            <option value="">选择歌曲手动关联…</option>
            {songs.map((s) => (
              <option key={s.id} value={s.id}>{s.title} - {s.artist}</option>
            ))}
          </select>
          <button onClick={handleApplyAssociate} disabled={!assocTarget || busy} style={{ ...btnS, opacity: !assocTarget || busy ? 0.5 : 1 }} title="应用为该歌曲封面">
            应用
          </button>
        </div>

        <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
          {(item.size / 1024).toFixed(0)} KB · {item.ext.slice(1).toUpperCase()}
        </div>
      </div>
    </div>
  )
}

export function CoverGalleryView() {
  const loadLibrary = useLibraryStore((s) => s.loadLibrary)
  const songsMap = useLibraryStore((s) => s.songs)
  const searchQuery = useUIStore((s) => s.searchQuery)
  const [covers, setCovers] = useState<CoverFileInfo[]>([])
  const [loading, setLoading] = useState(true)
  const [uploading, setUploading] = useState(false)
  const [filterUnlinked, setFilterUnlinked] = useState(false)

  const songs = useMemo(() => Array.from(songsMap.values()), [songsMap])

  const refresh = async () => {
    setLoading(true)
    try {
      setCovers(await window.electronAPI.listCovers())
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadLibrary()
    // setTimeout 宏任务延迟：避免在 effect 体内同步 setState（react-hooks/set-state-in-effect）
    const id = setTimeout(() => { void refresh() }, 0)
    return () => clearTimeout(id)
  }, [])

  // 自动关联推断：songId 直接匹配 / 基名与歌曲标题同名归一化匹配
  const items = useMemo<GalleryItem[]>(() => {
    const normalizedTitles = new Map<string, Song>()
    for (const s of songs) normalizedTitles.set(normalizeName(s.title), s)
    const byId = new Map(songs.map((s) => [s.id, s]))
    const result = covers.map((c) => {
      const dot = c.name.lastIndexOf('.')
      const baseName = dot > 0 ? c.name.slice(0, dot) : c.name
      const matchedSong = byId.get(baseName) ?? normalizedTitles.get(normalizeName(baseName)) ?? null
      return { ...c, baseName, matchedSong }
    })
    const q = searchQuery.trim().toLowerCase()
    const filtered = q ? result.filter((it) => it.baseName.toLowerCase().includes(q) || it.matchedSong?.title.toLowerCase().includes(q)) : result
    return filterUnlinked ? filtered.filter((it) => !it.matchedSong) : filtered
  }, [covers, songs, searchQuery, filterUnlinked])

  const handleUpload = async () => {
    const paths = await window.electronAPI.openFiles(undefined, {
      '图片': ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif'],
    })
    if (paths.length === 0) return
    setUploading(true)
    try {
      for (const p of paths) await window.electronAPI.uploadCoverToGallery(p)
      await refresh()
    } finally {
      setUploading(false)
    }
  }

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', gap: 12, paddingBottom: 'var(--player-bar-height)' }}>
      {/* 工具栏 */}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexShrink: 0 }}>
        <h2 style={{ margin: 0, fontSize: 'var(--fs-lg)' }}>封面图库</h2>
        <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>{items.length} 张</span>
        <button
          onClick={handleUpload}
          disabled={uploading}
          style={{
            marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6,
            background: 'var(--accent)', border: 'none', color: 'var(--text-on-accent)',
            borderRadius: 8, padding: '6px 14px', cursor: uploading ? 'not-allowed' : 'pointer',
            fontSize: 'var(--fs-sm)', fontWeight: 600, opacity: uploading ? 0.7 : 1,
            transition: 'opacity var(--transition-fast)',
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
      </div>

      {/* 网格 */}
      <div style={{
        flex: 1, overflow: 'auto', borderRadius: 12,
        border: '1px solid var(--border-glass)', background: 'var(--glass-base)',
        padding: 12,
      }}>
        {loading ? (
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
              <GalleryCard key={item.path} item={item} songs={songs} onRefresh={() => void refresh()} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
