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
import { useSettingsStore } from '@/stores/settingsStore'
import { useUIStore } from '@/stores/uiStore'
import { formatDuration } from '@/utils/helpers'
import { summarizeSmartRule } from '@/utils/smartRule'
import type { Playlist, SmartRule } from '@/types/playlist'
import { isSmartPlaylist } from '@/types/playlist'
import { deriveSmartSongs, buildRecentOrder, toRecentOrderById, lyricStatusFromExistence } from '@/services/smartPlaylist'
import { Icon } from '@/components/Icon'
import { EmptyState } from '@/components/EmptyState'
import { Modal } from '@/components/Modal'
import { PlaylistSidebar } from './playlist/PlaylistSidebar'
import { SongRow } from './playlist/SongRow'
import { SmartRuleEditor } from './playlist/SmartRuleEditor'
import { AddSongsModal } from './playlist/AddSongsModal'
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
  const deletePlaylist = usePlaylistStore((s) => s.deletePlaylist)
  const updateSmartRule = usePlaylistStore((s) => s.updateSmartRule)
  const addSongs = usePlaylistStore((s) => s.addSongs)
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
  /** 弹窗：手动歌单批量添加歌曲 / 智能歌单编辑规则 / 删除确认 */
  const [showAddSongs, setShowAddSongs] = useState(false)
  const [showEditRule, setShowEditRule] = useState(false)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const folderRoots = useSettingsStore((s) => s.musicFolders)

  // 只订阅 songs 本身，避免在 selector 内构造新数组导致 store 任意更新都触发重渲染
  const songsMap = useLibraryStore((s) => s.songs)
  const lyricExistence = useLibraryStore((s) => s.lyricExistence)
  const lyricStatus = useMemo(() => lyricStatusFromExistence(lyricExistence), [lyricExistence])
  // 工具栏"从音乐库添加"需要稳定的曲库顺序（避免 Map 哈希序）；歌单内顺序仍按 songIds
  // selectSortedSongs：增量排序，扫描期避免每次刷新都全库重排
  const allSongs = useMemo(() => selectSortedSongs(songsMap), [songsMap])
  const isPlaying = useAudioStore((s) => s.isPlaying)
  const currentSong = useAudioStore((s) => s.currentSong)
  const play = useAudioStore((s) => s.play)
  const setQueue = useQueueStore((s) => s.setQueue)
  const upNextSongId = useQueueStore((s) => s.interrupt[0]?.song.id)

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
  const activeIsSmart = activePlaylist ? isSmartPlaylist(activePlaylist) : false
  // 手动歌单：Map.get O(1) 按 songIds 取歌；智能歌单：按 rule 实时派生（动态视图）
  // 与音乐库筛选同源传 folderRoots 与歌词真实态解析器，保证「有/无歌词」规则口径一致
  const activeSongs = activePlaylist
    ? (isSmartPlaylist(activePlaylist)
        ? deriveSmartSongs(allSongs, activePlaylist.rule!, recentOrder, folderRoots, lyricStatus)
        : activePlaylist.songIds.map((id) => songsMap.get(id)).filter((s): s is Song => s !== undefined))
    : []

  // 侧栏智能歌单派生歌曲数（供「自动 · N 首」展示；随曲库 + 歌词真实态 + 最近播放变化自动更新）
  const smartCounts = useMemo(() => {
    const m = new Map<string, number>()
    for (const pl of playlists) {
      if (isSmartPlaylist(pl)) {
        m.set(pl.id, deriveSmartSongs(allSongs, pl.rule!, recentOrder, folderRoots, lyricStatus).length)
      }
    }
    return m
  }, [playlists, allSongs, recentOrder, folderRoots, lyricStatus])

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
      ? deriveSmartSongs(allSongs, pl.rule!, recentOrder, folderRoots, lyricStatus)
      : pl.songIds.map((id) => songsMap.get(id)).filter((s): s is Song => s !== undefined)
    if (targetSongs.length === 0) return
    setQueue(targetSongs, 0)
    useAudioStore.getState().setSong(targetSongs[0])
    play()
  }

  /** 新建智能歌单（动态视图）：名称/规则校验由服务层统一负责，错误抛回编辑器展示 */
  const handleCreateSmart = async (name: string, rule: SmartRule) => {
    await createSmartPlaylist(name, rule)
  }

  /** 修改当前智能歌单规则（CAS 落库 → 派生列表即时更新） */
  const handleUpdateSmartRule = async (_name: string, rule: SmartRule) => {
    if (!activeId) return
    await updateSmartRule(activeId, rule)
  }

  /** 批量添加歌曲到当前手动歌单（一次 CAS） */
  const handleAddSongs = async (songs: Song[]) => {
    if (!activeId || activeIsSmart) return
    await addSongs(activeId, songs)
  }

  /** 重命名：校验失败（重名等）时给出提示并退出编辑态 */
  const handleFinishEdit = async (id: string) => {
    try {
      await finishEdit(id)
    } catch (e) {
      useUIStore.getState().pushInfoMessage(e instanceof Error ? e.message : '重命名失败')
      cancelEdit()
    }
  }

  const handleConfirmDelete = async () => {
    if (!activeId || deleting) return
    setDeleting(true)
    try {
      await deletePlaylist(activeId)
      setShowDeleteConfirm(false)
    } finally {
      setDeleting(false)
    }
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
        onFinishEdit={handleFinishEdit}
        onCreate={createPlaylist}
        onCreateSmart={handleCreateSmart}
        onSortChange={(next) => { void setSortBy(next) }}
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
                <Icon name={activeIsSmart ? 'Sparkles' : 'Music'} size="lg" />
              </div>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: 'var(--fs-xl)', fontWeight: 700, color: 'var(--text-primary)', marginBottom: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={activePlaylist.name}>{activePlaylist.name}</div>
                <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)' }}>
                  {activeSongs.length} 首歌曲 · {formatDuration(totalDuration)}
                  {activeIsSmart && <span style={{ color: 'var(--accent)', marginLeft: 8 }}>智能歌单 · 实时派生</span>}
                </div>
                {activeIsSmart && activePlaylist.rule && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
                    {summarizeSmartRule(activePlaylist.rule).map((chip, i) => (
                      <span key={`${i}-${chip}`} style={ruleChipStyle}>{chip}</span>
                    ))}
                  </div>
                )}
              </div>
              {activeIsSmart && (
                <button
                  onClick={() => setShowEditRule(true)}
                  title="编辑智能歌单规则"
                  style={{
                    display: 'flex', alignItems: 'center', gap: 5,
                    padding: '8px 14px', borderRadius: 20,
                    border: '1px solid var(--border-accent)',
                    background: 'var(--accent-light)', color: 'var(--accent)',
                    fontSize: 'var(--fs-sm)', fontWeight: 600, cursor: 'pointer',
                    whiteSpace: 'nowrap', transition: 'all var(--transition-fast)',
                  }}
                >
                  <Icon name="SlidersHorizontal" size="xs" /> 编辑规则
                </button>
              )}
              <button
                onClick={() => setShowDeleteConfirm(true)}
                title="删除歌单"
                aria-label="删除歌单"
                style={{
                  display: 'flex', alignItems: 'center', gap: 5,
                  padding: '8px 12px', borderRadius: 20,
                  border: '1px solid var(--border-subtle)',
                  background: 'transparent', color: 'var(--text-muted)',
                  fontSize: 'var(--fs-sm)', cursor: 'pointer',
                  whiteSpace: 'nowrap', transition: 'all var(--transition-fast)',
                }}
                onMouseEnter={(e) => { e.currentTarget.style.color = 'var(--danger)'; e.currentTarget.style.borderColor = 'var(--danger)' }}
                onMouseLeave={(e) => { e.currentTarget.style.color = 'var(--text-muted)'; e.currentTarget.style.borderColor = 'var(--border-subtle)' }}
              >
                <Icon name="Trash2" size="xs" /> 删除
              </button>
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
                  whiteSpace: 'nowrap',
                }}
              >
                播放全部
              </button>
            </div>

            {/* 工具栏：从音乐库添加（智能歌单内容派生，不显示手动添加工具） */}
            {!activeIsSmart ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
              <button
                onClick={() => setShowAddSongs(true)}
                disabled={allSongs.length === 0}
                title={allSongs.length === 0 ? '音乐库为空，请先扫描音乐文件夹' : '搜索并从曲库批量添加歌曲'}
                style={{
                  display: 'flex', alignItems: 'center', gap: 5,
                  padding: '5px 12px', borderRadius: 8,
                  border: '1px solid var(--border-subtle)',
                  background: 'var(--glass-base)',
                  color: allSongs.length > 0 ? 'var(--text-primary)' : 'var(--text-muted)',
                  cursor: allSongs.length > 0 ? 'pointer' : 'not-allowed',
                  fontSize: 'var(--fs-sm)', transition: 'all var(--transition-fast)',
                }}
                onMouseEnter={(e) => { if (allSongs.length > 0) { e.currentTarget.style.borderColor = 'var(--border-accent)'; e.currentTarget.style.color = 'var(--accent)' } }}
                onMouseLeave={(e) => { if (allSongs.length > 0) { e.currentTarget.style.borderColor = 'var(--border-subtle)'; e.currentTarget.style.color = 'var(--text-primary)' } }}
              >
                <Icon name="Plus" size="xs" /> 添加歌曲
              </button>
              <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
                {allSongs.length === 0 ? '音乐库为空，请先扫描音乐文件夹' : `从曲库搜索并多选批量加入（曲库 ${allSongs.length} 首）`}
              </span>
            </div>
            ) : (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
                <Icon name="Sparkles" size="xs" style={{ color: 'var(--accent)' }} />
                智能歌单：内容按规则从曲库实时派生，曲库变化自动更新，无需手动管理
                <button
                  onClick={() => setShowEditRule(true)}
                  style={{ padding: '2px 8px', borderRadius: 8, border: '1px solid var(--border-subtle)', background: 'transparent', color: 'var(--accent)', fontSize: 'var(--fs-xs)', cursor: 'pointer', marginLeft: 4 }}
                >修改规则</button>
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
                          onRemove={(sid) => { if (!activeIsSmart && activeId) void removeSong(activeId, sid) }}
                          onDragStart={(i2) => setDragIdx(i2)}
                          onDrop={(dropIdx2) => {
                            if (!activeIsSmart && dragIdx !== null && dragIdx !== dropIdx2 && activeId) {
                              void moveSong(activeId, activeSongs[dragIdx].id, dropIdx2)
                            }
                            setDragIdx(null)
                          }}
                          rowHeight={ROW_HEIGHT}
                          readOnly={activeIsSmart}
                          upNext={upNextSongId === song.id}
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
    {showEditRule && activePlaylist && activeIsSmart && (
      <SmartRuleEditor
        key={activePlaylist.id}
        allSongs={allSongs}
        recentOrder={recentOrder}
        folderRoots={folderRoots}
        initialName={activePlaylist.name}
        initialRule={activePlaylist.rule!}
        onSubmit={handleUpdateSmartRule}
        onClose={() => setShowEditRule(false)}
      />
    )}
    {showAddSongs && activePlaylist && !activeIsSmart && (
      <AddSongsModal
        playlistName={activePlaylist.name}
        allSongs={allSongs}
        existingIds={activePlaylist.songIds}
        onAdd={handleAddSongs}
        onClose={() => setShowAddSongs(false)}
      />
    )}
    {showDeleteConfirm && activePlaylist && (
      <Modal
        onClose={() => { if (!deleting) setShowDeleteConfirm(false) }}
        ariaLabel="删除歌单确认"
        zIndex={1500}
        panelStyle={{
          width: 'min(380px, 92vw)', padding: 18,
          background: 'var(--glass-panel)', border: '1px solid var(--border-glass)',
          borderRadius: 14, boxShadow: 'var(--shadow-glass-lg)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
          <Icon name="Trash2" size="sm" style={{ color: 'var(--danger)' }} />
          <span style={{ fontSize: 'var(--fs-md)', fontWeight: 600, color: 'var(--text-primary)' }}>删除歌单</span>
        </div>
        <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', lineHeight: 1.6, marginBottom: 16 }}>
          确定删除歌单「{activePlaylist.name}」吗？
          {activeIsSmart
            ? `当前规则命中 ${activeSongs.length} 首歌曲（只删除歌单，不影响曲库）。`
            : `歌单内 ${activePlaylist.songIds.length} 首歌曲（只删除歌单，不影响曲库）。`}
          <span style={{ color: 'var(--danger)' }}>此操作不可撤销。</span>
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button
            type="button"
            onClick={() => setShowDeleteConfirm(false)}
            disabled={deleting}
            style={{ padding: '7px 16px', borderRadius: 8, border: '1px solid var(--border-subtle)', background: 'var(--glass-subtle)', color: 'var(--text-secondary)', cursor: deleting ? 'wait' : 'pointer', fontSize: 'var(--fs-sm)' }}
          >取消</button>
          <button
            type="button"
            onClick={() => void handleConfirmDelete()}
            disabled={deleting}
            style={{ padding: '7px 16px', borderRadius: 8, border: 'none', background: 'var(--danger)', color: 'var(--text-on-accent, #fff)', cursor: deleting ? 'wait' : 'pointer', fontSize: 'var(--fs-sm)', fontWeight: 600, opacity: deleting ? 0.7 : 1 }}
          >{deleting ? '删除中…' : '确认删除'}</button>
        </div>
      </Modal>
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

/** 智能规则摘要 chip */
const ruleChipStyle: React.CSSProperties = {
  padding: '1px 7px',
  borderRadius: 8,
  border: '1px solid var(--border-subtle)',
  background: 'var(--glass-subtle)',
  color: 'var(--text-secondary)',
  fontSize: 'var(--fs-xs)',
  lineHeight: 1.6,
  whiteSpace: 'nowrap',
}

/** 虚拟滚动占位行单元格：不能有 padding/border，否则占位行会被撑高 */
const spacerCellStyle: React.CSSProperties = { padding: 0, border: 'none' }
