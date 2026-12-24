/**
 * PlaylistView - 歌单管理视图
 *
 * 功能：
 * - 歌单列表（创建 / 重命名 / 删除）
 * - 歌单内歌曲管理（添加 / 移除 / 排序拖拽）
 * - 播放歌单
 * - 数据持久化（Dexie IndexedDB）
 *
 * 子组件：PlaylistSidebar（侧边栏）、SongRow（歌曲行）
 */

import React, { useState, useEffect, useMemo, useRef, useLayoutEffect, useCallback } from 'react'
import type { Song } from '@/types'
import { useLibraryStore, selectSortedSongs } from '@/stores/libraryStore'
import { useAudioStore } from '@/stores/audioStore'
import { usePlaylistStore } from '@/stores/playlistStore'
import { useQueueStore } from '@/stores/queueStore'
import { formatDuration } from '@/utils/helpers'
import type { Playlist, SmartRule } from '@/types/playlist'
import { isSmartPlaylist } from '@/types/playlist'
import { deriveSmartSongs, buildRecentOrder, toRecentOrderById } from '@/services/smartPlaylist'
import { Icon } from '@/components/Icon'
import { EmptyState } from '@/components/EmptyState'
import { PlaylistSidebar } from './playlist/PlaylistSidebar'
import { SongRow } from './playlist/SongRow'
import { SongContextMenu } from '@/components/SongContextMenu'
import { ROW_HEIGHT, computeVirtualWindow } from '@/utils/virtualScroll'
import { requestNextPlay } from '@/utils/requestNextPlay'

// ─────────────────────────────────────────────────────────────────────────────
// 主组件
// ─────────────────────────────────────────────────────────────────────────────

