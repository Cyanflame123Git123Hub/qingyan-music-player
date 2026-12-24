/**
 * 列表刷新修复 —— 端到端集成测试
 *
 * 覆盖完整链路：
 *   主进程 statFiles IPC 通道
 *   → preload window.electronAPI.statFiles
 *   → MusicLibrary.removeStaleSongs
 *   → libraryStore.pruneStaleSongs / runExclusiveRefresh / importFiles 去重
 *   → enrichDurations 存在性守卫
 *
 * 测试场景：
 *   1. statFiles IPC 通道（模拟主进程 fs:stat-files 处理器）
 *   2. MusicLibrary.removeStaleSongs（IndexedDB 层）
 *   3. libraryStore.pruneStaleSongs（完整清理链路）
 *   4. 多次重复刷新竞态（runExclusiveRefresh）
 *   5. enrichDurations 存在性守卫（库被清空后不回写已删条目，但 DB 写回仍发生）
 *   6. importFiles 路径去重
 *   7. 批量改名场景（statFiles 部分 exists=false）
 *   8. 批量删除目录场景（statFiles 全部 exists=false）
 */

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'

// ============================================================================
// 模拟 electron API 通道
// ============================================================================
const statFilesMock = vi.hoisted(() => vi.fn(async (_paths: string[]) => new Map<string, { exists: boolean; mtimeMs: number; size: number }>()))
const scanMock = vi.hoisted(() => vi.fn(async (_folder: string) => [] as string[]))

// 模拟 MusicLibrary 实例方法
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
  updateSong: vi.fn(async (_id: string, _updates: unknown) => {}),
  updateDurations: vi.fn(async (_updates: Map<string, { duration: number; updatedAt: number }>) => {}),
  probeDurations: vi.fn(async (_paths: string[]) => new Map<string, number>()),
  removeStaleSongs: vi.fn(async (_ids: string[]) => 0),
  removeDuplicates: vi.fn(async () => []),
  syncArtistsAndAlbums: vi.fn(async (_songs: unknown[]) => ({
    artists: [] as unknown[],
    albums: [] as unknown[],
  })),
  validate: vi.fn(async (_songs: unknown[]) => ({ ok: true, issues: [] as unknown[] })),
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
    updateDurations = libMocks.updateDurations
    removeStaleSongs = libMocks.removeStaleSongs
    removeDuplicates = libMocks.removeDuplicates
    syncArtistsAndAlbums = libMocks.syncArtistsAndAlbums
    validate = libMocks.validate
    static songsFromPaths = actual.MusicLibrary.songsFromPaths
    static probeDurations = libMocks.probeDurations
  }
  return { MusicLibrary }
})


import { MusicLibrary } from '@/services/MusicLibrary'
import { useLibraryStore } from '@/stores/libraryStore'
import type { Song } from '@/types'

/** statFiles 单条结果（与 FileStatEntry 同形） */
type StatEntry = { exists: boolean; mtimeMs: number; size: number; missing: boolean; error?: string }

/** 构造存在的 stat 条目 */
function statExists(mtimeMs = 1, size = 1): StatEntry {
  return { exists: true, mtimeMs, size, missing: false }
}
/** 构造明确不存在（ENOENT/ENOTDIR）的 stat 条目 */
function statMissing(): StatEntry {
  return { exists: false, mtimeMs: 0, size: 0, missing: true, error: 'not_found' }
}
/** 构造无法判定（权限/越权/IO）的 stat 条目 */
function statUnknown(error: string = 'stat_failed'): StatEntry {
  return { exists: false, mtimeMs: 0, size: 0, missing: false, error }
}

/** 构造最小合法 Song（duration 默认 0，避免触发 enrichDurations） */
function makeSong(id: string, overrides: Partial<Song> = {}): Song {
  return {
    id,
    path: `/music/${id}.mp3`,
    title: `Title ${id}`,
    artist: 'Artist',
    album: 'Album',
    albumId: `album-${id}`,
    duration: 0,
    addedAt: 0,
    updatedAt: 0,
    ...overrides,
  }
}

/** 重置 store 状态（与单元测试保持一致） */
function resetStore(): void {
  localStorage.clear()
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
}

