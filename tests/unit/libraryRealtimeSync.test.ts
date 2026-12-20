/**
 * 音乐库文件变更的 100ms 实时链路：
 * - removed：内存 / 队列立即收敛，遥测计入 SLA
 * - added：占位条目立即出现，ID3 补全异步进行
 * - changed：元数据补全标记 enrich，不计入结构同步 SLA
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { Song } from '@/types'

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

import { useLibraryStore, _resetRefreshGuard } from '@/stores/libraryStore'
import { useQueueStore } from '@/stores/queueStore'
import { useAudioStore } from '@/stores/audioStore'
import { syncMonitor } from '@/services/governance/realtime'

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
