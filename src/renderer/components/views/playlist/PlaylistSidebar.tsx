/**
 * PlaylistSidebar - 歌单侧边栏
 *
 * 从 PlaylistView 抽出：歌单列表展示（选中 / 双击重命名）、排序、新建入口。
 * 纯展示 + 回调驱动，不持有业务状态。
 */

import React, { useState, useEffect, useRef } from 'react'
import type { Song } from '@/types'
import type { Playlist, SmartRule } from '@/types/playlist'
import { isSmartPlaylist } from '@/types/playlist'
import { Icon } from '@/components/Icon'
import { SmartRuleEditor } from './SmartRuleEditor'
import { useLibraryStore } from '@/stores/libraryStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { buildRecentOrder, toRecentOrderById } from '@/services/smartPlaylist'

interface PlaylistSidebarProps {
  playlists: Playlist[]
  activeId: string | null
  isLoading: boolean
  sortBy: 'name' | 'createdAt' | 'songCount'
  /** 智能歌单派生后的歌曲数（songId → 数量），用于侧栏展示；缺省时智能歌单显示「自动」 */
  smartCounts?: Map<string, number>
  onPlay: (pl: Playlist, songs: Song[]) => void
  onSelect: (id: string) => void
  onStartEdit: (id: string, name: string) => void
  onCancelEdit: () => void
  onFinishEdit: (id: string) => void
  onCreate: (name: string) => Promise<void> | void
  /** 新建智能歌单（动态视图）；缺省时隐藏智能入口（保持纯手动现状） */
  onCreateSmart?: (name: string, rule: SmartRule) => Promise<void> | void
  onSortChange: (sort: 'name' | 'createdAt' | 'songCount') => void
  editingId: string | null
  editingName: string
  setEditingName: (name: string) => void
}