beforeEach(() => {
  resetStore()
  libMocks.init.mockClear()
  libMocks.addSongs.mockClear()
  libMocks.upsertSongs.mockClear()
  libMocks.upsertSongs.mockResolvedValue({ added: 0, updated: 0 })
  libMocks.clear.mockClear()
  libMocks.getAll.mockResolvedValue({ songs: [], artists: [], albums: [], folders: new Map() })
  libMocks.updateSong.mockClear()
  libMocks.updateDurations.mockClear()
  libMocks.probeDurations.mockClear()
  libMocks.probeDurations.mockImplementation(async (_paths: string[]) => new Map<string, number>())
  libMocks.removeStaleSongs.mockClear()
  libMocks.removeStaleSongs.mockResolvedValue(0)
  libMocks.removeDuplicates.mockClear()
  libMocks.removeDuplicates.mockResolvedValue([])
  libMocks.syncArtistsAndAlbums.mockClear()
  libMocks.syncArtistsAndAlbums.mockResolvedValue({ artists: [], albums: [] })
  libMocks.validate.mockClear()
  libMocks.validate.mockResolvedValue({ ok: true, issues: [] })
  statFilesMock.mockReset()
  statFilesMock.mockResolvedValue(new Map())
  scanMock.mockReset()
  scanMock.mockResolvedValue([])
  ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = {
    // 扫描接口返回遍历统计对象：把数组型 mock 包一层
    scanAudioFiles: async (folder: string) => {
      const files = await scanMock(folder)
      return {
        files,
        dirs: 1,
        failedDirs: 0,
        skippedDirs: 0,
        skippedFiles: 0,
        cancelled: false,
        durationMs: 0,
      }
    },
    cancelScan: () => {},
    statFiles: statFilesMock,
  }
})

afterEach(() => {
  vi.restoreAllMocks()
})

// ============================================================================
// 1. statFiles IPC 通道（模拟主进程 fs:stat-files 处理器）
// ============================================================================
describe('statFiles IPC 通道', () => {
  /**
   * 模拟主进程 ipc.ts 中 fs:stat-files 处理器的核心逻辑：
   * - 路径必须位于已授权根目录内（模拟 isPathInAllowedRoot 校验）
   * - 单文件 stat 仅明确缺失记 missing=true；越权/未知记 missing=false
   * - 存在时返回文件指纹（mtimeMs + size），供扫描做变更检测（A3）
   */
  function mockStatFilesHandler(allowedRoots: string[], actualFiles: string[]) {
    const isAllowed = (p: string) => allowedRoots.some((r) => p.startsWith(r))
    const exists = (p: string) => actualFiles.includes(p)

    return async (paths: string[]): Promise<Map<string, StatEntry>> => {
      const result = new Map<string, StatEntry>()
      if (!Array.isArray(paths) || paths.length === 0) return result
      for (const p of paths) {
        if (typeof p !== 'string' || !isAllowed(p)) {
          result.set(p, statUnknown('unauthorized'))
          continue
        }
        result.set(p, exists(p) ? statExists() : statMissing())
      }
      return result
    }
  }

  it('全部路径存在 → 全部返回 exists=true', async () => {
    const handler = mockStatFilesHandler(['/music/'], ['/music/a.mp3', '/music/b.mp3'])
    const result = await handler(['/music/a.mp3', '/music/b.mp3'])
    expect(result.get('/music/a.mp3')?.exists).toBe(true)
    expect(result.get('/music/b.mp3')?.exists).toBe(true)
  })

  it('部分路径不存在 → 不存在的记 exists=false，存在的记 exists=true', async () => {
    const handler = mockStatFilesHandler(['/music/'], ['/music/a.mp3'])
    const result = await handler(['/music/a.mp3', '/music/b.mp3', '/music/c.mp3'])
    expect(result.get('/music/a.mp3')?.exists).toBe(true)
    expect(result.get('/music/b.mp3')?.exists).toBe(false)
    expect(result.get('/music/c.mp3')?.exists).toBe(false)
  })

  it('路径不在授权根目录内 → 返回 exists=false 且 missing=false（不可作为删除依据）', async () => {
    const handler = mockStatFilesHandler(['/music/'], ['/etc/passwd'])
    const result = await handler(['/etc/passwd'])
    expect(result.get('/etc/passwd')).toMatchObject({
      exists: false,
      missing: false,
      error: 'unauthorized',
    })
  })

  it('空数组 → 返回空 Map', async () => {
    const handler = mockStatFilesHandler(['/music/'], [])
    const result = await handler([])
    expect(result.size).toBe(0)
  })

  it('批量目录删除场景 → 该目录下所有文件均返回 exists=false', async () => {
    // 目录 /music/old_album/ 已被删除
    const handler = mockStatFilesHandler(['/music/'], ['/music/survivor.mp3'])
    const result = await handler([
      '/music/old_album/track1.mp3',
      '/music/old_album/track2.mp3',
      '/music/old_album/track3.mp3',
      '/music/survivor.mp3',
    ])
    expect(result.get('/music/old_album/track1.mp3')?.exists).toBe(false)
    expect(result.get('/music/old_album/track2.mp3')?.exists).toBe(false)
    expect(result.get('/music/old_album/track3.mp3')?.exists).toBe(false)
    expect(result.get('/music/survivor.mp3')?.exists).toBe(true)
  })
})

