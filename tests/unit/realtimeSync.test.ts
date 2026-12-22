/**
 * realtimeSync 合并单测（由 2 个同域测试文件机械合并，用例与断言保持不变）
 * 来源：libraryRealtimeSync, playlistStoreRealtime
 */
import {
  describe,
  it,
  expect,
  beforeEach,
  vi,
} from 'vitest'
import type { Song } from '@/types'
import { useLibraryStore, _resetRefreshGuard } from '@/stores/libraryStore'
import { useQueueStore } from '@/stores/queueStore'
import { useAudioStore } from '@/stores/audioStore'
import { syncMonitor } from '@/services/governance/realtime'
import type { Playlist } from '@/types/playlist'
import { VersionConflictError } from '@/services/governance/versioning'
import { usePlaylistStore } from '@/stores/playlistStore'

const libMocks = vi.hoisted(() => ({
  init: vi.fn(async () => {}),
  addSongs: vi.fn(async (_songs: unknown[]) => {}),
  upsertSongs: vi.fn(async (_songs: unknown[]) => ({ added: 0, updated: 0 })),
  getAll: vi.fn(async () => ({
    songs: [] as unknown[],
    artists: [] as unknown[],
    albums: [] as unknown[],
    folders: new Map(),
  })),
  clear: vi.fn(async () => {}),
  updateSong: vi.fn(async (_id: string, _updates: unknown, _version?: number) => {}),
  getSongById: vi.fn(async (_id: string) => undefined as unknown),
  updateDurations: vi.fn(async () => {}),
  probeDurations: vi.fn(async (_paths: string[]) => new Map<string, number>()),
  removeStaleSongs: vi.fn(async (_ids: string[]) => 0),
  removeDuplicates: vi.fn(async () => []),
  syncArtistsAndAlbums: vi.fn(async (_songs: unknown[]) => ({ artists: [], albums: [] })),
  validate: vi.fn(async () => ({ ok: true, issues: [] })),
}))

vi.mock('@/services/MusicLibrary', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/MusicLibrary')>()
  class MusicLibrary {
    init = libMocks.init
    addSongs = libMocks.addSongs
    upsertSongs = libMocks.upsertSongs
    getAll = libMocks.getAll
    clear = libMocks.clear
    updateSong = libMocks.updateSong
    getSongById = libMocks.getSongById
    updateDurations = libMocks.updateDurations
    removeStaleSongs = libMocks.removeStaleSongs
    removeDuplicates = libMocks.removeDuplicates
    syncArtistsAndAlbums = libMocks.syncArtistsAndAlbums
    validate = libMocks.validate
    static songsFromPaths = actual.MusicLibrary.songsFromPaths
    static inferSongsFromPaths = actual.MusicLibrary.inferSongsFromPaths
    static probeDurations = libMocks.probeDurations
  }
  return { MusicLibrary, default: MusicLibrary }
})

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

describe('libraryRealtimeSync.test.ts', () => {
  function makeSong(id: string, path: string): Song {
    return {
      id,
      path,
      title: `Title ${id}`,
      artist: 'Artist',
      album: 'Album',
      duration: 100,
      addedAt: Date.now() - 1000,
      updatedAt: Date.now() - 1000,
      version: 1,
    }
  }

  function reset(): void {
    _resetRefreshGuard()
    syncMonitor.reset()
    useLibraryStore.setState({
      songs: new Map(),
      artists: new Map(),
      albums: new Map(),
      folders: new Map(),
      isLoading: false,
      lastScanTime: null,
      error: null,
      scanProgress: null,
      id3Fallback: 0,
      scanResult: null,
    })
    useQueueStore.setState({ items: [], currentIndex: 0, history: [] })
    useAudioStore.setState({ currentSong: null, isPlaying: false })
    libMocks.upsertSongs.mockClear()
    libMocks.removeStaleSongs.mockClear()
  }

  describe('libraryStore 文件变更实时链路', () => {
    beforeEach(() => {
      reset()
    })

    it('removed 事件立即从内存与播放队列移除，并计入 100ms SLA', async () => {
      const song = makeSong('s1', '/music/a.mp3')
      useLibraryStore.setState({ songs: new Map([[song.id, song]]) })
      useQueueStore.setState({ items: [{ song }], currentIndex: 0, history: [] })

      const detectedAt = Date.now() - 30
      const result = await useLibraryStore.getState().handleFsChanged({
        added: [],
        removed: ['/music/a.mp3'],
        changed: [],
        detectedAt,
        emittedAt: Date.now() - 10,
      })

      expect(result.removedCount).toBe(1)
      expect(useLibraryStore.getState().songs.size).toBe(0)
      expect(useQueueStore.getState().items).toHaveLength(0)
      expect(libMocks.removeStaleSongs).toHaveBeenCalledWith(['s1'])

      const metrics = syncMonitor.getMetrics()
      expect(metrics.total).toBe(1)
      expect(metrics.recent[0].domain).toBe('library')
      expect(metrics.recent[0].latencyMs).toBeLessThan(100)
      expect(metrics.recent[0].withinBudget).toBe(true)
    })

    it('added 事件立即写入占位条目，随后异步补全元数据', async () => {
      const detectedAt = Date.now() - 10
      const result = await useLibraryStore.getState().handleFsChanged({
        added: ['/music/Artist - New Song.mp3'],
        removed: [],
        changed: [],
        detectedAt,
        emittedAt: Date.now(),
      })

      expect(result.addedCount).toBe(1)
      const songs = Array.from(useLibraryStore.getState().songs.values())
      expect(songs).toHaveLength(1)
      expect(songs[0].title).toBe('Artist - New Song')
      // 占位条目初始 duration=0，由后台异步探测补全
      expect(songs[0].duration).toBe(0)

      // 结构同步立即完成（SLA 计入），ID3 解析与落库在后台旁路执行
      const metrics = syncMonitor.getMetrics()
      expect(metrics.total).toBe(1)
      expect(metrics.recent[0].withinBudget).toBe(true)
      await vi.waitFor(() => expect(libMocks.upsertSongs).toHaveBeenCalled())
    })

    it('changed 事件标记 enrich，不计入 100ms 结构同步 SLA', async () => {
      const song = makeSong('s1', '/music/a.mp3')
      useLibraryStore.setState({ songs: new Map([[song.id, song]]) })

      await useLibraryStore.getState().handleFsChanged({
        added: [],
        removed: [],
        changed: ['/music/a.mp3'],
        detectedAt: Date.now() - 10,
        emittedAt: Date.now(),
      })

      const metrics = syncMonitor.getMetrics()
      // 结构同步采样为 0；背景 enrich 完成后最近一条为 enrich，且不计入预算
      expect(metrics.total).toBe(0)
      await vi.waitFor(() => expect(syncMonitor.getMetrics().recent[0]?.kind).toBe('enrich'))
      const after = syncMonitor.getMetrics()
      expect(after.total).toBe(0)
      expect(after.recent[0].countsTowardBudget).toBe(false)
    })

    it('非音频扩展名不会生成占位歌曲', async () => {
      const result = await useLibraryStore.getState().handleFsChanged({
        added: ['/music/cover.jpg', '/music/readme.txt'],
        removed: [],
        changed: [],
        detectedAt: Date.now(),
        emittedAt: Date.now(),
      })
      expect(result.addedCount).toBe(0)
      expect(useLibraryStore.getState().songs.size).toBe(0)
    })
  })
})

describe('playlistStoreRealtime.test.ts', () => {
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
})
