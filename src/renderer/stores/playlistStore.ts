/**
 * Zustand Store - 歌单状态
 *
 * 使用 PlaylistService（Dexie 持久化）管理歌单数据
 */

import { create } from 'zustand'
import type { Song } from '@/types'
import { getPlaylistService } from '@/services/PlaylistService'
import type { Playlist, PlaylistSort } from '@/types/playlist'
import { useQueueStore } from './queueStore'
import { useAudioStore } from './audioStore'
import { err } from '@/utils/helpers'

interface PlaylistStore {
  // State
  playlists: Playlist[]
  activeId: string | null
  isLoading: boolean
  sortBy: PlaylistSort
  createFormVisible: boolean
  editingId: string | null
  editingName: string

  // Actions
  loadPlaylists: () => Promise<void>
  setActiveId: (id: string | null) => void
  createPlaylist: (name: string) => Promise<void>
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

export const usePlaylistStore = create<PlaylistStore>()(
  (set, get) => ({
    playlists: [],
    activeId: null,
    isLoading: false,
    sortBy: 'createdAt',
    createFormVisible: false,
    editingId: null,
    editingName: '',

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
      const playlist = await svc.create(name.trim())
      set((s) => ({
        playlists: [playlist, ...s.playlists],
        activeId: playlist.id,
        createFormVisible: false,
      }))
    },

    renamePlaylist: async (id, name) => {
      const svc = getPlaylistService()
      await svc.updateName(id, name.trim())
      set((s) => ({
        playlists: s.playlists.map((p) =>
          p.id === id ? { ...p, name: name.trim(), updatedAt: Date.now() } : p
        ),
        editingId: null,
      }))
    },

    deletePlaylist: async (id) => {
      const svc = getPlaylistService()
      await svc.delete(id)
      set((s) => ({
        playlists: s.playlists.filter((p) => p.id !== id),
        activeId: s.activeId === id ? null : s.activeId,
      }))
    },

    addSong: async (playlistId, song) => {
      const svc = getPlaylistService()
      await svc.addSong(playlistId, song.id)
      set((s) => ({
        playlists: s.playlists.map((p) =>
          p.id === playlistId
            ? { ...p, songIds: p.songIds.includes(song.id) ? p.songIds : [...p.songIds, song.id], updatedAt: Date.now() }
            : p
        ),
      }))
    },

    removeSong: async (playlistId, songId) => {
      const svc = getPlaylistService()
      await svc.removeSong(playlistId, songId)
      set((s) => ({
        playlists: s.playlists.map((p) =>
          p.id === playlistId
            ? { ...p, songIds: p.songIds.filter((sid) => sid !== songId), updatedAt: Date.now() }
            : p
        ),
      }))
    },

    moveSong: async (playlistId, songId, toIndex) => {
      const svc = getPlaylistService()
      await svc.moveSong(playlistId, songId, toIndex)
      // 重新加载以获取最新顺序
      const playlists = await svc.getAll(get().sortBy)
      set({ playlists })
    },

    playPlaylist: async (playlistId, allSongs, startIndex = 0) => {
      const { setActiveId, loadPlaylists } = get()
      setActiveId(playlistId)
      await loadPlaylists()

      const playlist = get().playlists.find((p) => p.id === playlistId)
      if (!playlist || playlist.songIds.length === 0) return

      const playlistSongs = playlist.songIds
        .map((id) => allSongs.find((s) => s.id === id))
        .filter((s): s is Song => s !== undefined)

      if (playlistSongs.length === 0) return

      const startIndexActual = Math.min(startIndex, playlistSongs.length - 1)
      useQueueStore.getState().setQueue(playlistSongs, startIndexActual)
      useAudioStore.getState().setSong(playlistSongs[startIndexActual])
      useAudioStore.getState().play()
    },

    setSortBy: (sortBy) => set({ sortBy }),

    setCreateFormVisible: (createFormVisible) => set({ createFormVisible }),

    startEdit: (id, name) => set({ editingId: id, editingName: name }),

    setEditingName: (name: string) => set({ editingName: name }),

    cancelEdit: () => set({ editingId: null, editingName: '' }),

    finishEdit: async (id) => {
      const name = get().editingName
      if (name.trim() && name !== get().playlists.find((p) => p.id === id)?.name) {
        await get().renamePlaylist(id, name)
      } else {
        set({ editingId: null, editingName: '' })
      }
    },
  })
)