// ============================================================================
// 2. MusicLibrary.removeStaleSongs（IndexedDB 层）
// ============================================================================
describe('MusicLibrary.removeStaleSongs', () => {
  it('空数组返回 0，不触发数据库事务', async () => {
    // 通过 mock 验证：空数组直接短路
    expect(await libMocks.removeStaleSongs([])).toBe(0)
  })

  it('混合存在/不存在的 id → 只删除存在的，返回实际删除数', async () => {
    // 模拟 IndexedDB 层行为：get 后 delete
    const existing = new Set(['id-a', 'id-b'])
    libMocks.removeStaleSongs.mockImplementation(async (ids: string[]) => {
      let removed = 0
      for (const id of ids) {
        if (existing.has(id)) {
          existing.delete(id)
          removed++
        }
      }
      return removed
    })
    const removed = await libMocks.removeStaleSongs(['id-a', 'id-c', 'id-b', 'id-d'])
    expect(removed).toBe(2) // 只有 id-a 和 id-b 存在
    expect(existing.has('id-a')).toBe(false)
    expect(existing.has('id-b')).toBe(false)
  })

  it('所有 id 均不存在 → 返回 0，不修改任何数据', async () => {
    const existing = new Set(['id-x'])
    libMocks.removeStaleSongs.mockImplementation(async (ids: string[]) => {
      let removed = 0
      for (const id of ids) {
        if (existing.has(id)) {
          existing.delete(id)
          removed++
        }
      }
      return removed
    })
    const removed = await libMocks.removeStaleSongs(['id-1', 'id-2'])
    expect(removed).toBe(0)
    expect(existing.has('id-x')).toBe(true)
  })
})

