/**
 * Zustand Store - 歌单状态
 *
 * 使用 PlaylistService（Dexie 持久化）管理歌单数据。
 *
 * 实时性（≤100ms）：
 * - 所有写操作先做乐观内存更新（渲染数据源），再异步落库；
 * - 落库失败 / 版本冲突时回滚或重载，保证内存与持久层最终一致。
 *
 * 一致性：
 * - 每次写入携带当前 version（CAS），冲突时重读最新记录并重试一次；
 * - 重试仍冲突则重载列表，避免多端并发导致覆盖写。
 */

import { create } from 'zustand'
import type { Song } from '@/types'
import { getPlaylistService } from '@/services/PlaylistService'
import type { Playlist, PlaylistSort, SmartRule } from '@/types/playlist'
import { useQueueStore } from './queueStore'
import { useAudioStore } from './audioStore'
import { err } from '@/utils/helpers'
import { syncMonitor } from '@/services/governance/realtime'
import { entityVersion, VersionConflictError } from '@/services/governance/versioning'
import { requestChangeCleanup } from '@/services/governance/triggers'
import { resolvePlaylistSongs } from '@/services/smartPlaylist'

interface PlaylistStore {
  // State
  playlists: Playlist[]
  activeId: string | null
  isLoading: boolean
  sortBy: PlaylistSort
  createFormVisible: boolean
  editingId: string | null
  editingName: string
  /** 最近一次并发冲突时间（供治理面板 / 诊断展示，null 表示无冲突） */
  lastConflictAt: number | null

  // Actions
  loadPlaylists: () => Promise<void>
  setActiveId: (id: string | null) => void
  createPlaylist: (name: string) => Promise<void>
  /** 新建智能歌单（动态视图）：存规则、songIds 置空，内容实时派生 */
  createSmartPlaylist: (name: string, rule: SmartRule) => Promise<void>
  renamePlaylist: (id: string, name: string) => Promise<void>
  deletePlaylist: (id: string) => Promise<void>
  addSong: (playlistId: string, song: Song) => Promise<void>
  removeSong: (playlistId: string, songId: string) => Promise<void>
  moveSong: (playlistId: string, songId: string, toIndex: number) => Promise<void>
  playPlaylist: (playlistId: string, songs: Song[], startIndex?: number) => Promise<void>
  setSortBy: (sort: PlaylistSort) => void
  setCreateFormVisible: (visible: boolean) => void
  startEdit: (id: string, name: string) => void
  setEditingName: (name: string) => void
  cancelEdit: () => void
  finishEdit: (id: string) => Promise<void>
}

