/**
 * useLibraryStore 单元测试
 *
 * 通过 vi.mock 局部替身 MusicLibrary（保留真实的 songsFromPaths 静态方法），
 * 避免依赖 IndexedDB / Dexie。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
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
/** 构造无法判定（权限/I/O/越权等暂态故障）的 stat 条目 */
function statUnknown(): StatEntry {
  return { exists: false, mtimeMs: 0, size: 0, missing: false, error: 'stat_failed' }
}

// 模拟 MusicLibrary 实例方法（持久化层），并保留纯静态方法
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
  /** T17：探测缺失时的容器头兜底（默认空 Map，避免测试真实读盘） */
  estimateHeaderDurations: vi.fn(async (_paths: string[]) => new Map<string, number>()),
  removeStaleSongs: vi.fn(async (_ids: string[]) => 0),
  removeDuplicates: vi.fn(async (): Promise<unknown[]> => []),
  removeAllInfringementReportsBySong: vi.fn(async (_songId: string) => 0),
  syncArtistsAndAlbums: vi.fn(async (_songs: unknown[]) => ({
    artists: [] as unknown[],
    albums: [] as unknown[],
  })),
  validate: vi.fn(async (_songs: unknown[]) => ({ ok: true, issues: [] as unknown[] })),
}))

// 模拟主进程扫描接口
const scanMock = vi.hoisted(() => vi.fn(async (_folder: string) => [] as string[]))
// 模拟主进程批量存在性检查接口
const statFilesMock = vi.hoisted(() => vi.fn(async (_paths: string[]) => new Map<string, { exists: boolean; mtimeMs: number; size: number }>()))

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
    removeAllInfringementReportsBySong = libMocks.removeAllInfringementReportsBySong
    syncArtistsAndAlbums = libMocks.syncArtistsAndAlbums
    validate = libMocks.validate
    static songsFromPaths = actual.MusicLibrary.songsFromPaths
    static probeDurations = libMocks.probeDurations
    static estimateHeaderDurations = libMocks.estimateHeaderDurations
  }
  // ...actual：保留 generateSearchKey 等模块级工具导出（store 会直接 import 使用），
  // 仅用上面的类替换持久化层实例/静态方法
  return { ...actual, MusicLibrary }
})

import { useLibraryStore, _resetRefreshGuard, compareSongsByTitle, selectSortedSongs } from '@/stores/libraryStore'

describe('compareSongsByTitle（曲库稳定展示序）', () => {
  /** 快速构造 Song（仅需 title/path 参与比较） */
  const song = (title: string, path: string): Song =>
    ({ id: path, title, path } as unknown as Song)

  it('乱序输入按标题升序输出（哈希主键序不可直接展示）', () => {
    const input = [song('c-曲', '/x/c.mp3'), song('a-曲', '/x/a.mp3'), song('b-曲', '/x/b.mp3')]
    const sorted = [...input].sort(compareSongsByTitle)
    expect(sorted.map((s) => s.title)).toEqual(['a-曲', 'b-曲', 'c-曲'])
  })

  it('同题歌曲按路径去歧义，保证全序确定', () => {
    const input = [song('同名', '/b/track.mp3'), song('同名', '/a/track.mp3')]
    const sorted = [...input].sort(compareSongsByTitle)
    expect(sorted.map((s) => s.path)).toEqual(['/a/track.mp3', '/b/track.mp3'])
  })
})

describe('selectSortedSongs（增量排序，扫描期不再全库重排）', () => {
  /** 构造曲库 Map：id 即路径 */
  const buildMap = (count: number, prefix = 's'): Map<string, Song> => {
    const map = new Map<string, Song>()
    for (let i = 0; i < count; i++) {
      // 打乱标题序，避免「本来就是有序的」让排序退化成平凡场景
      const title = `${prefix}-${String((i * 7919) % count).padStart(6, '0')}`
      const path = `/music/${prefix}-${i}.mp3`
      map.set(path, { id: path, title, path } as unknown as Song)
    }
    return map
  }

  it('首次调用等价于全量排序', () => {
    const map = buildMap(500, 'first')
    const expected = Array.from(map.values()).sort(compareSongsByTitle)
    expect(selectSortedSongs(map).map((s) => s.id)).toEqual(expected.map((s) => s.id))
  })

  it('同一个 Map 复用缓存数组（不重复排序）', () => {
    const map = buildMap(100, 'cache')
    const a = selectSortedSongs(map)
    const b = selectSortedSongs(map)
    expect(b).toBe(a)
  })

  it('增量追加一批新歌后仍与全量排序完全一致，且比较次数远低于全量', () => {
    const base = buildMap(20000, 'base')
    selectSortedSongs(base) // 建立缓存（模拟扫描已入库 2 万首）

    // 模拟一批 120 首新歌（扫描每次合并刷新的规模）
    const next = new Map(base)
    for (let i = 0; i < 120; i++) {
      const path = `/music/new-${i}.mp3`
      next.set(path, { id: path, title: `new-${String((i * 37) % 120).padStart(3, '0')}`, path } as unknown as Song)
    }

    const spy = vi.spyOn(String.prototype, 'localeCompare')
    let actual: Song[]
    try {
      actual = selectSortedSongs(next)
    } finally {
      spy.mockRestore()
    }
    const incrementalCalls = spy.mock.calls.length

    const expected = Array.from(next.values()).sort(compareSongsByTitle)
    expect(actual.map((s) => s.id)).toEqual(expected.map((s) => s.id))

    // 全量排序 2 万首约 n·log2(n) ≈ 28 万次比较；增量应只重定位 120 首（≈ 1800 次）
    expect(incrementalCalls).toBeLessThan(20000)
  })

  it('条目被替换（同 id 新对象）时重新定位，结果仍正确', () => {
    const map = buildMap(50, 'rep')
    selectSortedSongs(map)
    const target = [...map.values()][0]
    const next = new Map(map)
    next.set(target.id, { ...target, title: 'zzz-改过的标题' } as Song)
    const actual = selectSortedSongs(next)
    const expected = Array.from(next.values()).sort(compareSongsByTitle)
    expect(actual.map((s) => s.id)).toEqual(expected.map((s) => s.id))
  })

  it('删除条目后结果不含被删歌曲', () => {
    const map = buildMap(30, 'del')
    selectSortedSongs(map)
    const removed = [...map.values()][0]
    const next = new Map(map)
    next.delete(removed.id)
    const actual = selectSortedSongs(next)
    expect(actual.some((s) => s.id === removed.id)).toBe(false)
    expect(actual).toHaveLength(29)
    const expected = Array.from(next.values()).sort(compareSongsByTitle)
    expect(actual.map((s) => s.id)).toEqual(expected.map((s) => s.id))
  })
})
import { useQueueStore } from '@/stores/queueStore'
import { useAudioStore } from '@/stores/audioStore'
import { useArtistCenterStore } from '@/stores/artistCenterStore'
import { MusicLibrary } from '@/services/MusicLibrary'