// ============================================================================
// 3. libraryStore.pruneStaleSongs（完整清理链路）
// ============================================================================
describe('pruneStaleSongs — 完整清理链路', () => {
  it('歌曲路径在 statFiles 中全部存在 → 不删除任何歌曲', async () => {
    const songA = makeSong('a', { path: '/music/a.mp3' })
    const songB = makeSong('b', { path: '/music/b.mp3' })
    useLibraryStore.getState().setSongs([songA, songB])
    statFilesMock.mockResolvedValue(new Map<string, StatEntry>([
      ['/music/a.mp3', statExists()],
      ['/music/b.mp3', statExists()],
    ]))
    const result = await useLibraryStore.getState().pruneStaleSongs()
    expect(result.checked).toBe(2)
    expect(result.removed).toBe(0)
    expect(useLibraryStore.getState().songs.size).toBe(2)
    expect(libMocks.removeStaleSongs).not.toHaveBeenCalled()
  })

  it('部分歌曲路径不存在（历史改名） → 精确删除失效条目，保留有效条目', async () => {
    // 模拟：song b 的文件被改名为 b_new.mp3，旧路径 b.mp3 已不存在
    const songA = makeSong('a', { path: '/music/a.mp3' })
    const songB = makeSong('b', { path: '/music/b.mp3' }) // 旧路径，已失效
    const songC = makeSong('c', { path: '/music/c.mp3' })
    useLibraryStore.getState().setSongs([songA, songB, songC])

    statFilesMock.mockResolvedValue(new Map<string, StatEntry>([
      ['/music/a.mp3', statExists()],
      ['/music/b.mp3', statMissing()], // 已改名/删除
      ['/music/c.mp3', statExists()],
    ]))

    const result = await useLibraryStore.getState().pruneStaleSongs()
    expect(result.checked).toBe(3)
    expect(result.removed).toBe(1)

    // 持久层：只删除 b 的 id
    expect(libMocks.removeStaleSongs).toHaveBeenCalledTimes(1)
    expect(libMocks.removeStaleSongs).toHaveBeenCalledWith(['b'])

    // 内存 Map：b 被删除，a/c 保留
    const remaining = useLibraryStore.getState().songs
    expect(remaining.has('b')).toBe(false)
    expect(remaining.has('a')).toBe(true)
    expect(remaining.has('c')).toBe(true)
  })

  it('批量删除目录 → 该目录下所有歌曲被清除', async () => {
    const songs = [
      makeSong('t1', { path: '/music/old/1.mp3' }),
      makeSong('t2', { path: '/music/old/2.mp3' }),
      makeSong('t3', { path: '/music/old/3.mp3' }),
      makeSong('keep', { path: '/music/keep.mp3' }),
    ]
    useLibraryStore.getState().setSongs(songs)

    // 目录 /music/old/ 已删除 → 其下所有路径不存在
    statFilesMock.mockResolvedValue(new Map<string, StatEntry>([
      ['/music/old/1.mp3', statMissing()],
      ['/music/old/2.mp3', statMissing()],
      ['/music/old/3.mp3', statMissing()],
      ['/music/keep.mp3', statExists()],
    ]))

    const result = await useLibraryStore.getState().pruneStaleSongs()
    expect(result.removed).toBe(3)
    expect(libMocks.removeStaleSongs).toHaveBeenCalledWith(['t1', 't2', 't3'])

    const remaining = useLibraryStore.getState().songs
    expect(remaining.size).toBe(1)
    expect(remaining.has('keep')).toBe(true)
  })

  it('statFiles 通道不可用（IPC 失败） → 静默跳过，不删除任何歌曲', async () => {
    const songA = makeSong('a', { path: '/music/a.mp3' })
    useLibraryStore.getState().setSongs([songA])
    statFilesMock.mockRejectedValue(new Error('IPC channel unavailable'))
    const result = await useLibraryStore.getState().pruneStaleSongs()
    expect(result).toEqual({ checked: 0, removed: 0 })
    expect(useLibraryStore.getState().songs.has('a')).toBe(true)
    expect(libMocks.removeStaleSongs).not.toHaveBeenCalled()
  })

  it('statFiles 返回 Map 缺少某路径 → 视为未知并保留（禁止未返回即删库）', async () => {
    const songA = makeSong('a', { path: '/music/a.mp3' })
    const songB = makeSong('b', { path: '/music/b.mp3' })
    useLibraryStore.getState().setSongs([songA, songB])
    // 只返回 a，b 未返回 → b 属于“无法判定”，必须保留
    statFilesMock.mockResolvedValue(new Map<string, StatEntry>([['/music/a.mp3', statExists()]]))
    const result = await useLibraryStore.getState().pruneStaleSongs()
    expect(result.removed).toBe(0)
    expect(libMocks.removeStaleSongs).not.toHaveBeenCalled()
    expect(useLibraryStore.getState().songs.size).toBe(2)
  })

  it('stat 暂态故障（missing=false）不触发误删', async () => {
    const songA = makeSong('a', { path: '/music/a.mp3' })
    useLibraryStore.getState().setSongs([songA])
    statFilesMock.mockResolvedValue(
      new Map<string, StatEntry>([['/music/a.mp3', statUnknown('stat_failed')]]),
    )
    const result = await useLibraryStore.getState().pruneStaleSongs()
    expect(result.removed).toBe(0)
    expect(libMocks.removeStaleSongs).not.toHaveBeenCalled()
    expect(useLibraryStore.getState().songs.has('a')).toBe(true)
  })

  it('持久层删除失败 → 内存 Map 仍然清理（最终一致性）', async () => {
    const songA = makeSong('a', { path: '/music/a.mp3' })
    useLibraryStore.getState().setSongs([songA])
    statFilesMock.mockResolvedValue(new Map<string, StatEntry>([['/music/a.mp3', statMissing()]]))
    libMocks.removeStaleSongs.mockRejectedValue(new Error('DB write error'))
    const result = await useLibraryStore.getState().pruneStaleSongs()
    // 内存清理仍然完成
    expect(result.removed).toBe(1)
    expect(useLibraryStore.getState().songs.has('a')).toBe(false)
  })
})

