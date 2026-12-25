/**
 * AddSongsModal - 手动歌单批量添加歌曲弹窗
 *
 * 替代原「只展示曲库前 5 首」的内联按钮：支持搜索（复用 matchSongQuery 单一真源）、
 * 多选（已在歌单内的不可重复勾选）、一次 CAS 批量写入（store.addSongs）。
 */
import { useDeferredValue, useMemo, useState } from 'react'
import type { Song } from '@/types'
import { matchSongQuery } from '@/utils/libraryFilter'
import { formatDuration } from '@/utils/helpers'
import { Icon } from '@/components/Icon'
import { Modal } from '@/components/Modal'

interface AddSongsModalProps {
  playlistName: string
  /** 曲库全量（调用方已排序） */
  allSongs: Song[]
  /** 歌单已有歌曲 id（不可重复添加） */
  existingIds: string[]
  onAdd: (songs: Song[]) => Promise<void> | void
  onClose: () => void
}

/** 单次最多渲染的候选行数（更大的曲库靠搜索缩小范围） */
const MAX_VISIBLE = 300

export function AddSongsModal({ playlistName, allSongs, existingIds, onAdd, onClose }: AddSongsModalProps) {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const deferredQuery = useDeferredValue(query)

  const existing = useMemo(() => new Set(existingIds), [existingIds])

  const filtered = useMemo(
    () => allSongs.filter((s) => matchSongQuery(s, deferredQuery)),
    [allSongs, deferredQuery],
  )
  const visible = useMemo(() => filtered.slice(0, MAX_VISIBLE), [filtered])
  const selectableVisible = useMemo(() => visible.filter((s) => !existing.has(s.id)), [visible, existing])

  const toggle = (id: string) => {
    setError(null)
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const allVisibleSelected = selectableVisible.length > 0 && selectableVisible.every((s) => selected.has(s.id))
  const toggleAllVisible = () => {
    setError(null)
    setSelected((prev) => {
      const next = new Set(prev)
      if (allVisibleSelected) {
        for (const s of selectableVisible) next.delete(s.id)
      } else {
        for (const s of selectableVisible) next.add(s.id)
      }
      return next
    })
  }

  const handleConfirm = async () => {
    if (selected.size === 0 || submitting) return
    const songs = allSongs.filter((s) => selected.has(s.id))
    setSubmitting(true)
    setError(null)
    try {
      await onAdd(songs)
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : '添加失败，请重试')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal
      onClose={onClose}
      ariaLabel={`向歌单「${playlistName}」添加歌曲`}
      zIndex={1500}
      panelStyle={{
        width: 'min(560px, 94vw)',
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--glass-panel)',
        border: '1px solid var(--border-glass)',
        borderRadius: 14,
        boxShadow: 'var(--shadow-glass-lg)',
      }}
    >
      {/* 头部 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '14px 18px', borderBottom: '1px solid var(--border-subtle)' }}>
        <Icon name="ListPlus" size="sm" style={{ color: 'var(--accent)' }} />
        <span style={{ flex: 1, minWidth: 0, fontSize: 'var(--fs-md)', fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          添加到「{playlistName}」
        </span>
        <button onClick={onClose} aria-label="关闭" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', display: 'flex', padding: 4, borderRadius: 6 }}>
          <Icon name="X" size="sm" />
        </button>
      </div>

      <div style={{ padding: '12px 18px', display: 'flex', flexDirection: 'column', gap: 8, minHeight: 0 }}>
        {/* 搜索 + 全选 */}
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <div style={{ position: 'relative', flex: 1 }}>
            <Icon name="Search" size="xs" style={{ position: 'absolute', left: 9, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索标题 / 艺术家 / 专辑"
              aria-label="搜索歌曲"
              autoFocus
              style={{
                width: '100%', padding: '6px 8px 6px 28px', borderRadius: 6,
                border: '1px solid var(--border-subtle)', background: 'var(--glass-subtle)',
                color: 'var(--text-primary)', fontSize: 'var(--fs-sm)', boxSizing: 'border-box',
              }}
            />
          </div>
          <button
            type="button"
            onClick={toggleAllVisible}
            disabled={selectableVisible.length === 0}
            style={{
              padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border-subtle)',
              background: 'transparent', color: selectableVisible.length ? 'var(--text-secondary)' : 'var(--text-muted)',
              fontSize: 'var(--fs-xs)', cursor: selectableVisible.length ? 'pointer' : 'not-allowed', whiteSpace: 'nowrap',
            }}
          >
            {allVisibleSelected ? '取消全选' : '全选当前结果'}
          </button>
        </div>

        {/* 候选列表 */}
        <div style={{ height: 300, overflowY: 'auto', border: '1px solid var(--border-subtle)', borderRadius: 8 }}>
          {visible.length === 0 ? (
            <div style={{ padding: '28px 0', textAlign: 'center', color: 'var(--text-muted)', fontSize: 'var(--fs-sm)' }}>
              {allSongs.length === 0 ? '音乐库为空，请先扫描音乐文件夹' : '没有匹配的歌曲'}
            </div>
          ) : (
            visible.map((song) => {
              const inPlaylist = existing.has(song.id)
              const checked = selected.has(song.id)
              return (
                <label
                  key={song.id}
                  title={inPlaylist ? '已在歌单中' : undefined}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px',
                    borderBottom: '1px solid var(--border-subtle)', cursor: inPlaylist ? 'default' : 'pointer',
                    background: checked ? 'var(--accent-light)' : 'transparent',
                    opacity: inPlaylist ? 0.55 : 1,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={checked || inPlaylist}
                    disabled={inPlaylist}
                    onChange={() => toggle(song.id)}
                    style={{ width: 14, height: 14, accentColor: 'var(--accent)', flexShrink: 0 }}
                    aria-label={`选择 ${song.title}`}
                  />
                  <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 'var(--fs-sm)', color: 'var(--text-primary)' }}>
                    {song.title}
                  </span>
                  <span style={{ maxWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
                    {song.artist}
                  </span>
                  <span style={{ width: 44, textAlign: 'right', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', flexShrink: 0 }}>
                    {song.duration > 0 ? formatDuration(song.duration) : '-:--'}
                  </span>
                  {inPlaylist && (
                    <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)', flexShrink: 0 }}>已在歌单</span>
                  )}
                </label>
              )
            })
          )}
        </div>
        {filtered.length > MAX_VISIBLE && (
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
            共 {filtered.length} 首匹配，仅显示前 {MAX_VISIBLE} 首，请用搜索缩小范围
          </div>
        )}
        {error && (
          <div role="alert" style={{ fontSize: 'var(--fs-xs)', color: 'var(--danger)' }}>{error}</div>
        )}
      </div>

      {/* 底部操作 */}
      <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8, padding: '12px 18px', borderTop: '1px solid var(--border-subtle)' }}>
        <span style={{ flex: 1, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>已选 {selected.size} 首</span>
        <button type="button" onClick={onClose} style={{ padding: '7px 16px', borderRadius: 8, border: '1px solid var(--border-subtle)', background: 'var(--glass-subtle)', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 'var(--fs-sm)' }}>取消</button>
        <button
          type="button"
          onClick={() => void handleConfirm()}
          disabled={selected.size === 0 || submitting}
          style={{
            padding: '7px 18px', borderRadius: 8, border: 'none',
            background: selected.size > 0 && !submitting ? 'var(--accent)' : 'var(--text-muted)',
            color: 'var(--text-on-accent, #fff)',
            cursor: selected.size > 0 && !submitting ? 'pointer' : 'not-allowed',
            fontWeight: 600, fontSize: 'var(--fs-sm)', opacity: selected.size > 0 ? 1 : 0.5,
          }}
        >{submitting ? '添加中…' : `添加 ${selected.size} 首`}</button>
      </div>
    </Modal>
  )
}

export default AddSongsModal