export function PlaylistView() {
  const playlists = usePlaylistStore((s) => s.playlists)
  const activeId = usePlaylistStore((s) => s.activeId)
  const isLoading = usePlaylistStore((s) => s.isLoading)
  const sortBy = usePlaylistStore((s) => s.sortBy)
  const editingId = usePlaylistStore((s) => s.editingId)
  const editingName = usePlaylistStore((s) => s.editingName)
  const loadPlaylists = usePlaylistStore((s) => s.loadPlaylists)
  const setActiveId = usePlaylistStore((s) => s.setActiveId)
  const createPlaylist = usePlaylistStore((s) => s.createPlaylist)
  const addSong = usePlaylistStore((s) => s.addSong)
  const removeSong = usePlaylistStore((s) => s.removeSong)
  const moveSong = usePlaylistStore((s) => s.moveSong)
  const setSortBy = usePlaylistStore((s) => s.setSortBy)
  const startEdit = usePlaylistStore((s) => s.startEdit)
  const cancelEdit = usePlaylistStore((s) => s.cancelEdit)
  const finishEdit = usePlaylistStore((s) => s.finishEdit)
  const setEditingName = usePlaylistStore((s) => s.setEditingName)
  const createSmartPlaylist = usePlaylistStore((s) => s.createSmartPlaylist)
  /** 行右键菜单（与音乐库/播放页同一套歌曲操作） */
  const [songMenu, setSongMenu] = useState<{ song: Song; x: number; y: number } | null>(null)

  // 只订阅 songs 本身，避免在 selector 内构造新数组导致 store 任意更新都触发重渲染
  const songsMap = useLibraryStore((s) => s.songs)
  // 工具栏"从音乐库添加"需要稳定的曲库顺序（避免 Map 哈希序）；歌单内顺序仍按 songIds
  // selectSortedSongs：增量排序，扫描期避免每次刷新都全库重排
  const allSongs = useMemo(() => selectSortedSongs(songsMap), [songsMap])
  const isPlaying = useAudioStore((s) => s.isPlaying)
  const currentSong = useAudioStore((s) => s.currentSong)
  const play = useAudioStore((s) => s.play)
  const setQueue = useQueueStore((s) => s.setQueue)

  const [dragIdx, setDragIdx] = useState<number | null>(null)

  useEffect(() => { loadPlaylists() }, [loadPlaylists])

  // 真「最近播放」序（StatsPlugin path→lastPlayed 翻译为 songId→时间戳）；
  // 统计未启用 / 未就绪时 undefined，recent 排序退化为 updatedAt（确定性）。
  // 依赖 currentSong/isPlaying：播放结束/切歌时重算，让智能歌单排序跟随真实听歌。
  const recentOrder = useMemo(() => toRecentOrderById(buildRecentOrder(), allSongs),
    // 两个 audio 字段是重算触发信号（不进计算体），故显式声明为依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allSongs, currentSong, isPlaying])

  const activePlaylist = playlists.find((p) => p.id === activeId)
  // 手动歌单：Map.get O(1) 按 songIds 取歌；智能歌单：按 rule 实时派生（动态视图）
  const activeSongs = activePlaylist
    ? (isSmartPlaylist(activePlaylist)
        ? deriveSmartSongs(allSongs, activePlaylist.rule!, recentOrder)
        : activePlaylist.songIds.map((id) => songsMap.get(id)).filter((s): s is Song => s !== undefined))
    : []

  // 侧栏智能歌单派生歌曲数（供「自动 · N 首」展示；随曲库 + 最近播放变化自动更新）
  const smartCounts = useMemo(() => {
    const m = new Map<string, number>()
    for (const pl of playlists) {
      if (isSmartPlaylist(pl)) m.set(pl.id, deriveSmartSongs(allSongs, pl.rule!, recentOrder).length)
    }
    return m
  }, [playlists, allSongs, recentOrder])

  // ===== 虚拟滚动：只渲染可视区 ± OVERSCAN 行 =====
  // 歌单内歌曲可能非常多（全曲库导入时），整表一次性挂载会阻塞主线程，
  // 故按滚动位置窗口化渲染，与 LibraryView 共用 computeVirtualWindow。
  const scrollRef = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(0)
  const pendingScrollTop = useRef(0)
  const rafId = useRef<number | null>(null)
  const hasSongs = activeSongs.length > 0

  // 可视区高度：容器尺寸随窗口/播放栏变化，用 ResizeObserver 跟随
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const measure = () => setViewportHeight(el.clientHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasSongs])

  useEffect(() => () => {
    if (rafId.current !== null) cancelAnimationFrame(rafId.current)
  }, [])

  // 滚动用 rAF 合并、最新值胜出：一帧内多次滚动只触发一次重渲染
  const handleScroll = useCallback((event: React.UIEvent<HTMLDivElement>) => {
    pendingScrollTop.current = event.currentTarget.scrollTop
    if (rafId.current !== null) return
    rafId.current = requestAnimationFrame(() => {
      rafId.current = null
      setScrollTop(pendingScrollTop.current)
    })
  }, [])

  const { start, end, topPad, bottomPad } = computeVirtualWindow(
    scrollTop,
    viewportHeight,
    activeSongs.length
  )

  const handlePlaySong = (idx: number) => {
    if (activeSongs.length === 0) return
    setQueue(activeSongs, idx)
    useAudioStore.getState().setSong(activeSongs[idx])
    play()
  }

  const handlePlayAll = (pl: Playlist, _songs: Song[]) => {
    // 播放入参歌单（侧边栏点击的歌单可能并非当前选中项），而非恒取 activeSongs。
    // 手动歌单：Map.get O(1) 取歌；智能歌单：按 rule 派生（不读恒空的 songIds）。
    const targetSongs = isSmartPlaylist(pl)
      ? deriveSmartSongs(allSongs, pl.rule!)
      : pl.songIds.map((id) => songsMap.get(id)).filter((s): s is Song => s !== undefined)
    if (targetSongs.length === 0) return
    setQueue(targetSongs, 0)
    useAudioStore.getState().setSong(targetSongs[0])
    play()
  }

  /** 新建智能歌单（动态视图）：规则 = 流派/艺术家（可空）+ 最近播放排序 */
  const handleCreateSmart = (name: string, rule: SmartRule) => {
    createSmartPlaylist(name, rule)
  }

  const handleAddFromLibrary = (song: Song) => {
    if (!activeId) return
    // 智能歌单内容派生、不可手动增删：仅手动歌单允许添加
    if (activePlaylist && isSmartPlaylist(activePlaylist)) return
    addSong(activeId, song)
  }

  const totalDuration = activeSongs.reduce((sum, s) => sum + (s.duration || 0), 0)

  return (
    <>
    <div style={{ height: '100%', display: 'flex', gap: 0 }}>
      {/* 左侧：歌单列表 */}
      <PlaylistSidebar
        playlists={playlists}
        activeId={activeId}
        isLoading={isLoading}
        sortBy={sortBy}
        smartCounts={smartCounts}
        onPlay={handlePlayAll}
        onSelect={setActiveId}
        onStartEdit={startEdit}
        onCancelEdit={cancelEdit}
        onFinishEdit={finishEdit}
        onCreate={createPlaylist}
        onCreateSmart={handleCreateSmart}
        onSortChange={setSortBy}
        editingId={editingId}
        editingName={editingName}
        setEditingName={setEditingName}
      />

      {/* 右侧：歌单内容 */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', paddingLeft: 16, paddingBottom: 'var(--player-bar-height)' }}>
        {!activePlaylist ? (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 12, color: 'var(--text-muted)' }}>
            <div style={{ opacity: 0.3 }}><Icon name="Music" size="xl" /></div>
            <div style={{ fontSize: 'var(--fs-body)' }}>选择一个歌单开始管理</div>
            <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>双击歌单名称可快速重命名</div>
          </div>
        ) : (
          <>
            {/* 歌单头部 */}
            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 16, marginBottom: 16, paddingBottom: 14, borderBottom: '1px solid var(--border-subtle)' }}>
              <div style={{ width: 64, height: 64, borderRadius: 10, background: 'var(--hero-gradient)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 'var(--fs-2xl)', flexShrink: 0, boxShadow: '0 4px 16px var(--accent-glow)' }}>
                <Icon name="Music" size="lg" />
              </div>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: 'var(--fs-xl)', fontWeight: 700, color: 'var(--text-primary)', marginBottom: 4 }}>{activePlaylist.name}</div>
                <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)' }}>
                  {activeSongs.length} 首歌曲 · {formatDuration(totalDuration)}
                </div>
              </div>
              <button
                onClick={() => handlePlayAll(activePlaylist, [])}
                disabled={activeSongs.length === 0}
                style={{
                  padding: '8px 24px',
                  borderRadius: 20,
                  border: 'none',
                  background: activeSongs.length > 0 ? 'var(--accent)' : 'var(--glass-subtle)',
                  color: 'var(--text-on-accent)',
                  fontSize: 'var(--fs-md)',
                  fontWeight: 600,
                  cursor: activeSongs.length > 0 ? 'pointer' : 'not-allowed',
                  transition: 'all var(--transition-fast)',
                  boxShadow: activeSongs.length > 0 ? 'var(--shadow-accent)' : 'none',
                }}
              >
                播放全部
              </button>
            </div>

            {/* 工具栏：从音乐库添加（智能歌单内容派生，不显示手动添加工具） */}
            {!isSmartPlaylist(activePlaylist) ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
              <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>从音乐库添加:</span>
              {allSongs.slice(0, 5).map((song) => (
                <button
                  key={song.id}
                  onClick={() => handleAddFromLibrary(song)}
                  title={`添加到「${activePlaylist.name}」`}
                  style={{
                    padding: '3px 10px',
                    borderRadius: 12,
                    border: '1px solid var(--border-subtle)',
                    background: 'var(--glass-base)',
                    color: 'var(--text-secondary)',
                    cursor: 'pointer',
                    fontSize: 'var(--fs-xs)',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    maxWidth: 140,
                    transition: 'all var(--transition-fast)',
                  }}
                  onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.borderColor = 'var(--border-accent)'; (e.currentTarget as HTMLButtonElement).style.color = 'var(--accent)' }}
                  onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.borderColor = 'var(--border-subtle)'; (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-secondary)' }}
                >
                  + {song.title}
                </button>
              ))}
              {allSongs.length === 0 && (
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>音乐库为空，请先扫描音乐文件夹</span>
              )}
            </div>
            ) : (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
                <Icon name="Sparkles" size="xs" style={{ color: 'var(--accent)' }} />
                智能歌单：内容按规则从曲库实时派生，曲库变化自动更新，无需手动管理
              </div>
            )}

            {/* 歌曲列表（虚拟滚动） */}
            <div ref={scrollRef} onScroll={handleScroll} style={{ flex: 1, overflow: 'auto', borderRadius: 8, border: '1px solid var(--border-subtle)' }}>
              {activeSongs.length === 0 ? (
                <EmptyState
                  icon={isSmartPlaylist(activePlaylist) ? 'Sparkles' : 'ListMusic'}
                  compact
                  title={isSmartPlaylist(activePlaylist) ? '此智能歌单暂无匹配歌曲' : '此歌单为空'}
                  description={
                    isSmartPlaylist(activePlaylist)
                      ? '规则未命中当前曲库 —— 曲库变化后将自动更新'
                      : '从上方添加歌曲，或在音乐库中右键添加'
                  }
                />
              ) : (
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--fs-md)' }}>
                  <thead>
                    <tr style={{ position: 'sticky', top: 0, background: 'var(--bg-secondary)', zIndex: 1 }}>
                      <th style={{ ...thStyle, width: 28 }}></th>
                      <th style={{ ...thStyle, width: 32 }}>#</th>
                      <th style={thStyle}>标题</th>
                      <th style={thStyle}>艺术家</th>
                      <th style={{ ...thStyle, width: 56, textAlign: 'right' }}>时长</th>
                      <th style={{ ...thStyle, width: 88 }}></th>
                    </tr>
                  </thead>
                  <tbody>
                    {topPad > 0 && (
                      <tr style={{ height: topPad }}>
                        <td colSpan={6} style={spacerCellStyle} />
                      </tr>
                    )}
                    {activeSongs.slice(start, end).map((song, i) => {
                      // idx 必须是全局索引：拖拽/播放时按歌单内真实位置操作
                      const idx = start + i
                      return (
                        <SongRow
                          key={song.id}
                          song={song}
                          index={idx}
                          isActive={currentSong?.id === song.id && isPlaying}
                          onPlay={handlePlaySong}
                          onPlayNext={requestNextPlay}
                          onRemove={(sid) => removeSong(activeId!, sid)}
                          onDragStart={(i2) => setDragIdx(i2)}
                          onDrop={(dropIdx2) => {
                            if (dragIdx !== null && dragIdx !== dropIdx2 && activeId) {
                              moveSong(activeId, activeSongs[dragIdx].id, dropIdx2)
                            }
                            setDragIdx(null)
                          }}
                          rowHeight={ROW_HEIGHT}
                          onContextMenu={(target, x, y) => setSongMenu({ song: target, x, y })}
                        />
                      )
                    })}
                    {bottomPad > 0 && (
                      <tr style={{ height: bottomPad }}>
                        <td colSpan={6} style={spacerCellStyle} />
                      </tr>
                    )}
                  </tbody>
                </table>
              )}
            </div>
          </>
        )}
      </div>
    </div>
    {songMenu && (
      <SongContextMenu
        song={songMenu.song}
        x={songMenu.x}
        y={songMenu.y}
        onClose={() => setSongMenu(null)}
      />
    )}
    </>
  )
}

const thStyle: React.CSSProperties = {
  padding: '9px 10px',
  textAlign: 'left',
  color: 'var(--text-muted)',
  fontSize: 'var(--fs-xs)',
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.06em',
  borderBottom: '1px solid var(--border-subtle)',
  background: 'var(--bg-secondary)',
  position: 'sticky',
  top: 0,
  zIndex: 1,
}

/** 虚拟滚动占位行单元格：不能有 padding/border，否则占位行会被撑高 */
const spacerCellStyle: React.CSSProperties = { padding: 0, border: 'none' }