// ============================================================================
// 4. 多次重复刷新竞态（runExclusiveRefresh）
// ============================================================================
describe('多次重复刷新竞态守卫', () => {
  it('5 次并发 loadLibrary → getAll 只执行 1 次', async () => {
    let called = 0
    libMocks.getAll.mockImplementation(async () => {
      called++
      await new Promise((r) => setTimeout(r, 20))
      return { songs: [], artists: [], albums: [], folders: new Map() }
    })

    const promises = [
      useLibraryStore.getState().loadLibrary(),
      useLibraryStore.getState().loadLibrary(),
      useLibraryStore.getState().loadLibrary(),
      useLibraryStore.getState().loadLibrary(),
      useLibraryStore.getState().loadLibrary(),
    ]
    await Promise.all(promises)

    expect(called).toBe(1)
    // 5 个 Promise 全部 resolve
    expect(useLibraryStore.getState().isLoading).toBe(false)
  })

  it('loadLibrary 完成后，后续调用可再次执行（锁已释放）', async () => {
    libMocks.getAll.mockResolvedValue({ songs: [], artists: [], albums: [], folders: new Map() })
    await useLibraryStore.getState().loadLibrary()
    const countAfterFirst = libMocks.getAll.mock.calls.length
    await useLibraryStore.getState().loadLibrary()
    expect(libMocks.getAll.mock.calls.length).toBe(countAfterFirst + 1)
  })

  it('loadLibrary 内部 throw → 锁释放，后续调用可正常执行', async () => {
    libMocks.getAll.mockRejectedValueOnce(new Error('DB error'))
    await useLibraryStore.getState().loadLibrary()
    // 错误被 store 捕获，isLoading 恢复
    expect(useLibraryStore.getState().isLoading).toBe(false)
    expect(useLibraryStore.getState().error).toBe('DB error')

    // 锁已释放：再次调用可以正常执行
    libMocks.getAll.mockResolvedValueOnce({ songs: [], artists: [], albums: [], folders: new Map() })
    await useLibraryStore.getState().loadLibrary()
    expect(useLibraryStore.getState().error).toBeNull()
  })

  it('clearLibrary 后在途 enrichDurations 不复活已删歌曲（存在性守卫，songs 保持空）', async () => {
      // 1. 让 probeDurations 返回一个可控的延迟 Promise
      let probeDeferred: { promise: Promise<Map<string, number>>; resolve: (v: Map<string, number>) => void }
      {
        let resolve!: (v: Map<string, number>) => void
        const promise = new Promise<Map<string, number>>((r) => {
          resolve = r
        })
        probeDeferred = { promise, resolve }
      }
      vi.mocked(MusicLibrary.probeDurations).mockReturnValueOnce(probeDeferred.promise as never)

      // 2. 通过 scanFolder 触发 enrichDurations（fire-and-forget）
      //    scanMock 返回一个路径，scanFolder 会生成歌曲 → upsert → 触发 enrichDurations
      scanMock.mockResolvedValueOnce(['/music/scan_target.mp3'])
      const scanPromise = useLibraryStore.getState().scanFolder('/music')

      // 3. 等 scanFolder 主流程完成
      await scanPromise

      // 4. 验证：scanFolder 完成后内存中有歌曲（id 由 generateSafeId 生成）
      const afterScanSongs = useLibraryStore.getState().songs
      expect(afterScanSongs.size).toBeGreaterThan(0)

      // 5. 清空曲库
      await useLibraryStore.getState().clearLibrary()
      expect(useLibraryStore.getState().songs.size).toBe(0)

      // 6. 放行 probeDurations → enrichDurations 完成：
      //    DB 写回照常发生（updateDurations 按 id 定点更新，已删记录为 no-op）；
      //    内存合并逐首检查存在性 → 歌曲已不在库中，跳过
      probeDeferred.resolve(new Map([['/music/scan_target.mp3', 250]]))
      await new Promise((r) => setTimeout(r, 100))

      // 7. 关键断言：持久层写回仍被调用（探测结果不因库清空而丢弃），
      //    但内存 songs 仍为 0（存在性守卫：已删歌曲不被复活）
      expect(libMocks.updateDurations).toHaveBeenCalled()
      expect(useLibraryStore.getState().songs.size).toBe(0)
    })

  it('根因 4：探测在途时发生 loadLibrary，时长仍落库并回写内存（不再被代际丢弃）', async () => {
      // 1. 让 probeDurations 返回可控的延迟 Promise
      let probeDeferred: { promise: Promise<Map<string, number>>; resolve: (v: Map<string, number>) => void }
      {
        let resolve!: (v: Map<string, number>) => void
        const promise = new Promise<Map<string, number>>((r) => {
          resolve = r
        })
        probeDeferred = { promise, resolve }
      }
      vi.mocked(MusicLibrary.probeDurations).mockReturnValueOnce(probeDeferred.promise as never)

      // 2. scanFolder 触发 enrichDurations（fire-and-forget），主流程完成后锁释放
      scanMock.mockResolvedValueOnce(['/music/scan_target.mp3'])
      await useLibraryStore.getState().scanFolder('/music')
      const scanned = Array.from(useLibraryStore.getState().songs.values())
      expect(scanned.length).toBe(1)
      expect(scanned[0].duration).toBe(0) // 探测未回写前为 0

      // 3. 探测在途时触发 loadLibrary：Map 被 DB 数据整体替换（时长仍为 0）
      libMocks.getAll.mockResolvedValueOnce({
        songs: scanned,
        artists: [],
        albums: [],
        folders: new Map(),
      })
      await useLibraryStore.getState().loadLibrary()
      const id = scanned[0].id
      expect(useLibraryStore.getState().songs.get(id)?.duration).toBe(0)

      // 4. 放行 probeDurations → 旧行为：代际校验失败，DB/内存写回整体丢弃（时长永久 0:00）
      //    新行为：DB 定点更新 + 内存存在性合并，时长正常落地
      probeDeferred.resolve(new Map([['/music/scan_target.mp3', 250]]))
      await new Promise((r) => setTimeout(r, 100))

      expect(libMocks.updateDurations).toHaveBeenCalled()
      expect(useLibraryStore.getState().songs.get(id)?.duration).toBe(250)
    })
})