export function PlaylistSidebar({
  playlists, activeId, isLoading, sortBy, smartCounts,
  onPlay, onSelect,
  onStartEdit, onCancelEdit, onFinishEdit,
  onCreate, onCreateSmart, onSortChange,
  editingId, editingName, setEditingName,
}: PlaylistSidebarProps) {
  const [showCreate, setShowCreate] = useState(false)
  const [newName, setNewName] = useState('')
  const [createError, setCreateError] = useState<string | null>(null)
  const [showSmartCreate, setShowSmartCreate] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  // 全 10 维智能规则编辑器弹窗数据源：当前曲库 + 真「最近播放」序（StatsPlugin）+ 文件夹根
  const songsMap = useLibraryStore((s) => s.songs)
  const folderRoots = useSettingsStore((s) => s.musicFolders)
  const allSongs = React.useMemo(() => [...songsMap.values()], [songsMap])
  const recentOrder = React.useMemo(() => toRecentOrderById(buildRecentOrder(), allSongs), [allSongs])

  useEffect(() => {
    if (showCreate && inputRef.current) inputRef.current.focus()
  }, [showCreate])

  const handleCreate = async () => {
    const name = newName.trim()
    if (!name) {
      setCreateError('歌单名称不能为空')
      return
    }
    try {
      await onCreate(name)
      setNewName('')
      setCreateError(null)
      setShowCreate(false)
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : '创建失败，请重试')
    }
  }

  /** 侧栏展示的歌曲数：手动取 songIds、智能取派生数（缺省「自动」） */
  const countLabel = (pl: Playlist): string => {
    if (isSmartPlaylist(pl)) {
      const n = smartCounts?.get(pl.id)
      return n !== undefined ? `自动 · ${n} 首` : '自动'
    }
    return `${pl.songIds.length} 首`
  }

  // 排序按钮（全量三个维度：名称 / 最近创建 / 歌曲数）
  const sortBtn = (label: string, title: string, key: 'name' | 'createdAt' | 'songCount') => (
    <button
      key={key}
      onClick={() => onSortChange(key)}
      title={title}
      aria-pressed={sortBy === key}
      style={{
        padding: '2px 7px',
        borderRadius: 6,
        border: 'none',
        background: sortBy === key ? 'var(--accent-light)' : 'transparent',
        color: sortBy === key ? 'var(--accent)' : 'var(--text-muted)',
        cursor: 'pointer',
        fontSize: 'var(--fs-xs)',
        fontWeight: sortBy === key ? 600 : 400,
        transition: 'all var(--transition-fast)',
        whiteSpace: 'nowrap',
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
            onClick={() => { setShowCreate(true); setCreateError(null) }}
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
        </div>
      </div>

      {/* 排序：名称 / 最近创建 / 歌曲数（智能歌单按实时派生数量参与排序） */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 2, marginTop: -8, marginBottom: 8 }}>
        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginRight: 2 }}>排序</span>
        {sortBtn('名称', '按名称排序', 'name')}
        {sortBtn('最新', '按创建时间（最新在前）', 'createdAt')}
        {sortBtn('歌曲数', '按歌曲数量（多在前）', 'songCount')}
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
              <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 2, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
                  {isSmartPlaylist(pl) && (
                    <span title="智能歌单：内容按规则实时派生" style={{ color: 'var(--accent)', display: 'inline-flex' }}><Icon name="Sparkles" size="xs" /></span>
                  )}
                  <span>{countLabel(pl)}</span>
                </span>
                {(isSmartPlaylist(pl) || pl.songIds.length > 0) && (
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
                      flexShrink: 0,
                    }}
                  ><Icon name="Play" size="xs" /></button>
                )}
              </div>
            </div>
          ))
        )}
      </div>

      {/* 创建按钮：手动 / 智能 */}
      <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--border-subtle)', display: 'flex', flexDirection: 'column', gap: 6 }}>
        {showCreate ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ display: 'flex', gap: 4 }}>
              <input
                ref={inputRef}
                value={newName}
                onChange={(e) => { setNewName(e.target.value); setCreateError(null) }}
                placeholder="歌单名称"
                onKeyDown={(e) => e.key === 'Enter' && void handleCreate()}
                style={{
                  flex: 1,
                  padding: '5px 8px',
                  borderRadius: 6,
                  border: `1px solid ${createError ? 'var(--danger)' : 'var(--border-glass)'}`,
                  background: 'var(--glass-subtle)',
                  color: 'var(--text-primary)',
                  fontSize: 'var(--fs-sm)',
                  outline: 'none',
                  minWidth: 0,
                }}
              />
              <button onClick={() => void handleCreate()} style={smallBtn(true)} aria-label="确认创建"><Icon name="Check" size="xs" /></button>
              <button onClick={() => { setShowCreate(false); setNewName(''); setCreateError(null) }} style={smallBtn(false)} aria-label="取消创建"><Icon name="X" size="xs" /></button>
            </div>
            {createError && (
              <span role="alert" style={{ fontSize: 'var(--fs-xs)', color: 'var(--danger)' }}>{createError}</span>
            )}
          </div>
        ) : showSmartCreate && onCreateSmart ? (
          <SmartRuleEditor
            allSongs={allSongs}
            recentOrder={recentOrder}
            folderRoots={folderRoots}
            onClose={() => setShowSmartCreate(false)}
            onSubmit={async (name, rule) => { await onCreateSmart(name, rule) }}
          />
        ) : (
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              onClick={() => { setShowCreate(true); setCreateError(null) }}
              style={{
                flex: 1, padding: '7px 0', borderRadius: 8, border: '1px dashed var(--border-glass)',
                background: 'transparent', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 'var(--fs-sm)', transition: 'all var(--transition-fast)',
              }}
              onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.borderColor = 'var(--border-accent)'; (e.currentTarget as HTMLButtonElement).style.color = 'var(--accent)' }}
              onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.borderColor = 'var(--border-glass)'; (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-muted)' }}
            >
              + 新建歌单
            </button>
            {onCreateSmart && (
              <button
                onClick={() => setShowSmartCreate(true)}
                title="新建智能歌单：内容按规则从曲库实时派生"
                style={{
                  flex: 1, padding: '7px 0', borderRadius: 8, border: '1px dashed var(--border-accent)',
                  background: 'var(--accent-light)', color: 'var(--accent)', cursor: 'pointer', fontSize: 'var(--fs-sm)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4, transition: 'all var(--transition-fast)',
                }}
              >
                <Icon name="Sparkles" size="xs" /> + 智能歌单
              </button>
            )}
          </div>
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
