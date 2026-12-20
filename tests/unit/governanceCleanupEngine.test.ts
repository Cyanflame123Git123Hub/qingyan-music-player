/**
 * 清理引擎：规则识别 / 执行 / 审计快照 / 回滚 / 保守跳过
 */

import { describe, it, expect, beforeEach } from 'vitest'
import type { FileStatEntry, Song } from '@/types'
import type { Playlist } from '@/types/playlist'
import type { DataGovernanceConfig } from '@/types/governance'
import { AuditLogService, MemoryAuditLogTable } from '@/services/governance/auditLog'
import { DEFAULT_GOVERNANCE_CONFIG, cloneDefaultConfig } from '@/services/governance/config'
import {
  detectDuplicatesChunked,
  runCleanup,
  type CleanupHost,
  type PlayStatsSnapshot,
  type ResumeSnapshot,
} from '@/services/governance/cleanupEngine'

const DAY = 24 * 60 * 60 * 1000
const NOW = 1_700_000_000_000

function song(id: string, overrides: Partial<Song> = {}): Song {
  return {
    id,
    path: `/music/${id}.mp3`,
    title: `Title ${id}`,
    artist: `Artist ${id}`,
    album: `Album ${id}`,
    duration: 100,
    addedAt: NOW - 10_000,
    updatedAt: NOW - 10_000,
    version: 1,
    ...overrides,
  }
}

interface HostCalls {
  removed: string[][]
  playlistRefs: Array<{ playlistId: string; songIds: string[]; expected: number }>
  covers: Array<{ songId: string; version: number }>
  stats: Array<{ paths: string[]; clearLastPlayed: boolean }>
  resumeCleared: number
}

function createHost(
  songs: Song[],
  playlists: Playlist[],
  options: {
    statAvailable?: boolean
    ready?: boolean
    playStats?: PlayStatsSnapshot | null
    resume?: ResumeSnapshot | null
  } = {},
): { host: CleanupHost; calls: HostCalls } {
  const calls: HostCalls = {
    removed: [],
    playlistRefs: [],
    covers: [],
    stats: [],
    resumeCleared: 0,
  }
  const statAvailable = options.statAvailable ?? true
  const host: CleanupHost = {
    isLibraryReady: () => options.ready ?? songs.length > 0,
    listSongs: async () => songs,
    listPlaylists: async () => playlists,
    statFiles: async (paths) => {
      if (!statAvailable) return new Map<string, FileStatEntry>()
      const result = new Map<string, FileStatEntry>()
      for (const path of paths) {
        const exists = !path.includes('missing') && !path.includes('/covers/')
        result.set(path, { exists, mtimeMs: 1, size: 2, missing: !exists })
      }
      return result
    },
    removeSongs: async (ids) => {
      calls.removed.push(ids)
    },
    removePlaylistSongIds: async (playlistId, songIds, expected) => {
      calls.playlistRefs.push({ playlistId, songIds, expected })
      const playlist = playlists.find((item) => item.id === playlistId)
      if (!playlist) return undefined
      return {
        ...playlist,
        songIds: playlist.songIds.filter((id) => !songIds.includes(id)),
        version: (playlist.version ?? 1) + 1,
        updatedAt: NOW,
      }
    },
    clearSongCovers: async (items) => {
      calls.covers.push(...items)
    },
    readPlayStats: () => options.playStats ?? null,
    purgePlayStats: async (paths, clearLastPlayed) => {
      calls.stats.push({ paths, clearLastPlayed })
    },
    readResume: () => options.resume ?? null,
    clearResume: async () => {
      calls.resumeCleared++
    },
  }
  return { host, calls }
}

function baseSongs(): Song[] {
  return [
    song('s1', { path: '/music/a.mp3', title: 'Same', cover: '/covers/a.jpg' }),
    song('s2', { path: '/music/missing-b.mp3', title: 'Unique B' }),
    song('s3', { path: '/music/c.mp3', title: 'Same', addedAt: NOW - 5_000 }),
  ]
}