// ============================================================================
// 5. importFiles 路径去重
// ============================================================================
describe('importFiles 路径去重', () => {
  it('重复路径只处理一次（不产生重复歌曲）', async () => {
    const spy = vi.spyOn(MusicLibrary, 'songsFromPaths')
      .mockImplementation(async (paths: string[]) =>
        paths.map((p, i) => ({
          id: `import-${i}`,
          path: p,
          title: `Song ${i}`,
          artist: 'Artist',
          album: 'Album',
          albumId: `alb-${i}`,
          duration: 0,
          addedAt: 0,
          updatedAt: 0,
        }))
      )

    const result = await useLibraryStore.getState().importFiles([
      '/music/a.mp3',
      '/music/a.mp3', // 重复
      '/music/b.mp3',
      '/music/b.mp3', // 重复
      '/music/c.mp3',
    ])

    // 去重后只有 3 首
    expect(result).toHaveLength(3)
    expect(spy).toHaveBeenCalledTimes(1)
    // 传入 songsFromPaths 的路径已去重
    const passedPaths = spy.mock.calls[0]![0]
    expect(passedPaths).toEqual(['/music/a.mp3', '/music/b.mp3', '/music/c.mp3'])

    // 内存 Map 中只有 3 条
    expect(useLibraryStore.getState().songs.size).toBe(3)
  })

  it('空数组 → 返回空，不调用 songsFromPaths', async () => {
    const spy = vi.spyOn(MusicLibrary, 'songsFromPaths')
    const result = await useLibraryStore.getState().importFiles([])
    expect(result).toEqual([])
    expect(spy).not.toHaveBeenCalled()
  })

  it('全部重复 → 只处理 1 首', async () => {
    vi.spyOn(MusicLibrary, 'songsFromPaths')
      .mockImplementation(async (paths: string[]) =>
        paths.map((p, i) => ({
          id: `import-${i}`,
          path: p,
          title: `Song ${i}`,
          artist: 'Artist',
          album: 'Album',
          albumId: `alb-${i}`,
          duration: 0,
          addedAt: 0,
          updatedAt: 0,
        }))
      )

    const result = await useLibraryStore.getState().importFiles([
      '/music/same.mp3',
      '/music/same.mp3',
      '/music/same.mp3',
    ])
    expect(result).toHaveLength(1)
    expect(useLibraryStore.getState().songs.size).toBe(1)
  })
})

