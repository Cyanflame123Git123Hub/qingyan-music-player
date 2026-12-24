/**
 * 数据治理宿主（cleanupHost）集成测试
 *
 * 覆盖此前 0% 覆盖率的“最后一公里”：
 * - localStorage 中播放统计 / 续播记录的读取与清理
 * - 歌单失效引用清理的版本冲突重试
 * - 封面清空后的内存状态同步
 * - 按审计快照恢复歌曲 / 歌单 / 封面 / 播放统计 / 续播记录
 *
 * store 与 Dexie 服务使用替身，但 localStorage 使用 happy-dom 的真实实现，
 * 因此能验证序列化格式、键名与恢复顺序，而不只是“函数被调用”。
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { CleanupLogEntry } from '@/types/governance'
import type { Song, FileStatEntry } from '@/types'

const libraryState = vi.hoisted(() => ({
  songs: new Map<string, Song>(),
  removeSongsByIds: vi.fn(async (_ids: string[]) => {}),
  addSongs: vi.fn((_songs: Song[]) => {}),
}))

const libraryMock = vi.hoisted(() => ({
  addSongs: vi.fn(async (_songs: Song[]) => {}),
  updateSong: vi.fn(async (_id: string, _updates: Partial<Song>) => {}),
  clearSongCovers: vi.fn(async (_items: Array<{ songId: string; version: number }>) => 0),
}))

const playlistState = vi.hoisted(() => ({
  playlists: [] as Array<Record<string, unknown>>,
}))

const serviceMock = vi.hoisted(() => ({
  removeSongIds: vi.fn(),
  getById: vi.fn(),
  restore: vi.fn(async (_playlists: unknown[]) => {}),
  getAll: vi.fn(async () => [] as unknown[]),
}))

vi.mock('@/stores/libraryStore', () => ({
  getMusicLibrary: () => libraryMock,
  useLibraryStore: {
    getState: () => libraryState,
    setState: (updater: unknown) => {
      const patch =
        typeof updater === 'function'
          ? (updater as (state: typeof libraryState) => Partial<typeof libraryState>)(libraryState)
          : (updater as Partial<typeof libraryState>)
      Object.assign(libraryState, patch)
    },
  },
}))

vi.mock('@/stores/playlistStore', () => ({
  usePlaylistStore: {
    setState: (updater: unknown) => {
      const patch =
        typeof updater === 'function'
          ? (updater as (state: typeof playlistState) => Partial<typeof playlistState>)(playlistState)
          : (updater as Partial<typeof playlistState>)
      Object.assign(playlistState, patch)
    },
  },
}))

vi.mock('@/services/PlaylistService', () => ({
  getPlaylistService: () => serviceMock,
  PlaylistService: class {},
}))

import {
  PLAY_STATS_STORAGE_KEY,
  RESUME_STORAGE_KEY,
  createGovernanceHost,
  restoreFromCleanupLog,
} from '@/services/governance/cleanupHost'
import { VersionConflictError } from '@/services/governance/versioning'

function song(id: string): Song {
  return {
    id,
    path: `/music/${id}.mp3`,
    title: id,
    artist: 'Artist',
    album: 'Album',
    duration: 100,
    addedAt: 1,
    updatedAt: 1,
    version: 1,
  }
}

function playlist(id: string, songIds: string[], version = 1) {
  return { id, name: id, songIds, createdAt: 1, updatedAt: 1, version }
}

describe('cleanupHost', () => {
  beforeEach(() => {
    localStorage.clear()
    libraryState.songs = new Map()
    libraryState.removeSongsByIds.mockClear()
    libraryState.addSongs.mockClear()
    playlistState.playlists = []
    libraryMock.addSongs.mockClear()
    libraryMock.updateSong.mockClear()
    libraryMock.clearSongCovers.mockClear()
    serviceMock.removeSongIds.mockReset()
    serviceMock.getById.mockReset()
    serviceMock.restore.mockClear()
  })

  it('读取并清理过期播放统计，保留未过期条目', async () => {
    localStorage.setItem(
      PLAY_STATS_STORAGE_KEY,
      JSON.stringify({
        totalPlays: 3,
        songs: [
          { path: '/music/old.mp3', lastPlayed: 1 },
          { path: '/music/new.mp3', lastPlayed: 2 },
        ],
        lastPlayed: { song: 'old', artist: 'x', timestamp: 1 },
      }),
    )
    const host = createGovernanceHost()
    expect(host.readPlayStats()?.songs).toHaveLength(2)

    await host.purgePlayStats(['/music/old.mp3'], true)

    const parsed = JSON.parse(localStorage.getItem(PLAY_STATS_STORAGE_KEY) as string)
    expect(parsed.songs).toEqual([{ path: '/music/new.mp3', lastPlayed: 2 }])
    expect(parsed.lastPlayed).toBeNull()
    expect(parsed.totalPlays).toBe(3)
  })

  it('读取并清除续播记录', async () => {
    localStorage.setItem(
      RESUME_STORAGE_KEY,
      JSON.stringify({ songPath: '/music/a.mp3', position: 30, savedAt: 123 }),
    )
    const host = createGovernanceHost()
    expect(host.readResume()).toMatchObject({ songPath: '/music/a.mp3', position: 30 })

    await host.clearResume()
    expect(localStorage.getItem(RESUME_STORAGE_KEY)).toBeNull()
  })

  it('清空封面后同步内存歌曲状态并推进版本', async () => {
    libraryState.songs = new Map([['s1', song('s1')]])
    libraryState.songs.get('s1')!.cover = '/covers/a.jpg'
    const host = createGovernanceHost()

    await host.clearSongCovers([{ songId: 's1', version: 1 }])

    expect(libraryMock.clearSongCovers).toHaveBeenCalledWith([{ songId: 's1', version: 1 }])
    const updated = libraryState.songs.get('s1')!
    expect(updated.cover).toBe('')
    expect(updated.version).toBe(2)
  })

  it('歌单引用清理遇版本冲突时重读最新版本并重试一次', async () => {
    const before = playlist('p1', ['s1', 'ghost'], 1)
    const fresh = playlist('p1', ['s1', 'ghost', 's2'], 2)
    const updated = playlist('p1', ['s1', 's2'], 3)
    playlistState.playlists = [before]
    serviceMock.removeSongIds
      .mockRejectedValueOnce(new VersionConflictError('playlist', 'p1', 1, 2))
      .mockResolvedValueOnce(updated)
    serviceMock.getById.mockResolvedValue(fresh)

    const host = createGovernanceHost()
    const result = await host.removePlaylistSongIds('p1', ['ghost'], 1)

    expect(result).toEqual(updated)
    expect(serviceMock.removeSongIds).toHaveBeenNthCalledWith(1, 'p1', ['ghost'], 1)
    expect(serviceMock.removeSongIds).toHaveBeenNthCalledWith(2, 'p1', ['ghost'], 2)
    expect(playlistState.playlists[0]).toMatchObject({ id: 'p1', songIds: ['s1', 's2'], version: 3 })
  })

  it('removeSongs 委托 libraryStore 的批量删除动作', async () => {
    const host = createGovernanceHost()
    await host.removeSongs(['s1', 's2'])
    expect(libraryState.removeSongsByIds).toHaveBeenCalledWith(['s1', 's2'])
  })

  it('按清理快照恢复歌曲 / 歌单 / 封面 / 播放统计 / 续播记录', async () => {
    const removedSong = song('s1')
    const before = playlist('p1', ['s1', 's2'], 4)
    const entry: CleanupLogEntry = {
      id: 'log-1',
      schemaVersion: 1,
      trigger: 'manual',
      startedAt: 1,
      finishedAt: 2,
      durationMs: 1,
      status: 'success',
      rules: [],
      counts: {
        removedSongs: 1,
        playlistsUpdated: 1,
        coversCleared: 1,
        playStatsPurged: 1,
        resumeCleared: 1,
        logsPruned: 0,
      },
      maxSliceMs: 1,
      overBudgetSlices: 0,
      snapshot: {
        songs: [removedSong],
        playlists: [{ id: 'p1', before, after: playlist('p1', ['s2'], 5) }],
        covers: [{ songId: 's1', cover: '/covers/a.jpg', songVersion: 1 }],
        playStats: [{ path: '/music/old.mp3', entry: { path: '/music/old.mp3', lastPlayed: 1 } }],
        playStatsLastPlayed: { song: 'old', artist: 'x', timestamp: 1 },
        resume: { songPath: '/music/a.mp3', position: 30, savedAt: 123 },
        prunedLogIds: [],
      },
    }
    localStorage.setItem(PLAY_STATS_STORAGE_KEY, JSON.stringify({ songs: [] }))
    libraryState.songs = new Map()

    await restoreFromCleanupLog(entry)

    expect(libraryMock.addSongs).toHaveBeenCalledWith([removedSong])
    expect(libraryState.addSongs).toHaveBeenCalledWith([removedSong])
    expect(serviceMock.restore).toHaveBeenCalledWith([before])
    expect(playlistState.playlists).toEqual([before])
    expect(libraryMock.updateSong).toHaveBeenCalledWith('s1', { cover: '/covers/a.jpg' })

    const stats = JSON.parse(localStorage.getItem(PLAY_STATS_STORAGE_KEY) as string)
    expect(stats.songs).toEqual([{ path: '/music/old.mp3', lastPlayed: 1 }])
    expect(stats.lastPlayed).toEqual({ song: 'old', artist: 'x', timestamp: 1 })
    expect(JSON.parse(localStorage.getItem(RESUME_STORAGE_KEY) as string)).toEqual({
      songPath: '/music/a.mp3',
      position: 30,
      savedAt: 123,
    })
  })

  it('万首曲库批量 stat 按 500 分批下发（单次 IPC 不会占住主进程）', async () => {
    const calls: number[] = []
    ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = {
      statFiles: async (paths: string[]) => {
        calls.push(paths.length)
        const m = new Map<string, FileStatEntry>()
        for (const p of paths) m.set(p, { exists: true, mtimeMs: 1, size: 1, missing: false })
        return m
      },
    }
    const host = createGovernanceHost()
    const paths = Array.from({ length: 10_000 }, (_, i) => `/music/${i}.mp3`)
    const stats = await host.statFiles(paths)
    // 结果完整合并
    expect(stats.size).toBe(10_000)
    // 10000 / 500 = 20 批，且每批不超过上限
    expect(calls).toHaveLength(20)
    expect(Math.max(...calls)).toBeLessThanOrEqual(500)
  })
})
