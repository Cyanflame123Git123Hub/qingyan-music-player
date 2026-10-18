/**
 * PlaylistSidebar - 歌单侧边栏
 *
 * 从 PlaylistView 抽出：歌单列表展示（选中 / 双击重命名）、排序、新建入口。
 * 纯展示 + 回调驱动，不持有业务状态。
 */

import React, { useState, useEffect, useRef } from 'react'
import type { Song } from '@/types'
import type { Playlist } from '@/types/playlist'
import { Icon } from '@/components/Icon'

interface PlaylistSidebarProps {
  playlists: Playlist[]
  activeId: string | null
  isLoading: boolean
  sortBy: 'name' | 'createdAt' | 'songCount'
  onPlay: (pl: Playlist, songs: Song[]) => void
  onSelect: (id: string) => void
  onStartEdit: (id: string, name: string) => void
  onCancelEdit: () => void
  onFinishEdit: (id: string) => void
  onCreate: (name: string) => void
  onSortChange: (sort: 'name' | 'createdAt' | 'songCount') => void
  editingId: string | null
  editingName: string
  setEditingName: (name: string) => void
}

export function PlaylistSidebar({
  playlists, activeId, isLoading, sortBy,
  onPlay, onSelect,
  onStartEdit, onCancelEdit, onFinishEdit,
  onCreate, onSortChange,
  editingId, editingName, setEditingName,
}: PlaylistSidebarProps) {
  const [showCreate, setShowCreate] = useState(false)
  const [newName, setNewName] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (showCreate && inputRef.current) inputRef.current.focus()
  }, [showCreate])

  const handleCreate = () => {
    if (!newName.trim()) return
    onCreate(newName.trim())
    setNewName('')
    setShowCreate(false)
  }

  // 排序按钮
  const sortBtn = (label: string, key: 'name' | 'createdAt' | 'songCount') => (
    <button
      key={key}
      onClick={() => onSortChange(key)}
      style={{
        padding: '3px 8px',
        borderRadius: 6,
        border: 'none',
        background: sortBy === key ? 'var(--accent-light)' : 'transparent',
        color: sortBy === key ? 'var(--accent)' : 'var(--text-muted)',
        cursor: 'pointer',
        fontSize: 'var(--fs-xs)',
        fontWeight: sortBy === key ? 600 : 400,
        transition: 'all var(--transition-fast)',
      }}
    >{label}</button>
  )

  return (
    <div style={{
      width: 220,
      flexShrink: 0,
      display: 'flex',
      flexDirection: 'column',
      gap: 0,
      borderRight: '1px solid var(--border-subtle)',
      paddingRight: 12,
      overflow: 'hidden',
    }}>
      {/* 标题 + 排序 */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12, marginTop: 4 }}>
        <span style={{ fontSize: 'var(--fs-xs)', fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
          歌单
        </span>
        <div style={{ display: 'flex', gap: 2 }}>
          {/* 新建歌单按钮 - 使用独立的 onclick 而非 sortBtn，避免绑定到排序 key */}
          <button
            onClick={() => setShowCreate(true)}
            style={{
              padding: '3px 8px',
              borderRadius: 6,
              border: 'none',
              background: 'transparent',
              color: 'var(--text-muted)',
              cursor: 'pointer',
              fontSize: 'var(--fs-xs)',
              fontWeight: 400,
              transition: 'all var(--transition-fast)',
            }}
            onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--accent)'; (e.currentTarget as HTMLButtonElement).style.background = 'var(--accent-light)' }}
            onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-muted)'; (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}
          >新建</button>
          {sortBtn('名称', 'name')}
        </div>
      </div>

      {/* 歌单列表 */}
      <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
        {isLoading ? (
          <div style={{ padding: '20px 0', textAlign: 'center', color: 'var(--text-muted)', fontSize: 'var(--fs-sm)' }}>加载中...</div>
        ) : playlists.length === 0 ? (
          <div style={{ padding: '20px 0', textAlign: 'center', color: 'var(--text-muted)', fontSize: 'var(--fs-sm)' }}>
            还没有歌单<br /><span style={{ fontSize: 'var(--fs-xs)' }}>点击「新建」创建</span>
          </div>
        ) : (
          playlists.map((pl) => (
            <div
              key={pl.id}
              role="button"
              tabIndex={0}
              aria-current={activeId === pl.id}
              style={{
                padding: '8px 10px',
                borderRadius: 8,
                background: activeId === pl.id ? 'var(--accent-light)' : 'transparent',
                cursor: 'pointer',
                transition: 'background var(--transition-fast)',
                borderLeft: activeId === pl.id ? '2px solid var(--accent)' : '2px solid transparent',
              }}
              onClick={() => onSelect(pl.id)}
              onKeyDown={(e) => {
                // 仅响应落在行本身上的按键，避免内部播放按钮的回车/空格冒泡后重复触发选中
                if (e.target !== e.currentTarget) return
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  onSelect(pl.id)
                }
              }}
              onMouseEnter={(e) => { if (activeId !== pl.id) (e.currentTarget as HTMLDivElement).style.background = 'var(--glass-hover)' }}
              onMouseLeave={(e) => { if (activeId !== pl.id) (e.currentTarget as HTMLDivElement).style.background = 'transparent' }}
            >
              {/* 歌单名称（可编辑） */}
              {editingId === pl.id ? (
                <input
                  ref={inputRef}
                  value={editingName}
                  onChange={(e) => setEditingName(e.target.value)}
                  onBlur={() => onFinishEdit(pl.id)}
                  onKeyDown={(e) => { if (e.key === 'Enter') onFinishEdit(pl.id); if (e.key === 'Escape') onCancelEdit() }}
                  onClick={(e) => e.stopPropagation()}
                  style={{
                    width: '100%',
                    background: 'var(--glass-subtle)',
                    border: '1px solid var(--accent)',
                    borderRadius: 4,
                    color: 'var(--text-primary)',
                    fontSize: 'var(--fs-sm)',
                    padding: '2px 6px',
                    outline: 'none',
                  }}
                />
              ) : (
                <div
                  onDoubleClick={() => onStartEdit(pl.id, pl.name)}
                  style={{
                    fontSize: 'var(--fs-md)',
                    fontWeight: activeId === pl.id ? 600 : 400,
                    color: 'var(--text-primary)',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                  title={pl.name}
                >
                  {pl.name}
                </div>
              )}
              <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 2, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span>{pl.songIds.length} 首</span>
                {pl.songIds.length > 0 && (
                  <button
                    onClick={(e) => { e.stopPropagation(); onPlay(pl, []) }}
                    title="播放全部"
                    aria-label={`播放${pl.name}`}
                    style={{
                      background: 'var(--accent-light)',
                      border: 'none',
                      borderRadius: 4,
                      color: 'var(--accent-soft)',
                      cursor: 'pointer',
                      padding: '1px 5px',
                      fontSize: 'var(--fs-xs)',
                      lineHeight: 1.4,
                    }}
                  ><Icon name="Play" size="xs" /></button>
                )}
              </div>
            </div>
          ))
        )}
      </div>

      {/* 创建按钮 */}
      <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--border-subtle)' }}>
        {showCreate ? (
          <div style={{ display: 'flex', gap: 4 }}>
            <input
              ref={inputRef}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="歌单名称"
              onKeyDown={(e) => e.key === 'Enter' && handleCreate()}
              style={{
                flex: 1,
                padding: '5px 8px',
                borderRadius: 6,
                border: '1px solid var(--border-glass)',
                background: 'var(--glass-subtle)',
                color: 'var(--text-primary)',
                fontSize: 'var(--fs-sm)',
                outline: 'none',
              }}
            />
            <button onClick={handleCreate} style={smallBtn(true)}><Icon name="Check" size="xs" /></button>
            <button onClick={() => { setShowCreate(false); setNewName('') }} style={smallBtn(false)}><Icon name="X" size="xs" /></button>
          </div>
        ) : (
          <button
            onClick={() => setShowCreate(true)}
            style={{
              width: '100%',
              padding: '7px 0',
              borderRadius: 8,
              border: '1px dashed var(--border-glass)',
              background: 'transparent',
              color: 'var(--text-muted)',
              cursor: 'pointer',
              fontSize: 'var(--fs-sm)',
              transition: 'all var(--transition-fast)',
            }}
            onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.borderColor = 'var(--border-accent)'; (e.currentTarget as HTMLButtonElement).style.color = 'var(--accent)' }}
            onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.borderColor = 'var(--border-glass)'; (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-muted)' }}
          >
            + 新建歌单
          </button>
        )}
      </div>
    </div>
  )
}

function smallBtn(isPrimary: boolean): React.CSSProperties {
  return {
    padding: '5px 10px',
    borderRadius: 6,
    border: 'none',
    background: isPrimary ? 'var(--accent)' : 'var(--glass-subtle)',
    color: isPrimary ? 'var(--text-on-accent)' : 'var(--text-secondary)',
    cursor: 'pointer',
    fontSize: 'var(--fs-sm)',
    flexShrink: 0,
  }
}