/** 构造歌曲 */
function makeSong(id: string, overrides: Partial<Song> = {}): Song {
  return {
    id,
    path: `/music/${id}.mp3`,
    title: `Title ${id}`,
    artist: `Artist${id}`,
    album: `Album${id}`,
    albumId: `alb-${id}`,
    duration: 100,
    addedAt: 0,
    updatedAt: 0,
    ...overrides,
  }
}

/** 重置 store 状态 */
function resetStore(): void {
  localStorage.clear()
  _resetRefreshGuard()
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
  useQueueStore.setState({
    items: [],
    currentIndex: 0,
    history: [],
    interrupt: [],
    activeInterrupt: null,
  })
  useAudioStore.setState({ currentSong: null, isPlaying: false })
}

describe('useLibraryStore', () => {
  beforeEach(() => {
    resetStore()
    libMocks.init.mockClear()
    libMocks.addSongs.mockClear()
    libMocks.upsertSongs.mockClear()
    libMocks.upsertSongs.mockResolvedValue({ added: 0, updated: 0 })
    libMocks.clear.mockClear()
    libMocks.getAll.mockClear()
    libMocks.getAll.mockResolvedValue({ songs: [], artists: [], albums: [], folders: new Map() })
    libMocks.updateSong.mockClear()
    libMocks.updateDurations.mockClear()
    libMocks.probeDurations.mockClear()
    libMocks.probeDurations.mockImplementation(async (_paths: string[]) => new Map<string, number>())
    libMocks.removeStaleSongs.mockClear()
    libMocks.removeStaleSongs.mockResolvedValue(0)
    libMocks.removeDuplicates.mockClear()
    libMocks.removeDuplicates.mockResolvedValue([])
    libMocks.removeAllInfringementReportsBySong.mockClear()
    libMocks.syncArtistsAndAlbums.mockClear()
    libMocks.syncArtistsAndAlbums.mockResolvedValue({ artists: [], albums: [] })
    libMocks.validate.mockClear()
    libMocks.validate.mockResolvedValue({ ok: true, issues: [] })
    scanMock.mockReset()
    scanMock.mockResolvedValue([])
    statFilesMock.mockReset()
    statFilesMock.mockResolvedValue(new Map())
    ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = {
      // 扫描接口返回遍历统计对象：把数组型 scanMock 包一层（各用例仍只关心文件列表）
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

  describe('setSongs / addSongs', () => {
    it('setSongs 用传入歌曲替换现有 Map 并更新时间戳', () => {
      useLibraryStore.getState().setSongs([makeSong('a'), makeSong('b')])
      const s = useLibraryStore.getState()
      expect(s.songs.size).toBe(2)
      expect(s.songs.get('a')?.title).toBe('Title a')
      expect(s.lastScanTime).toBeGreaterThan(0)
    })

    it('setSongs 会替换而非合并旧数据', () => {
      useLibraryStore.getState().setSongs([makeSong('a')])
      useLibraryStore.getState().setSongs([makeSong('b')])
      expect(Array.from(useLibraryStore.getState().songs.keys())).toEqual(['b'])
    })

    it('addSongs 按 id 合并，同 id 覆盖', () => {
      useLibraryStore.getState().setSongs([makeSong('a'), makeSong('b')])
      useLibraryStore.getState().addSongs([makeSong('b', { title: '新标题' }), makeSong('c')])
      const s = useLibraryStore.getState()
      expect(Array.from(s.songs.keys()).sort()).toEqual(['a', 'b', 'c'])
      expect(s.songs.get('b')?.title).toBe('新标题')
    })
  })

  describe('removeSong / updateSong', () => {
    it('removeSong 删除指定 id', () => {
      useLibraryStore.getState().setSongs([makeSong('a'), makeSong('b')])
      useLibraryStore.getState().removeSong('a')
      expect(Array.from(useLibraryStore.getState().songs.keys())).toEqual(['b'])
    })

    it('removeSongsByIds 同步清理被删歌曲的插队引用并停止在播插队曲', async () => {
      const a = makeSong('a')
      const b = makeSong('b')
      const c = makeSong('c')
      useLibraryStore.getState().setSongs([a, b, c])
      useQueueStore.setState({
        items: [{ song: a }, { song: b }],
        currentIndex: 0,
        interrupt: [{ song: b }, { song: c }],
        activeInterrupt: { song: c },
      })
      useAudioStore.setState({ currentSong: c, isPlaying: true })

      await useLibraryStore.getState().removeSongsByIds(['b', 'c'])

      expect(useQueueStore.getState().items.map((item) => item.song.id)).toEqual(['a'])
      expect(useQueueStore.getState().interrupt).toEqual([])
      expect(useQueueStore.getState().activeInterrupt).toBeNull()
      expect(useAudioStore.getState().currentSong).toBeNull()
      expect(useAudioStore.getState().isPlaying).toBe(false)
    })

    it('removeSongsByIds 级联回收封面关联 / 附件目录 / 取证记录', async () => {
      const api = (window as unknown as { electronAPI: Record<string, unknown> }).electronAPI
      const coverCascadeRemove = vi.fn(async () => ({ removed: 0 }))
      const attachmentCascadeRemove = vi.fn(async () => ({ removed: 0 }))
      api.coverCascadeRemove = coverCascadeRemove
      api.attachmentCascadeRemove = attachmentCascadeRemove
      useLibraryStore.getState().setSongs([makeSong('a'), makeSong('b')])

      await useLibraryStore.getState().removeSongsByIds(['a', 'b'])

      expect(coverCascadeRemove).toHaveBeenCalledWith(['a', 'b'])
      expect(attachmentCascadeRemove).toHaveBeenCalledWith(['a', 'b'])
      expect(libMocks.removeAllInfringementReportsBySong).toHaveBeenCalledTimes(2)
      expect(libMocks.removeAllInfringementReportsBySong).toHaveBeenCalledWith('a')
      expect(libMocks.removeAllInfringementReportsBySong).toHaveBeenCalledWith('b')
    })

    it('updateSong 局部更新字段', async () => {
      useLibraryStore.getState().setSongs([makeSong('a')])
      await useLibraryStore.getState().updateSong('a', { title: '改后', duration: 200 })
      const song = useLibraryStore.getState().songs.get('a')
      expect(song?.title).toBe('改后')
      expect(song?.duration).toBe(200)
      expect(song?.artist).toBe('Artista')
    })

    it('updateSong 后同步派生分类表（补齐 F3：手改 artist/album 不残留旧值）', async () => {
      useLibraryStore.getState().setSongs([makeSong('a')])
      libMocks.syncArtistsAndAlbums.mockClear()

      await useLibraryStore.getState().updateSong('a', { artist: 'NewArtist' })

      expect(libMocks.syncArtistsAndAlbums).toHaveBeenCalledTimes(1)
      const arg = libMocks.syncArtistsAndAlbums.mock.calls[0][0] as Song[]
      expect(arg.find((s) => s.id === 'a')?.artist).toBe('NewArtist')
    })

    it('updateSong 对不存在的 id 不改动状态', async () => {
      useLibraryStore.getState().setSongs([makeSong('a')])
      const before = useLibraryStore.getState().songs
      await useLibraryStore.getState().updateSong('missing', { title: 'x' })
      expect(useLibraryStore.getState().songs).toBe(before)
    })
  })

  describe('查询', () => {
    beforeEach(() => {
      useLibraryStore.getState().setSongs([
        makeSong('a', { title: 'Hello World', artist: 'Adele', album: '25' }),
        makeSong('b', { title: 'Hello', artist: 'Lionel', album: 'Hello Album' }),
        makeSong('c', { title: 'Other', artist: 'Adele', album: '30' }),
      ])
    })

    it('getAllSongs 返回全部歌曲', () => {
      expect(useLibraryStore.getState().getAllSongs()).toHaveLength(3)
    })

    it('searchSongs 大小写不敏感地匹配 title/artist/album', () => {
      const ids = useLibraryStore.getState().searchSongs('HELLO').map((s) => s.id).sort()
      // 命中 a 的 title/album，b 的 title/album
      expect(ids).toEqual(['a', 'b'])
    })

    it('searchSongs 匹配 artist', () => {
      const ids = useLibraryStore.getState().searchSongs('adele').map((s) => s.id).sort()
      expect(ids).toEqual(['a', 'c'])
    })

    it('searchSongs 无匹配返回空数组', () => {
      expect(useLibraryStore.getState().searchSongs('不存在')).toEqual([])
    })

    it('getSongsByArtist 按艺术家名称过滤（参数是名称而非 id）', () => {
      const ids = useLibraryStore.getState().getSongsByArtist('Adele').map((s) => s.id).sort()
      expect(ids).toEqual(['a', 'c'])
      // 传入 id 形式的字符串不应命中任何歌曲
      expect(useLibraryStore.getState().getSongsByArtist('artist-a')).toEqual([])
    })

    it('getSongsByAlbum 按 albumId 过滤', () => {
      const ids = useLibraryStore.getState().getSongsByAlbum('alb-b').map((s) => s.id)
      expect(ids).toEqual(['b'])
    })
  })

  describe('scanFolder', () => {
    it('扫描结果为空数组时不写入歌曲，且不加文件夹记录', async () => {
      scanMock.mockResolvedValue([])
      await useLibraryStore.getState().scanFolder('C:\\Music')
      const s = useLibraryStore.getState()
      expect(scanMock).toHaveBeenCalledWith('C:\\Music')
      expect(s.songs.size).toBe(0)
      expect(s.folders.size).toBe(0)
      expect(s.isLoading).toBe(false)
      // 未创建 MusicLibrary
      expect(libMocks.init).not.toHaveBeenCalled()
    })

    it('扫描到音频文件时生成歌曲、写入持久层并记录文件夹', async () => {
      const paths = ['/music/a.mp3', '/music/b.flac']
      scanMock.mockResolvedValue(paths)
      await useLibraryStore.getState().scanFolder('/music')
      const s = useLibraryStore.getState()
      const expected = await MusicLibrary.songsFromPaths(paths)
      expect(s.songs.size).toBe(expected.length)
      expect(s.songs.get(expected[0].id)?.path).toBe('/music/a.mp3')
      expect(s.folders.has('/music')).toBe(true)
      expect(s.lastScanTime).toBeGreaterThan(0)
      // scanFolder 使用 upsertSongs（不覆盖已有歌曲的用户编辑值）
      expect(libMocks.upsertSongs).toHaveBeenCalledTimes(1)
      expect(libMocks.upsertSongs.mock.calls[0][0]).toHaveLength(2)
      expect(libMocks.addSongs).not.toHaveBeenCalled()
    })

    it('扫描失败时记录 error 并结束 loading', async () => {
      scanMock.mockRejectedValue(new Error('权限不足'))
      // P1-#8: scanFolder 失败时 store 内写入 error，同时向调用方 rethrow
      await expect(useLibraryStore.getState().scanFolder('/locked')).rejects.toThrow('权限不足')
      const s = useLibraryStore.getState()
      expect(s.error).toBe('权限不足')
      expect(s.isLoading).toBe(false)
      expect(s.scanning).toBe(false)
    })

    it('扫描分批入库：超过单批上限分多次 upsert，且不把整表切成「加载中」', async () => {
      // 单批上限 120：130 首应分两批解析 / 入库
      const paths = Array.from({ length: 130 }, (_, i) => `/music/batch-${i}.mp3`)
      scanMock.mockResolvedValue(paths)

      const scanPromise = useLibraryStore.getState().scanFolder('/music')
      // 扫描一启动即进入 scanning，且 isLoading 保持 false（列表不被占位遮挡）
      expect(useLibraryStore.getState().scanning).toBe(true)
      expect(useLibraryStore.getState().isLoading).toBe(false)

      await scanPromise
      const s = useLibraryStore.getState()
      expect(s.songs.size).toBe(130)
      expect(s.scanning).toBe(false)
      expect(s.scanProgress).toBeNull()
      expect(libMocks.upsertSongs).toHaveBeenCalledTimes(2)
      expect(libMocks.upsertSongs.mock.calls[0][0]).toHaveLength(120)
      expect(libMocks.upsertSongs.mock.calls[1][0]).toHaveLength(10)
      expect(s.scanResult).toEqual({
        scanned: 130,
        added: 130,
        existing: 0,
        skippedDirs: 0,
        failedDirs: 0,
        skippedFiles: 0,
        failedPaths: [],
        complete: true,
        cancelled: false,
      })
    })

    it('列表刷新合并：歌曲 Map 写入次数明显少于批次数，但最终全量可见', async () => {
      // 600 首 → 5 批；时间窗合并后每批不再各刷新一次歌曲 Map
      const paths = Array.from({ length: 600 }, (_, i) => `/music/merge-${i}.mp3`)
      scanMock.mockResolvedValue(paths)

      let mapWrites = 0
      let lastSongs = useLibraryStore.getState().songs
      const unsub = useLibraryStore.subscribe((state) => {
        if (state.songs !== lastSongs) {
          lastSongs = state.songs
          mapWrites++
        }
      })
      try {
        await useLibraryStore.getState().scanFolder('/music')
      } finally {
        unsub()
      }

      // 分批入库仍是 5 次（每批一次 upsert）
      expect(libMocks.upsertSongs).toHaveBeenCalledTimes(5)
      // 但歌曲 Map 只重建了少数几次（合并窗口生效），且最终一首不少
      expect(mapWrites).toBeGreaterThanOrEqual(1)
      expect(mapWrites).toBeLessThan(5)
      expect(useLibraryStore.getState().songs.size).toBe(600)
    })

    it('扫描结果携带遍历统计（跳过系统目录 / 忽略非音频 / 失败目录）', async () => {
      ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = {
        ...(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI,
        scanAudioFiles: async () => ({
          files: [],
          dirs: 3,
          failedDirs: 1,
          skippedDirs: 2,
          skippedFiles: 7,
          cancelled: false,
          durationMs: 1,
        }),
      }
      await useLibraryStore.getState().scanFolder('/empty')
      const s = useLibraryStore.getState()
      expect(s.scanning).toBe(false)
      // 空目录也要给出可解释的结果（此前直接静默返回，UI 无任何反馈）
      expect(s.scanResult).toMatchObject({
        scanned: 0,
        added: 0,
        skippedDirs: 2,
        skippedFiles: 7,
        failedDirs: 1,
        cancelled: false,
      })
    })

    it('cancelScan 在解析阶段停止，已入库部分保留并标记取消', async () => {
      const paths = Array.from({ length: 300 }, (_, i) => `/music/c-${i}.mp3`)
      scanMock.mockResolvedValue(paths)
      statFilesMock.mockResolvedValue(
        new Map(paths.map((p) => [p, statExists(1, 1)] as [string, StatEntry])),
      )

      const promise = useLibraryStore.getState().scanFolder('/music')
      // 等扫描进入解析批次后取消
      await new Promise((resolve) => setTimeout(resolve, 0))
      useLibraryStore.getState().cancelScan()
      await promise

      const s = useLibraryStore.getState()
      expect(s.scanning).toBe(false)
      expect(s.scanProgress).toBeNull()
      expect(s.scanScope).toBeNull()
      expect(s.scanResult?.cancelled).toBe(true)
      // 已入库的部分保留（取消不回滚）
      expect(s.songs.size).toBeGreaterThan(0)
      expect(s.songs.size).toBeLessThanOrEqual(300)
    })

    it('多目录扫描记录范围，结束后清空范围与遍历心跳', async () => {
      scanMock.mockResolvedValue(['/music/only.mp3'])
      const scanPromise = useLibraryStore.getState().scanFolder('/music', { index: 2, total: 5 })
      expect(useLibraryStore.getState().scanScope).toEqual({ index: 2, total: 5, folder: '/music' })
      expect(useLibraryStore.getState().scanTraversal).toBeNull()

      await scanPromise
      const s = useLibraryStore.getState()
      expect(s.scanScope).toBeNull()
      expect(s.scanTraversal).toBeNull()
      expect(s.scanning).toBe(false)
    })

    it('文件指纹校验阶段也上报进度（不再长时间停在「遍历中」）', async () => {
      // 300 首指纹全部未变的已收录歌曲 → 不进入 ID3 解析阶段，
      // 唯一能产生进度的就是 stat 阶段
      const songs = Array.from({ length: 300 }, (_, i) => ({
        ...makeSong(`st-${i}`, { path: `/music/st-${i}.mp3`, fileMtime: 1, fileSize: 1 }),
      }))
      useLibraryStore.getState().setSongs(songs)
      scanMock.mockResolvedValue(songs.map((s) => s.path))
      statFilesMock.mockResolvedValue(
        new Map(songs.map((s) => [s.path, statExists(1, 1)] as [string, StatEntry])),
      )

      const progress: { done: number; total: number }[] = []
      const unsub = useLibraryStore.subscribe((state) => {
        if (state.scanProgress) progress.push(state.scanProgress)
      })
      try {
        await useLibraryStore.getState().scanFolder('/music')
      } finally {
        unsub()
      }

      expect(progress.length).toBeGreaterThan(0)
      expect(progress.some((p) => p.total === 300 && p.done === 300)).toBe(true)
      // 全部未变：不重读 ID3，但仍反馈扫描结果
      expect(libMocks.upsertSongs).not.toHaveBeenCalled()
      expect(useLibraryStore.getState().scanResult?.added).toBe(0)
    })
  })

  describe('scanFolder A3 文件指纹变更检测', () => {
    it('指纹未变的已收录歌曲跳过 ID3 重读（不调用 songsFromPaths）', async () => {
      // 库中已收录 song a，且带有指纹 fileMtime=1 / fileSize=1
      const existing = makeSong('a', {
        path: '/music/a.mp3',
        fileMtime: 1,
        fileSize: 1,
      })
      useLibraryStore.getState().setSongs([existing])
      scanMock.mockResolvedValue(['/music/a.mp3'])
      statFilesMock.mockResolvedValue(
        new Map<string, StatEntry>([['/music/a.mp3', statExists(1, 1)]]),
      )
      const parseSpy = vi.spyOn(MusicLibrary, 'songsFromPaths')

      await useLibraryStore.getState().scanFolder('/music')

      // 指纹一致 → 无新增/变更/回填 → 不触发 ID3 解析
      expect(parseSpy).not.toHaveBeenCalled()
      expect(useLibraryStore.getState().songs.get('a')?.title).toBe('Title a')
    })

    it('指纹变化的歌曲强制重读 ID3 并覆盖元数据', async () => {
      // 用文件路径对应的真实 hash id（songsFromPaths 的 id = FNV-1a(path)），
      // 保证重读后的 Song 与库中条目 id 一致，能命中内存合并分支
      const parsed = await MusicLibrary.songsFromPaths(['/music/a.mp3'])
      const id = parsed[0].id
      const existing = makeSong(id, {
        path: '/music/a.mp3',
        title: '旧标题',
        fileMtime: 1,
        fileSize: 1,
      })
      useLibraryStore.getState().setSongs([existing])
      scanMock.mockResolvedValue(['/music/a.mp3'])
      // mtime 由 1 变为 999 → 判定文件被修改
      statFilesMock.mockResolvedValue(
        new Map<string, StatEntry>([['/music/a.mp3', statExists(999, 1)]]),
      )

      await useLibraryStore.getState().scanFolder('/music')

      const updated = useLibraryStore.getState().songs.get(id)
      // 重读后覆盖 ID3 来源字段（真实 songsFromPaths 由文件名推断标题 a）
      expect(updated?.title).toBe(parsed[0].title)
      expect(updated?.title).not.toBe('旧标题')
      // 指纹同步更新为最新值
      expect(updated?.fileMtime).toBe(999)
      expect(updated?.fileSize).toBe(1)
      // 变更走字段级覆盖：upsertSongs 以 override=true 调用
      expect(libMocks.upsertSongs).toHaveBeenCalledWith(expect.anything(), true)
    })

    it('无指纹的存量歌曲仅回填指纹，不重读 ID3', async () => {
      const existing = makeSong('a', { path: '/music/a.mp3', title: '用户原标题' })
      useLibraryStore.getState().setSongs([existing])
      scanMock.mockResolvedValue(['/music/a.mp3'])
      statFilesMock.mockResolvedValue(
        new Map<string, StatEntry>([['/music/a.mp3', statExists(7, 42)]]),
      )
      const parseSpy = vi.spyOn(MusicLibrary, 'songsFromPaths')

      await useLibraryStore.getState().scanFolder('/music')

      // 不解析 ID3（避免文件名推断值覆盖用户元数据）
      expect(parseSpy).not.toHaveBeenCalled()
      const updated = useLibraryStore.getState().songs.get('a')
      expect(updated?.title).toBe('用户原标题')
      expect(updated?.fileMtime).toBe(7)
      expect(updated?.fileSize).toBe(42)
    })
  })

  describe('enrichDurations 异步补全（scanFolder 触发）', () => {
    // enrichDurations 是 void（fire-and-forget），scanFolder 返回后它可能还未完成。
    // 通过反复 await microtask 直到 probeDurations / updateDurations mock 不再变化来同步。
    async function waitForEnrichment(): Promise<void> {
      let lastProbeCalls = 0
      let lastUpdateCalls = 0
      for (let i = 0; i < 50; i++) {
        await new Promise((r) => setTimeout(r, 0))
        const probeCalls = libMocks.probeDurations.mock.calls.length
        const updateCalls = libMocks.updateDurations.mock.calls.length
        if (probeCalls > 0 && probeCalls === lastProbeCalls && updateCalls === lastUpdateCalls) break
        lastProbeCalls = probeCalls
        lastUpdateCalls = updateCalls
      }
    }

    it('probeDurations 返回有效 duration 时写回内存 Map', async () => {
      const paths = ['/music/a.mp3']
      scanMock.mockResolvedValue(paths)
      libMocks.probeDurations.mockResolvedValue(new Map([['/music/a.mp3', 180]]))
      await useLibraryStore.getState().scanFolder('/music')
      await waitForEnrichment()
      const s = useLibraryStore.getState()
      // 第二个参数是单首探测超时（批量探测收紧，避免坏文件长时间占用并发槽）
      expect(libMocks.probeDurations).toHaveBeenCalledWith(paths, expect.any(Number))
      // updateDurations 应被调用（M4：单事务批量写回 IndexedDB）
      expect(libMocks.updateDurations).toHaveBeenCalledTimes(1)
      const expectedSongId = (await MusicLibrary.songsFromPaths(paths))[0].id
      const updatesArg = libMocks.updateDurations.mock.calls[0][0] as Map<string, { duration: number; updatedAt: number }>
      expect(updatesArg.get(expectedSongId)?.duration).toBe(180)
      // 内存 Map 中 duration 应被更新为 180
      expect(s.songs.get(expectedSongId)?.duration).toBe(180)
    })

    it('补时长后不自动去重：同名不同格式（mp3/wav）同时长均保留', async () => {
      const paths = ['/music/song.mp3', '/music/song.wav']
      scanMock.mockResolvedValue(paths)
      libMocks.probeDurations.mockResolvedValue(
        new Map([
          ['/music/song.mp3', 180],
          ['/music/song.wav', 180],
        ]),
      )
      const scanned = await MusicLibrary.songsFromPaths(paths)

      await useLibraryStore.getState().scanFolder('/music')
      await waitForEnrichment()

      // 自动去重会按「名称+时长」误删 wav，现已移除；仅保留 T16 手动去重（带预检确认）
      expect(libMocks.removeDuplicates).not.toHaveBeenCalled()
      const s = useLibraryStore.getState()
      for (const song of scanned) {
        expect(s.songs.get(song.id)?.duration).toBe(180)
      }
    })

    it('probeDurations 返回空 Map 时不写回（保持原 duration=0）', async () => {
      const paths = ['/music/a.mp3']
      scanMock.mockResolvedValue(paths)
      // 默认 mock 已返回空 Map
      await useLibraryStore.getState().scanFolder('/music')
      await waitForEnrichment()
      const s = useLibraryStore.getState()
      const songId = (await MusicLibrary.songsFromPaths(paths))[0].id
      // 不应调用 updateDurations
      expect(libMocks.updateDurations).not.toHaveBeenCalled()
      // 补时长不再触发自动去重，避免误删同名不同格式副本
      expect(libMocks.removeDuplicates).not.toHaveBeenCalled()
      // duration 仍为初始 0
      expect(s.songs.get(songId)?.duration).toBe(0)
    })

    it('连续两批都探测不到时长时提前停止（不再逐批空转占用磁盘）', async () => {
      // 450 首 → 3 个 150 的批次；连续空批在第 2 批后中止
      const songs = Array.from({ length: 450 }, (_, i) => makeSong(`s${i}`, { duration: 0 }))
      useLibraryStore.getState().setSongs(songs)
      libMocks.probeDurations.mockResolvedValue(new Map())
      const probed = await useLibraryStore.getState().probeMissingDurations()
      expect(probed).toBe(450)
      expect(libMocks.probeDurations).toHaveBeenCalledTimes(2)
      expect(libMocks.removeDuplicates).not.toHaveBeenCalled()
    })

    it('probeDurations 只探测部分路径时，仅写回对应的歌曲', async () => {
      const paths = ['/music/a.mp3', '/music/b.mp3']
      scanMock.mockResolvedValue(paths)
      // 仅 a 有探测结果，b 未探测到
      libMocks.probeDurations.mockResolvedValue(new Map([['/music/a.mp3', 120]]))
      await useLibraryStore.getState().scanFolder('/music')
      await waitForEnrichment()
      const s = useLibraryStore.getState()
      const [a, b] = await MusicLibrary.songsFromPaths(paths)
      expect(s.songs.get(a.id)?.duration).toBe(120)
      expect(s.songs.get(b.id)?.duration).toBe(0)
      // updateDurations 只调用一次（仅 a）
      expect(libMocks.updateDurations).toHaveBeenCalledTimes(1)
      const updatesArg = libMocks.updateDurations.mock.calls[0][0] as Map<string, { duration: number; updatedAt: number }>
      expect(updatesArg.has(a.id)).toBe(true)
      expect(updatesArg.get(a.id)?.duration).toBe(120)
    })
  })

  describe('loadLibrary / clearLibrary', () => {
    it('loadLibrary 从持久层载入歌曲', async () => {
      libMocks.getAll.mockResolvedValue({
        songs: [makeSong('a')],
        artists: [],
        albums: [],
        folders: new Map(),
      })
      await useLibraryStore.getState().loadLibrary()
      const s = useLibraryStore.getState()
      expect(s.songs.size).toBe(1)
      expect(s.isLoading).toBe(false)
    })

    it('loadLibrary 失败时记录 error', async () => {
      libMocks.getAll.mockRejectedValue(new Error('读取失败'))
      await useLibraryStore.getState().loadLibrary()
      const s = useLibraryStore.getState()
      expect(s.error).toBe('读取失败')
      expect(s.isLoading).toBe(false)
    })

    it('loadLibrary 启动回填：对仍为 0 时长的歌曲触发探测（0:00 自愈）', async () => {
      const stale = makeSong('a', { duration: 0 })
      const ok = makeSong('b', { duration: 200 })
      libMocks.getAll.mockResolvedValue({
        songs: [stale, ok],
        artists: [],
        albums: [],
        folders: new Map(),
      })
      // 探测返回有效时长 → 应写回内存 Map
      libMocks.probeDurations.mockResolvedValue(new Map([[stale.path, 180]]))
      await useLibraryStore.getState().loadLibrary()
      await vi.waitFor(() => {
        expect(libMocks.probeDurations).toHaveBeenCalledTimes(1)
      })
      // 只探测 duration<=0 的歌，不重复探测已有时长的歌
      expect(libMocks.probeDurations).toHaveBeenCalledWith([stale.path], expect.any(Number))
      // 探测结果写回内存（异步 fire-and-forget，等待落定）
      await vi.waitFor(() => {
        expect(useLibraryStore.getState().songs.get(stale.id)?.duration).toBe(180)
      })
      expect(useLibraryStore.getState().songs.get(ok.id)?.duration).toBe(200)
    })

    it('loadLibrary 无 0 时长歌曲时不触发回填探测', async () => {
      libMocks.getAll.mockResolvedValue({
        songs: [makeSong('a', { duration: 200 })],
        artists: [],
        albums: [],
        folders: new Map(),
      })
      await useLibraryStore.getState().loadLibrary()
      // 等待异步链路排空，确认全程未调用探测
      await new Promise((r) => setTimeout(r, 20))
      expect(libMocks.probeDurations).not.toHaveBeenCalled()
    })

    it('clearLibrary 清空所有数据', async () => {
      useLibraryStore.getState().setSongs([makeSong('a')])
      await useLibraryStore.getState().clearLibrary()
      const s = useLibraryStore.getState()
      expect(s.songs.size).toBe(0)
      expect(s.folders.size).toBe(0)
      expect(s.lastScanTime).toBeNull()
      expect(libMocks.clear).toHaveBeenCalledTimes(1)
    })

    it('clearLibrary 清空前级联回收封面关联 / 附件目录 / 取证记录', async () => {
      const api = (window as unknown as { electronAPI: Record<string, unknown> }).electronAPI
      const coverCascadeRemove = vi.fn(async () => ({ removed: 0 }))
      const attachmentCascadeRemove = vi.fn(async () => ({ removed: 0 }))
      api.coverCascadeRemove = coverCascadeRemove
      api.attachmentCascadeRemove = attachmentCascadeRemove
      useLibraryStore.getState().setSongs([makeSong('a'), makeSong('b')])

      await useLibraryStore.getState().clearLibrary()

      expect(coverCascadeRemove).toHaveBeenCalledWith(['a', 'b'])
      expect(attachmentCascadeRemove).toHaveBeenCalledWith(['a', 'b'])
      expect(libMocks.removeAllInfringementReportsBySong).toHaveBeenCalledWith('a')
      expect(libMocks.removeAllInfringementReportsBySong).toHaveBeenCalledWith('b')
    })

    it('clearLibrary 同步清空播放队列并停止当前曲目（避免孤儿 Song 引用）', async () => {
      // 预置：曲库有歌、队列持有引用、播放器正在播放
      useLibraryStore.getState().setSongs([makeSong('a'), makeSong('b')])
      useQueueStore.setState({
        items: [{ song: makeSong('a') }, { song: makeSong('b') }],
        currentIndex: 1,
        history: [{ song: makeSong('b') }],
        interrupt: [{ song: makeSong('a') }],
        activeInterrupt: { song: makeSong('b') },
      })
      useAudioStore.setState({ currentSong: makeSong('a'), isPlaying: true })

      await useLibraryStore.getState().clearLibrary()

      // 队列清空，播放指针归零，历史引用一并清空
      expect(useQueueStore.getState().items).toEqual([])
      expect(useQueueStore.getState().currentIndex).toBe(0)
      expect(useQueueStore.getState().history).toEqual([])
      expect(useQueueStore.getState().interrupt).toEqual([])
      expect(useQueueStore.getState().activeInterrupt).toBeNull()
      // 播放停止且当前曲目置空
      expect(useAudioStore.getState().currentSong).toBeNull()
      expect(useAudioStore.getState().isPlaying).toBe(false)
    })

    it('clearLibrary 在当前无播放曲目时不抛错且仍清空队列', async () => {
      useLibraryStore.getState().setSongs([makeSong('a')])
      useQueueStore.setState({
        items: [{ song: makeSong('a') }],
        currentIndex: 0,
        history: [],
      })
      useAudioStore.setState({ currentSong: null, isPlaying: false })

      await expect(useLibraryStore.getState().clearLibrary()).resolves.toBeUndefined()

      expect(useQueueStore.getState().items).toEqual([])
      expect(useAudioStore.getState().currentSong).toBeNull()
    })
  })

  describe('previewStaleSongs（清理前预检）', () => {
    it('返回文件已缺失的条目，且不删除任何歌曲', async () => {
      const a = makeSong('a', { path: '/music/a.mp3' })
      const b = makeSong('b', { path: '/music/b.mp3' })
      useLibraryStore.getState().setSongs([a, b])
      statFilesMock.mockResolvedValue(new Map<string, StatEntry>([
        ['/music/a.mp3', statExists()],
        ['/music/b.mp3', statMissing()],
      ]))
      const stale = await useLibraryStore.getState().previewStaleSongs()
      expect(stale.map((s) => s.id)).toEqual(['b'])
      // 只读：曲库不变，未调用持久层删除
      expect(useLibraryStore.getState().songs.size).toBe(2)
      expect(libMocks.removeStaleSongs).not.toHaveBeenCalled()
    })

    it('预检结论写入 staleIds，供列表标注与右键单条移除', async () => {
      const a = makeSong('a', { path: '/music/a.mp3' })
      const b = makeSong('b', { path: '/music/b.mp3' })
      useLibraryStore.getState().setSongs([a, b])
      statFilesMock.mockResolvedValue(new Map<string, StatEntry>([
        ['/music/a.mp3', statExists()],
        ['/music/b.mp3', statMissing()],
      ]))
      await useLibraryStore.getState().previewStaleSongs()
      expect([...useLibraryStore.getState().staleIds]).toEqual(['b'])
      // 单条移除后标记同步清空，不会残留已移除的 id
      await useLibraryStore.getState().removeSongsByIds(['b'])
      expect(useLibraryStore.getState().staleIds.size).toBe(0)
      expect(useLibraryStore.getState().songs.has('b')).toBe(false)
    })

    it('空库直接返回空数组，不发起 stat', async () => {
      expect(await useLibraryStore.getState().previewStaleSongs()).toEqual([])
      expect(statFilesMock).not.toHaveBeenCalled()
    })
  })

  describe('pruneStaleSongs', () => {
    it('失效清理同步过滤 interrupt，并停止被移除的在播插队曲', async () => {
      const a = makeSong('a')
      const b = makeSong('b')
      useLibraryStore.getState().setSongs([a, b])
      useQueueStore.setState({
        items: [{ song: a }, { song: b }],
        currentIndex: 0,
        interrupt: [{ song: a }, { song: b }],
        activeInterrupt: { song: b },
      })
      useAudioStore.setState({ currentSong: b, isPlaying: true })
      statFilesMock.mockResolvedValue(new Map<string, StatEntry>([
        [a.path, statExists()],
        [b.path, statMissing()],
      ]))

      await useLibraryStore.getState().pruneStaleSongs()

      expect(useQueueStore.getState().interrupt.map((item) => item.song.id)).toEqual(['a'])
      expect(useQueueStore.getState().activeInterrupt).toBeNull()
      expect(useAudioStore.getState().currentSong).toBeNull()
      expect(useAudioStore.getState().isPlaying).toBe(false)
    })

    it('失效清理同时级联回收封面关联 / 附件目录 / 取证记录', async () => {
      const api = (window as unknown as { electronAPI: Record<string, unknown> }).electronAPI
      const coverCascadeRemove = vi.fn(async () => ({ removed: 0 }))
      const attachmentCascadeRemove = vi.fn(async () => ({ removed: 0 }))
      api.coverCascadeRemove = coverCascadeRemove
      api.attachmentCascadeRemove = attachmentCascadeRemove
      const a = makeSong('a')
      const b = makeSong('b')
      useLibraryStore.getState().setSongs([a, b])
      statFilesMock.mockResolvedValue(new Map<string, StatEntry>([
        [a.path, statExists()],
        [b.path, statMissing()],
      ]))

      const result = await useLibraryStore.getState().pruneStaleSongs()

      expect(result.removed).toBe(1)
      expect(coverCascadeRemove).toHaveBeenCalledWith(['b'])
      expect(attachmentCascadeRemove).toHaveBeenCalledWith(['b'])
      expect(libMocks.removeAllInfringementReportsBySong).toHaveBeenCalledWith('b')
    })

    it('空库时返回 checked=0 / removed=0，不调用 statFiles', async () => {
      const result = await useLibraryStore.getState().pruneStaleSongs()
      expect(result).toEqual({ checked: 0, removed: 0 })
      expect(statFilesMock).not.toHaveBeenCalled()
      expect(libMocks.removeStaleSongs).not.toHaveBeenCalled()
    })

    it('statFiles 全部存在时不删除任何歌曲', async () => {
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
      expect(libMocks.removeStaleSongs).not.toHaveBeenCalled()
      // 内存中歌曲不变
      expect(useLibraryStore.getState().songs.size).toBe(2)
    })

    it('部分路径不存在时只删除对应歌曲（持久层 + 内存 Map）', async () => {
      const songA = makeSong('a', { path: '/music/a.mp3' })
      const songB = makeSong('b', { path: '/music/b.mp3' })
      const songC = makeSong('c', { path: '/music/c.mp3' })
      useLibraryStore.getState().setSongs([songA, songB, songC])
      statFilesMock.mockResolvedValue(new Map<string, StatEntry>([
        ['/music/a.mp3', statExists()],
        ['/music/b.mp3', statMissing()], // 已被删除
        ['/music/c.mp3', statExists()],
      ]))
      const result = await useLibraryStore.getState().pruneStaleSongs()
      expect(result.checked).toBe(3)
      expect(result.removed).toBe(1)
      // 持久层删除被调用，且只传了 b 的 id
      expect(libMocks.removeStaleSongs).toHaveBeenCalledTimes(1)
      expect(libMocks.removeStaleSongs).toHaveBeenCalledWith(['b'])
      // 内存 Map 中 b 被删除，a/c 保留
      const remaining = useLibraryStore.getState().songs
      expect(remaining.has('b')).toBe(false)
      expect(remaining.has('a')).toBe(true)
      expect(remaining.has('c')).toBe(true)
    })

    it('statFiles 未包含某路径时视为未知并保留（禁止因未返回而删库）', async () => {
      const songA = makeSong('a', { path: '/music/a.mp3' })
      const songB = makeSong('b', { path: '/music/b.mp3' })
      useLibraryStore.getState().setSongs([songA, songB])
      // 只返回 a 存在，b 未返回 → b 属于“无法判定”，必须保留
      statFilesMock.mockResolvedValue(new Map<string, StatEntry>([
        ['/music/a.mp3', statExists()],
      ]))
      const result = await useLibraryStore.getState().pruneStaleSongs()
      expect(result.checked).toBe(2)
      expect(result.removed).toBe(0)
      expect(libMocks.removeStaleSongs).not.toHaveBeenCalled()
      expect(useLibraryStore.getState().songs.size).toBe(2)
    })

    it('stat 暂态故障（权限/断连/IO，missing=false）不得删除歌曲', async () => {
      const songA = makeSong('a', { path: '/music/a.mp3' })
      const songB = makeSong('b', { path: '/music/b.mp3' })
      useLibraryStore.getState().setSongs([songA, songB])
      statFilesMock.mockResolvedValue(new Map<string, StatEntry>([
        ['/music/a.mp3', statUnknown()],
        ['/music/b.mp3', statUnknown()],
      ]))
      const result = await useLibraryStore.getState().pruneStaleSongs()
      expect(result.removed).toBe(0)
      expect(libMocks.removeStaleSongs).not.toHaveBeenCalled()
      expect(useLibraryStore.getState().songs.size).toBe(2)
    })

    it('statFiles 通道不可用（throw）时静默返回，不删除任何歌曲', async () => {
      const songA = makeSong('a', { path: '/music/a.mp3' })
      useLibraryStore.getState().setSongs([songA])
      statFilesMock.mockRejectedValue(new Error('channel unavailable'))
      const result = await useLibraryStore.getState().pruneStaleSongs()
      expect(result).toEqual({ checked: 0, removed: 0 })
      expect(useLibraryStore.getState().songs.has('a')).toBe(true)
      expect(libMocks.removeStaleSongs).not.toHaveBeenCalled()
    })

    it('持久层删除失败不影响内存 Map 清理', async () => {
      const songA = makeSong('a', { path: '/music/a.mp3' })
      useLibraryStore.getState().setSongs([songA])
      statFilesMock.mockResolvedValue(new Map<string, StatEntry>([['/music/a.mp3', statMissing()]]))
      libMocks.removeStaleSongs.mockRejectedValue(new Error('db error'))
      const result = await useLibraryStore.getState().pruneStaleSongs()
      // 内存中歌曲被删除
      expect(result.removed).toBe(1)
      expect(useLibraryStore.getState().songs.has('a')).toBe(false)
    })
  })

  describe('validateLibrary（A4 数据一致性校验）', () => {
    it('无问题时返回 ok=true，且不触发清理', async () => {
      useLibraryStore.getState().setSongs([makeSong('a')])
      libMocks.validate.mockResolvedValue({ ok: true, issues: [] })
      const result = await useLibraryStore.getState().validateLibrary()
      expect(result).toEqual({ ok: true, issues: [] })
      // 无孤儿 → 不调用 statFiles / removeStaleSongs
      expect(statFilesMock).not.toHaveBeenCalled()
      expect(libMocks.removeStaleSongs).not.toHaveBeenCalled()
    })

    it('检出孤儿时按校验结果直接删除（不再对全库二次 stat）', async () => {
      useLibraryStore.getState().setSongs([makeSong('a')])
      libMocks.validate.mockResolvedValue({
        ok: false,
        issues: [{ type: 'orphan', songId: 'a', detail: '文件不存在：/music/a.mp3' }],
      })
      const result = await useLibraryStore.getState().validateLibrary()
      expect(result.ok).toBe(false)
      // 校验本身已带 stat 结果：清理不得再触发一次全库 stat（启动双份 I/O 的根因）
      expect(statFilesMock).not.toHaveBeenCalled()
      expect(libMocks.removeStaleSongs).toHaveBeenCalledWith(['a'])
      expect(useLibraryStore.getState().songs.has('a')).toBe(false)
    })

    it('空库直接返回 ok=true，不调用 validate', async () => {
      const result = await useLibraryStore.getState().validateLibrary()
      expect(result).toEqual({ ok: true, issues: [] })
      expect(libMocks.validate).not.toHaveBeenCalled()
    })

    it('validate 抛错时静默返回空结果，不影响主流程', async () => {
      useLibraryStore.getState().setSongs([makeSong('a')])
      libMocks.validate.mockRejectedValue(new Error('boom'))
      const result = await useLibraryStore.getState().validateLibrary()
      expect(result).toEqual({ ok: true, issues: [] })
    })
  })

  describe('rescanAllFolders（多文件夹重扫）', () => {
    it('单个文件夹失败不中断，其余文件夹继续扫描并汇总失败原因', async () => {
      scanMock.mockImplementation(async (folder: string) => {
        if (folder === '/bad') throw new Error('无法读取目录')
        return []
      })
      const { failed } = await useLibraryStore.getState().rescanAllFolders(['/music', '/bad', '/music2'])
      expect(scanMock).toHaveBeenCalledTimes(3)
      expect(failed).toHaveLength(1)
      expect(failed[0].folder).toBe('/bad')
      expect(failed[0].reason).toBe('无法读取目录')
    })

    it('全部成功时返回空失败列表', async () => {
      const { failed } = await useLibraryStore.getState().rescanAllFolders(['/music'])
      expect(failed).toEqual([])
    })
  })

  describe('previewDuplicates（去重前预检）', () => {
    it('返回将被删除的重复条目，且不删除、不调用 dedupeNow', async () => {
      // 同名同时长 → 判定重复（保留 addedAt 最早的一条）
      useLibraryStore.getState().setSongs([
        makeSong('a', { title: '同一首歌', duration: 180, addedAt: 1 }),
        makeSong('b', { title: '同一首歌', duration: 180, addedAt: 2 }),
        makeSong('c', { title: '另一首', duration: 180 }),
      ])
      const dupes = await useLibraryStore.getState().previewDuplicates()
      expect(dupes.map((s) => s.id)).toEqual(['b'])
      // 只读：曲库仍是 3 首
      expect(useLibraryStore.getState().songs.size).toBe(3)
      expect(libMocks.removeDuplicates).not.toHaveBeenCalled()
    })

    it('无重复时返回空数组', async () => {
      useLibraryStore.getState().setSongs([
        makeSong('a', { title: 'A', duration: 100 }),
        makeSong('b', { title: 'B', duration: 100 }),
      ])
      expect(await useLibraryStore.getState().previewDuplicates()).toEqual([])
    })

    it('手动去重 dedupeNow 仍按名称+时长删重（用户确认后执行）', async () => {
      const a = makeSong('a', { title: '同一首歌', duration: 180, addedAt: 1 })
      const b = makeSong('b', { title: '同一首歌', duration: 180, addedAt: 2 })
      useLibraryStore.getState().setSongs([a, b])
      libMocks.removeDuplicates.mockResolvedValue([b])

      const res = await useLibraryStore.getState().dedupeNow()
      expect(res).toEqual({ removed: 1 })
      expect(libMocks.removeDuplicates).toHaveBeenCalledTimes(1)
      expect(useLibraryStore.getState().songs.has(a.id)).toBe(true)
      expect(useLibraryStore.getState().songs.has(b.id)).toBe(false)
    })
  })

  describe('竞态守卫（runExclusiveRefresh）', () => {    it('多次并发调用 loadLibrary 时 getAll 只执行一次', async () => {
      let called = 0
      libMocks.getAll.mockImplementation(async () => {
        called++
        // 模拟异步延迟（让 3 次调用重叠）
        await new Promise((r) => setTimeout(r, 10))
        return { songs: [], artists: [], albums: [], folders: new Map() }
      })
      const p1 = useLibraryStore.getState().loadLibrary()
      const p2 = useLibraryStore.getState().loadLibrary()
      const p3 = useLibraryStore.getState().loadLibrary()
      await Promise.all([p1, p2, p3])
      // 三次并发调用只触发一次 getAll（其余复用在途 Promise）
      expect(called).toBe(1)
      expect(libMocks.getAll).toHaveBeenCalledTimes(1)
    })

    it('loadLibrary 完成后，后续调用可再次执行', async () => {
      libMocks.getAll.mockResolvedValue({ songs: [], artists: [], albums: [], folders: new Map() })
      await useLibraryStore.getState().loadLibrary()
      await useLibraryStore.getState().loadLibrary()
      expect(libMocks.getAll).toHaveBeenCalledTimes(2)
    })
  })

  describe('importFiles 去重', () => {
    it('重复路径只处理一次（不产生重复歌曲）', async () => {
      // 模拟 songsFromPaths 返回与输入路径一一对应的 Song
      vi.spyOn(MusicLibrary, 'songsFromPaths')
        .mockImplementation(async (paths: string[]) =>
          paths.map((p, i) => ({
            id: `import-${i}`,
            path: p,
            title: `Import ${i}`,
            artist: 'X',
            album: 'X',
            albumId: `alb-${i}`,
            duration: 0,
            addedAt: 0,
            updatedAt: 0,
          }))
        )
      // 传入含重复路径的数组
      const result = await useLibraryStore.getState().importFiles([
        '/music/a.mp3',
        '/music/a.mp3', // 重复
        '/music/b.mp3',
      ])
      // 去重后只有 2 首
      expect(result).toHaveLength(2)
      // 内存 Map 中只有 2 条
      expect(useLibraryStore.getState().songs.size).toBe(2)
    })

    it('空数组返回空', async () => {
      const result = await useLibraryStore.getState().importFiles([])
      expect(result).toEqual([])
    })
  })

  describe('applyArtistLocks（个人中心：锁定目录内歌曲改名）', () => {
    beforeEach(() => {
      useArtistCenterStore.setState({ artists: [], dirs: [], activeArtistId: null })
    })

    it('只改写锁定专属目录内歌曲的 artist / searchKey，其它目录不受影响', async () => {
      const a = useArtistCenterStore.getState().addArtist('青焰')!
      useArtistCenterStore.getState().addDir('E:\\Music\\Qingyan', a.id)
      const inside = makeSong('in', {
        path: 'E:\\Music\\Qingyan\\a.mp3',
        artist: 'Unknown',
        title: 'Song',
        album: 'Alb',
      })
      const outside = makeSong('out', { path: 'E:\\Music\\Other\\b.mp3', artist: 'Other' })
      useLibraryStore.setState({ songs: new Map([[inside.id, inside], [outside.id, outside]]) })

      const r = await useLibraryStore.getState().applyArtistLocks()

      const songs = useLibraryStore.getState().songs
      expect(r).toEqual({ scanned: 2, updated: 1 })
      expect(songs.get('in')!.artist).toBe('青焰')
      expect(songs.get('in')!.searchKey).toBe('song 青焰 alb')
      expect(songs.get('out')!.artist).toBe('Other')
      // 批量落库只发生一次（不逐首全表重建分类表）
      expect(libMocks.upsertSongs).toHaveBeenCalledTimes(1)
    })

    it('没有锁定目录时不改写任何歌曲、不写库', async () => {
      useLibraryStore.setState({ songs: new Map([['a', makeSong('a')]]) })
      const r = await useLibraryStore.getState().applyArtistLocks()
      expect(r).toEqual({ scanned: 1, updated: 0 })
      expect(useLibraryStore.getState().songs.get('a')!.artist).toBe('Artista')
      expect(libMocks.upsertSongs).not.toHaveBeenCalled()
    })
  })
})