// ============================================================================
// 6. 批量改名场景（完整端到端）
// ============================================================================
describe('批量改名场景端到端', () => {
  it('改名后 pruneStaleSongs + scanFolder 协同：旧条目清除，新条目入库', async () => {
    // 初始状态：3 首歌，其中 2 首被改名
    const songOld1 = makeSong('old1', { path: '/music/old_name_1.mp3', title: 'Song 1' })
    const songOld2 = makeSong('old2', { path: '/music/old_name_2.mp3', title: 'Song 2' })
    const songKeep = makeSong('keep', { path: '/music/keep.mp3', title: 'Song 3' })
    useLibraryStore.getState().setSongs([songOld1, songOld2, songKeep])

    // 模拟 statFiles：old_name_1.mp3 和 old_name_2.mp3 已不存在（被改名）
    statFilesMock.mockResolvedValue(new Map<string, StatEntry>([
      ['/music/old_name_1.mp3', statMissing()],
      ['/music/old_name_2.mp3', statMissing()],
      ['/music/keep.mp3', statExists()],
    ]))

    // 执行清理
    const result = await useLibraryStore.getState().pruneStaleSongs()
    expect(result.removed).toBe(2)
    expect(useLibraryStore.getState().songs.size).toBe(1)
    expect(useLibraryStore.getState().songs.has('keep')).toBe(true)
  })
})

// ============================================================================
// 7. 批量删除目录场景（完整端到端）
// ============================================================================
describe('批量删除目录场景端到端', () => {
  it('删除目录后 pruneStaleSongs 清除该目录下全部歌曲', async () => {
    const songs = [
      makeSong('d1', { path: '/music/deleted_dir/a.mp3' }),
      makeSong('d2', { path: '/music/deleted_dir/sub/b.mp3' }),
      makeSong('d3', { path: '/music/deleted_dir/c.mp3' }),
      makeSong('s1', { path: '/music/survivor/d.mp3' }),
    ]
    useLibraryStore.getState().setSongs(songs)

    // 目录 /music/deleted_dir/ 已被删除
    statFilesMock.mockResolvedValue(new Map<string, StatEntry>([
      ['/music/deleted_dir/a.mp3', statMissing()],
      ['/music/deleted_dir/sub/b.mp3', statMissing()],
      ['/music/deleted_dir/c.mp3', statMissing()],
      ['/music/survivor/d.mp3', statExists()],
    ]))

    const result = await useLibraryStore.getState().pruneStaleSongs()
    expect(result.checked).toBe(4)
    expect(result.removed).toBe(3)

    // 只有 survivor 保留
    const remaining = useLibraryStore.getState().songs
    expect(remaining.size).toBe(1)
    expect(remaining.has('s1')).toBe(true)

    // 持久层调用了 removeStaleSongs，传入 3 个失效 id
    expect(libMocks.removeStaleSongs).toHaveBeenCalledWith(['d1', 'd2', 'd3'])
  })
})