describe('清理引擎', () => {
  let auditTable: MemoryAuditLogTable
  let audit: AuditLogService
  let clock = NOW

  beforeEach(() => {
    clock = NOW
    auditTable = new MemoryAuditLogTable()
    audit = new AuditLogService(auditTable, () => clock)
  })

  async function run(
    host: CleanupHost,
    config: DataGovernanceConfig = cloneDefaultConfig(),
  ): Promise<Awaited<ReturnType<typeof runCleanup>>> {
    return runCleanup({ config, trigger: 'manual', host, audit, now: () => clock, logId: 'log-1' })
  }

  it('识别并清理五类脏数据 + 两类过期记录，同时写入可回滚快照', async () => {
    const playlists: Playlist[] = [
      {
        id: 'p1',
        name: '歌单',
        songIds: ['s1', 'ghost', 's2'],
        createdAt: 1,
        updatedAt: 1,
        version: 3,
      },
    ]
    const { host, calls } = createHost(baseSongs(), playlists, {
      playStats: {
        songs: [
          { path: '/music/old.mp3', lastPlayed: NOW - 40 * DAY },
          { path: '/music/a.mp3', lastPlayed: NOW - 1 * DAY },
        ],
        lastPlayed: { song: 'old', artist: 'x', timestamp: NOW - 40 * DAY },
      },
      resume: { songPath: '/music/old.mp3', position: 30, savedAt: NOW - 20 * DAY },
    })

    const { report, entry } = await run(host)

    expect(report.status).toBe('success')
    // s2 文件不存在；s3 与 s1 同名同时长（保留最早的 s1）
    expect(calls.removed[0].sort()).toEqual(['s2', 's3'])
    expect(report.counts.removedSongs).toBe(2)
    // 歌单中的 ghost 引用被移除，使用读取到的 v3
    expect(calls.playlistRefs).toEqual([{ playlistId: 'p1', songIds: ['ghost'], expected: 3 }])
    expect(report.counts.playlistsUpdated).toBe(1)
    // 封面失效仅清空封面
    expect(calls.covers).toEqual([{ songId: 's1', version: 1 }])
    expect(report.counts.coversCleared).toBe(1)
    // 过期播放统计 + 顶层 lastPlayed
    expect(calls.stats).toEqual([
      { paths: ['/music/old.mp3'], clearLastPlayed: true },
    ])
    // 过期续播记录
    expect(calls.resumeCleared).toBe(1)

    // 审计日志完整落盘
    const logs = await audit.list(1)
    expect(logs).toHaveLength(1)
    expect(logs[0].id).toBe('log-1')
    expect(logs[0].snapshot.songs.map((item) => item.id).sort()).toEqual(['s2', 's3'])
    expect(logs[0].snapshot.playlists[0].before.songIds).toEqual(['s1', 'ghost', 's2'])
    expect(logs[0].snapshot.playlists[0].after.songIds).toEqual(['s1', 's2'])
    expect(logs[0].snapshot.covers[0]).toMatchObject({ songId: 's1', cover: '/covers/a.jpg' })
    expect(logs[0].snapshot.playStats).toHaveLength(1)
    expect(logs[0].snapshot.resume).toMatchObject({ songPath: '/music/old.mp3' })
    expect(entry.snapshot.prunedLogIds).toEqual([])
  })

  it('回滚快照可用于恢复：审计服务回调收到完整数据', async () => {
    const { host } = createHost(baseSongs(), [])
    await run(host)
    let restoredIds: string[] = []
    const rolled = await audit.applyRollback('log-1', async (entry) => {
      restoredIds = entry.snapshot.songs.map((item) => item.id)
    })
    expect(restoredIds.sort()).toEqual(['s2', 's3'])
    expect(rolled.status).toBe('rolled_back')
    expect((await audit.list(1))[0].status).toBe('rolled_back')
  })

  it('stat 通道不可用时保守跳过文件 / 封面规则，不误删数据', async () => {
    const config = cloneDefaultConfig()
    config.rules.duplicate_song.enabled = false
    const { host, calls } = createHost(baseSongs(), [], { statAvailable: false })
    const { report } = await run(host, config)
    expect(calls.removed).toHaveLength(0)
    const missing = report.rules.find((rule) => rule.id === 'missing_file')
    const cover = report.rules.find((rule) => rule.id === 'broken_cover')
    expect(missing?.skipped).toBe('stat-unavailable')
    expect(cover?.skipped).toBe('stat-unavailable')
  })

  it('曲库未就绪时不清理歌单引用（防止加载中误删）', async () => {
    const playlists: Playlist[] = [
      { id: 'p1', name: 'p', songIds: ['s1'], createdAt: 1, updatedAt: 1, version: 1 },
    ]
    const { host, calls } = createHost([song('s1')], playlists, { ready: false })
    const { report } = await run(host)
    expect(calls.playlistRefs).toHaveLength(0)
    expect(report.rules.find((rule) => rule.id === 'playlist_missing_ref')?.skipped).toBe(
      'library-not-ready',
    )
  })

  it('关闭规则后不再检出 / 执行对应清理', async () => {
    const config = cloneDefaultConfig()
    config.rules.missing_file.enabled = false
    config.rules.duplicate_song.enabled = false
    config.rules.broken_cover.enabled = false
    config.rules.expired_play_stats.enabled = false
    config.rules.expired_resume.enabled = false
    const { host, calls } = createHost(baseSongs(), [], {
      playStats: { songs: [{ path: '/music/old.mp3', lastPlayed: NOW - 40 * DAY }] },
      resume: { songPath: '/music/old.mp3', position: 1, savedAt: NOW - 20 * DAY },
    })
    const { report } = await run(host, config)
    expect(calls.removed).toHaveLength(0)
    expect(calls.covers).toHaveLength(0)
    expect(calls.stats).toHaveLength(0)
    expect(calls.resumeCleared).toBe(0)
    expect(report.rules.filter((rule) => rule.skipped === 'disabled')).toHaveLength(5)
  })

  it('detectDuplicatesChunked 与 MusicLibrary 判定口径一致：保留最早、时长为 0 不判重', async () => {
    const songs = [
      song('a', { title: 'X', duration: 0, addedAt: 1 }),
      song('b', { title: 'X', duration: 0, addedAt: 2 }),
      song('c', { title: 'Y', duration: 100, addedAt: 3 }),
      song('d', { title: 'Y', duration: 100.5, addedAt: 4 }),
    ]
    const metrics = { maxSliceMs: 0, overBudgetSlices: 0, slices: 0 }
    const duplicates = await detectDuplicatesChunked(
      songs,
      DEFAULT_GOVERNANCE_CONFIG,
      metrics,
      () => clock,
    )
    expect(duplicates.map((item) => item.id)).toEqual(['d'])
    expect(metrics.slices).toBeGreaterThan(0)
  })
})
