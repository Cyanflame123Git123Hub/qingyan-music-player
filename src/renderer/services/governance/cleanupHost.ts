/**
 * 数据治理宿主：把清理引擎的抽象 Host 接口接到真实 store / Dexie / localStorage。
 *
 * 分层目的：
 * - cleanupEngine 保持可测试（注入内存 Host 即可，不依赖 Dexie / Electron）；
 * - 本文件只负责"最后一公里"的数据读写与回滚，便于集中审阅权限和一致性。
 */

import type { FileStatEntry, Song } from '@/types'
import type { Playlist } from '@/types/playlist'
import type { CleanupLogEntry } from '@/types/governance'
import type { CleanupHost, PlayStatsSnapshot, ResumeSnapshot } from './cleanupEngine'
import { useLibraryStore, getMusicLibrary } from '@/stores/libraryStore'
import { usePlaylistStore } from '@/stores/playlistStore'
import { getPlaylistService } from '@/services/PlaylistService'
import { entityVersion, VersionConflictError } from './versioning'
import { statFilesChunked } from '@/utils/statFilesChunked'
import { forgetPluginStorageKey, syncPluginStorageKey } from '@/utils/pluginStorageIndex'
import { PLAY_STATS_STORAGE_KEY, reloadPlayStatsFromStorage } from '@/services/playStats'

/**
 * 播放统计的 localStorage 键（由核心统计服务持有；保留导出以兼容既有治理测试 / 调用方）。
 * 统计已从插件收回核心，键名沿用旧值以保证既有数据与治理规则继续生效。
 */
export { PLAY_STATS_STORAGE_KEY }
/** 断点续播插件的 localStorage 键 */
export const RESUME_STORAGE_KEY = 'plugin:resume.resume'

function readJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
    // 直接写入 plugin:* 键会绕过 PluginStorage 索引：登记后再由 keys() 可见
    if (key.startsWith('plugin:')) syncPluginStorageKey(key)
  } catch {
    // 配额不足 / 隐私模式：清理失败不影响主流程
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function createGovernanceHost(): CleanupHost {
  return {
    isLibraryReady: () => {
      const state = useLibraryStore.getState()
      return !state.isLoading && state.songs.size > 0
    },

    listSongs: async () => Array.from(useLibraryStore.getState().songs.values()),

    listPlaylists: async () => {
      try {
        return await getPlaylistService().getAll()
      } catch {
        return usePlaylistStore.getState().playlists
      }
    },

    statFiles: async (paths) => {
      const api = typeof window !== 'undefined' ? window.electronAPI : undefined
      if (!api?.statFiles || paths.length === 0) return new Map<string, FileStatEntry>()
      // 分批 IPC（500/批）：清理规则对整库「歌曲 + 封面」一次 stat，上万路径单次下发会
      // 长时间占住主进程事件循环，清理期间窗口无响应；分批后每批之间可让出。
      return statFilesChunked(paths)
    },

    removeSongs: async (ids) => {
      await useLibraryStore.getState().removeSongsByIds(ids)
    },

    removePlaylistSongIds: async (playlistId, songIds, expectedVersion) => {
      const service = getPlaylistService()
      const apply = (updated: Playlist): void => {
        usePlaylistStore.setState((state) => ({
          playlists: state.playlists.map((playlist) =>
            playlist.id === updated.id ? updated : playlist,
          ),
        }))
      }
      try {
        const updated = await service.removeSongIds(playlistId, songIds, expectedVersion)
        if (updated) apply(updated)
        return updated
      } catch (error) {
        if (error instanceof VersionConflictError) {
          // 清理期间用户编辑了歌单：以最新版本重试一次，避免覆盖用户改动
          const fresh = await service.getById(playlistId)
          if (!fresh) return undefined
          const updated = await service.removeSongIds(
            playlistId,
            songIds,
            entityVersion(fresh),
          )
          if (updated) apply(updated)
          return updated
        }
        throw error
      }
    },

    clearSongCovers: async (items) => {
      const library = getMusicLibrary()
      await library.clearSongCovers(items)
      useLibraryStore.setState((state) => {
        const songs = new Map(state.songs)
        for (const item of items) {
          const current = songs.get(item.songId)
          if (!current) continue
          songs.set(item.songId, {
            ...current,
            cover: '',
            version: entityVersion(current) + 1,
            updatedAt: Date.now(),
          })
        }
        return { songs }
      })
    },

    readPlayStats: () => {
      const value = readJson(PLAY_STATS_STORAGE_KEY)
      return isRecord(value) ? (value as unknown as PlayStatsSnapshot) : null
    },

    purgePlayStats: async (paths, clearLastPlayed) => {
      const value = readJson(PLAY_STATS_STORAGE_KEY)
      if (!isRecord(value)) return
      const removePaths = new Set(paths)
      const songs = Array.isArray(value.songs) ? value.songs : []
      const filtered = songs.filter((entry) => {
        if (!isRecord(entry)) return true
        return typeof entry.path !== 'string' || !removePaths.has(entry.path)
      })
      const next: Record<string, unknown> = { ...value, songs: filtered }
      if (clearLastPlayed) next.lastPlayed = null
      writeJson(PLAY_STATS_STORAGE_KEY, next)
      // 核心统计服务持有内存态：外部改写后必须重新载入，否则下一次落盘会把清理结果覆盖回来
      reloadPlayStatsFromStorage()
    },

    readResume: () => {
      const value = readJson(RESUME_STORAGE_KEY)
      return isRecord(value) ? (value as ResumeSnapshot) : null
    },

    clearResume: async () => {
      try {
        localStorage.removeItem(RESUME_STORAGE_KEY)
        forgetPluginStorageKey(RESUME_STORAGE_KEY)
      } catch {
        // ignore
      }
    },
  }
}

/**
 * 按清理日志快照恢复数据（回滚）。
 * 幂等：调用方（AuditLogService.applyRollback）保证日志只回滚一次。
 */
export async function restoreFromCleanupLog(entry: CleanupLogEntry): Promise<void> {
  const snapshot = entry.snapshot
  const library = getMusicLibrary()

  if (snapshot.songs.length > 0) {
    await library.addSongs(snapshot.songs)
    useLibraryStore.getState().addSongs(snapshot.songs)
  }

  if (snapshot.playlists.length > 0) {
    const before = snapshot.playlists.map((change) => change.before)
    await getPlaylistService().restore(before)
    usePlaylistStore.setState((state) => {
      const byId = new Map(before.map((playlist) => [playlist.id, playlist]))
      const known = new Set(state.playlists.map((playlist) => playlist.id))
      const merged = state.playlists.map((playlist) => byId.get(playlist.id) ?? playlist)
      for (const playlist of before) {
        if (!known.has(playlist.id)) merged.push(playlist)
      }
      return { playlists: merged }
    })
  }

  if (snapshot.covers.length > 0) {
    for (const item of snapshot.covers) {
      // 回滚是特权路径：允许跳过版本校验（版本可能因后续编辑已前进）
      await library.updateSong(item.songId, { cover: item.cover })
      useLibraryStore.setState((state) => {
        const songs = new Map(state.songs)
        const current = songs.get(item.songId)
        if (current) {
          songs.set(item.songId, {
            ...current,
            cover: item.cover,
            version: entityVersion(current) + 1,
          })
        }
        return { songs }
      })
    }
  }

  if (snapshot.playStats.length > 0 || snapshot.playStatsLastPlayed !== null) {
    const current = readJson(PLAY_STATS_STORAGE_KEY)
    const base = isRecord(current) ? current : {}
    const songs = Array.isArray(base.songs) ? base.songs.slice() : []
    const index = new Map<string, number>()
    songs.forEach((entry, i) => {
      if (isRecord(entry) && typeof entry.path === 'string') index.set(entry.path, i)
    })
    for (const item of snapshot.playStats) {
      const position = index.get(item.path)
      if (position !== undefined) songs[position] = item.entry
      else songs.push(item.entry)
    }
    const next: Record<string, unknown> = { ...base, songs }
    if (snapshot.playStatsLastPlayed !== null) next.lastPlayed = snapshot.playStatsLastPlayed
    writeJson(PLAY_STATS_STORAGE_KEY, next)
    // 回滚写回后同步核心统计服务内存态
    reloadPlayStatsFromStorage()
  }

  if (snapshot.resume !== null && snapshot.resume !== undefined) {
    writeJson(RESUME_STORAGE_KEY, snapshot.resume)
  }
}

/** 供 UI 展示：把歌曲快照压成可读摘要（避免一次性渲染大对象） */
export function summarizeRestoredSongs(songs: Song[]): string {
  if (songs.length === 0) return '无歌曲'
  const first = songs[0]
  return songs.length === 1 ? first.title : `${first.title} 等 ${songs.length} 首`
}