export const usePlaylistStore = create<PlaylistStore>()((set, get) => {
  /** 用服务端返回的完整对象替换本地乐观对象 */
  const applyPersisted = (updated: Playlist): void => {
    set((s) => ({
      playlists: s.playlists.map((p) => (p.id === updated.id ? updated : p)),
    }))
  }

  /**
   * 乐观更新 + CAS 落库 + 冲突重试。
   * @param playlistId 目标歌单 id
   * @param optimistic 立即写入内存的更新函数（必须自行递增 version）
   * @param persist 实际落库；参数是本次使用的 expectedVersion
   */
  const commitMutation = async (
    playlistId: string,
    domainKind: 'add' | 'remove' | 'update' | 'reorder',
    optimistic: (current: Playlist) => Playlist,
    persist: (expectedVersion: number) => Promise<Playlist | undefined>,
  ): Promise<void> => {
    const before = get().playlists
    const current = before.find((p) => p.id === playlistId)
    if (!current) return
    const expectedVersion = entityVersion(current)
    const tx = syncMonitor.begin('playlist', domainKind, 'user')

    set((s) => ({
      playlists: s.playlists.map((p) => (p.id === playlistId ? optimistic(p) : p)),
    }))
    tx.commit(1)

    try {
      const updated = await persist(expectedVersion)
      if (updated) applyPersisted(updated)
      requestChangeCleanup('mutation')
    } catch (error) {
      if (error instanceof VersionConflictError) {
        set({ lastConflictAt: Date.now() })
        try {
          const fresh = await getPlaylistService().getById(error.entityId)
          if (fresh) {
            const retried = await persist(entityVersion(fresh))
            if (retried) {
              applyPersisted(retried)
              return
            }
          }
        } catch {
          // 重试仍失败：走统一重载
        }
        await get().loadPlaylists()
        return
      }
      // 非版本冲突（磁盘 / 事务失败）：回滚内存并重载持久层
      set({ playlists: before })
      err('[PlaylistStore] 写操作失败，已回滚：', error)
      await get().loadPlaylists()
    }
  }

  const currentById = (id: string): Playlist | undefined =>
    get().playlists.find((p) => p.id === id)

  return {
    playlists: [],
    activeId: null,
    isLoading: false,
    sortBy: 'createdAt',
    createFormVisible: false,
    editingId: null,
    editingName: '',
    lastConflictAt: null,

    loadPlaylists: async () => {
      set({ isLoading: true })
      try {
        const svc = getPlaylistService()
        const playlists = await svc.getAll(get().sortBy)
        set({ playlists, isLoading: false })
      } catch (e) {
        err('[PlaylistStore] load failed:', e)
        set({ isLoading: false })
      }
    },

    setActiveId: (activeId) => set({ activeId }),

    createPlaylist: async (name) => {
      const svc = getPlaylistService()
      const tx = syncMonitor.begin('playlist', 'add', 'user')
      const playlist = await svc.create(name.trim())
      set((s) => ({
        playlists: [playlist, ...s.playlists],
        activeId: playlist.id,
        createFormVisible: false,
      }))
      tx.commit(1)
      requestChangeCleanup('mutation')
    },

    createSmartPlaylist: async (name, rule) => {
      const svc = getPlaylistService()
      const tx = syncMonitor.begin('playlist', 'add', 'user')
      const playlist = await svc.createSmart(name.trim(), rule)
      set((s) => ({
        playlists: [playlist, ...s.playlists],
        activeId: playlist.id,
        createFormVisible: false,
      }))
      tx.commit(1)
      requestChangeCleanup('mutation')
    },

    renamePlaylist: async (id, name) => {
      const cur = currentById(id)
      if (!cur) return
      const next = name.trim()
      await commitMutation(
        id,
        'update',
        (playlist) => ({
          ...playlist,
          name: next,
          updatedAt: Date.now(),
          version: entityVersion(playlist) + 1,
        }),
        (expected) => getPlaylistService().updateName(id, next, expected),
      )
      set({ editingId: null })
    },

    deletePlaylist: async (id) => {
      const before = get().playlists
      const cur = before.find((p) => p.id === id)
      const tx = syncMonitor.begin('playlist', 'remove', 'user')
      set((s) => ({
        playlists: s.playlists.filter((p) => p.id !== id),
        activeId: s.activeId === id ? null : s.activeId,
      }))
      tx.commit(1)
      try {
        await getPlaylistService().delete(id, cur ? entityVersion(cur) : undefined)
        requestChangeCleanup('mutation')
      } catch (e) {
        set({ playlists: before })
        err('[PlaylistStore] delete failed:', e)
      }
    },

    addSong: async (playlistId, song) => {
      await commitMutation(
        playlistId,
        'add',
        (playlist) => ({
          ...playlist,
          songIds: playlist.songIds.includes(song.id)
            ? playlist.songIds
            : [...playlist.songIds, song.id],
          updatedAt: Date.now(),
          version: entityVersion(playlist) + 1,
        }),
        (expected) => getPlaylistService().addSong(playlistId, song.id, expected),
      )
    },

    removeSong: async (playlistId, songId) => {
      await commitMutation(
        playlistId,
        'remove',
        (playlist) => ({
          ...playlist,
          songIds: playlist.songIds.filter((sid) => sid !== songId),
          updatedAt: Date.now(),
          version: entityVersion(playlist) + 1,
        }),
        (expected) => getPlaylistService().removeSong(playlistId, songId, expected),
      )
    },

    moveSong: async (playlistId, songId, toIndex) => {
      await commitMutation(
        playlistId,
        'reorder',
        (playlist) => {
          const ids = [...playlist.songIds]
          const from = ids.indexOf(songId)
          if (from === -1) return playlist
          ids.splice(from, 1)
          ids.splice(Math.min(Math.max(0, toIndex), ids.length), 0, songId)
          return { ...playlist, songIds: ids, updatedAt: Date.now(), version: entityVersion(playlist) + 1 }
        },
        (expected) => getPlaylistService().moveSong(playlistId, songId, toIndex, expected),
      )
    },

    playPlaylist: async (playlistId, allSongs, startIndex = 0) => {
      const { setActiveId, loadPlaylists } = get()
      setActiveId(playlistId)
      await loadPlaylists()

      const playlist = get().playlists.find((p) => p.id === playlistId)
      if (!playlist) return

      // 手动/智能统一经 resolvePlaylistSongs：智能歌单按 rule 派生、手动歌单按 songIds。
      // 智能歌单 songIds 恒空，故旧版「songIds.length===0 早退」已不适用（空态由 UI 判定）。
      const playlistSongs = resolvePlaylistSongs(playlist, allSongs)
      if (playlistSongs.length === 0) return

      const startIndexActual = Math.min(startIndex, playlistSongs.length - 1)
      useQueueStore.getState().setQueue(playlistSongs, startIndexActual)
      useAudioStore.getState().setSong(playlistSongs[startIndexActual])
      useAudioStore.getState().play()
    },

    setSortBy: (sortBy) => set({ sortBy }),

    setCreateFormVisible: (createFormVisible) => set({ createFormVisible }),

    startEdit: (id, name) => set({ editingId: id, editingName: name }),

    setEditingName: (name) => set({ editingName: name }),

    cancelEdit: () => set({ editingId: null, editingName: '' }),

    finishEdit: async (id) => {
      const name = get().editingName
      if (name.trim() && name !== get().playlists.find((p) => p.id === id)?.name) {
        await get().renamePlaylist(id, name)
      } else {
        set({ editingId: null, editingName: '' })
      }
    },
  }
})
