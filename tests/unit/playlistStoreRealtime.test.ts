/**
 * 歌单 Store：乐观更新保证 100ms 可见性 + 版本冲突自动重试
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { Playlist } from '@/types/playlist'
import type { Song } from '@/types'
import { VersionConflictError } from '@/services/governance/versioning'

interface FakeService {
  rows: Map<string, Playlist>
  addSong: ReturnType<typeof vi.fn>
  updateName: ReturnType<typeof vi.fn>
  removeSong: ReturnType<typeof vi.fn>
  moveSong: ReturnType<typeof vi.fn>
  delete: ReturnType<typeof vi.fn>
  create: ReturnType<typeof vi.fn>
  getAll: ReturnType<typeof vi.fn>
  getById: ReturnType<typeof vi.fn>
}

const fake = vi.hoisted(() => {
  const service: FakeService = {
    rows: new Map(),
    addSong: vi.fn(),
    updateName: vi.fn(),
    removeSong: vi.fn(),
    moveSong: vi.fn(),
    delete: vi.fn(async () => {}),
    create: vi.fn(),
    getAll: vi.fn(),
    getById: vi.fn(),
  }
  return service
})

vi.mock('@/services/PlaylistService', () => ({
  getPlaylistService: () => fake,
  PlaylistService: class {},
}))

import { usePlaylistStore } from '@/stores/playlistStore'
import { syncMonitor } from '@/services/governance/realtime'

function playlist(overrides: Partial<Playlist> = {}): Playlist {
  return {
    id: 'p1',
    name: '歌单',
    songIds: ['s1'],
    createdAt: 1,
    updatedAt: 1,
    version: 1,
    ...overrides,
  }
}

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

describe('playlistStore 实时与并发', () => {
  beforeEach(() => {
    fake.rows = new Map([['p1', playlist()]])
    fake.getAll.mockImplementation(async () => [...fake.rows.values()])
    fake.getById.mockImplementation(async (id: string) => fake.rows.get(id))
    fake.addSong.mockReset()
    fake.updateName.mockReset()
    fake.removeSong.mockReset()
    fake.moveSong.mockReset()
    fake.delete.mockClear()
    fake.create.mockReset()
    syncMonitor.reset()
    usePlaylistStore.setState({
      playlists: [playlist()],
      activeId: 'p1',
      isLoading: false,
      sortBy: 'createdAt',
      createFormVisible: false,
      editingId: null,
      editingName: '',
      lastConflictAt: null,
    })
  })

  it('addSong 立即乐观更新（await 之前即可见），随后以 expectedVersion 落库', async () => {
    fake.addSong.mockImplementation(async (id: string, songId: string, expected: number) => {
      const current = fake.rows.get(id)!
      expect(expected).toBe(1)
      const updated: Playlist = {
        ...current,
        songIds: [...current.songIds, songId],
        version: (current.version ?? 1) + 1,
      }
      fake.rows.set(id, updated)
      return updated
    })

    const pending = usePlaylistStore.getState().addSong('p1', song('s2'))
    // 落库尚未完成（await 前）：内存已可见
    const optimistic = usePlaylistStore.getState().playlists[0]
    expect(optimistic.songIds).toEqual(['s1', 's2'])
    expect(optimistic.version).toBe(2)

    await pending
    expect(fake.addSong).toHaveBeenCalledWith('p1', 's2', 1)
    expect(usePlaylistStore.getState().playlists[0].songIds).toEqual(['s1', 's2'])
    const metrics = syncMonitor.getMetrics()
    expect(metrics.total).toBe(1)
    expect(metrics.recent[0].domain).toBe('playlist')
    expect(metrics.recent[0].latencyMs).toBeLessThan(100)
  })

  it('版本冲突时重读最新版本并自动重试一次', async () => {
    let attempt = 0
    fake.addSong.mockImplementation(async (id: string, songId: string, expected: number) => {
      const current = fake.rows.get(id)!
      if (attempt === 0) {
        attempt++
        // 模拟其他窗口先写入：DB 已是 v2
        fake.rows.set(id, { ...current, songIds: ['s1', 'sX'], version: 2 })
        throw new VersionConflictError('playlist', id, expected, 2)
      }
      expect(expected).toBe(2)
      const updated: Playlist = {
        ...fake.rows.get(id)!,
        songIds: [...fake.rows.get(id)!.songIds, songId],
        version: 3,
      }
      fake.rows.set(id, updated)
      return updated
    })

    await usePlaylistStore.getState().addSong('p1', song('s2'))

    expect(attempt).toBe(1)
    const state = usePlaylistStore.getState()
    expect(state.lastConflictAt).not.toBeNull()
    expect(state.playlists[0].version).toBe(3)
    expect(state.playlists[0].songIds).toEqual(['s1', 'sX', 's2'])
  })

  it('moveSong 乐观调整顺序，失败时回滚并重载', async () => {
    fake.rows = new Map([['p1', playlist({ songIds: ['s1', 's2', 's3'] })]])
    usePlaylistStore.setState({ playlists: [playlist({ songIds: ['s1', 's2', 's3'] })] })
    fake.moveSong.mockImplementationOnce(async () => {
      throw new Error('disk failure')
    })
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    try {
      const pending = usePlaylistStore.getState().moveSong('p1', 's1', 2)
      expect(usePlaylistStore.getState().playlists[0].songIds).toEqual(['s2', 's3', 's1'])
      await pending
    } finally {
      errorSpy.mockRestore()
    }
    // 失败后回滚 + 重载持久层
    expect(usePlaylistStore.getState().playlists[0].songIds).toEqual(['s1', 's2', 's3'])
    expect(fake.getAll).toHaveBeenCalled()
  })
})
