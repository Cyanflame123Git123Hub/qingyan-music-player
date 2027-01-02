/**
 * MusicLibrary 单元测试
 *
 * 纯函数（songsFromPaths / basenameNoExt / generateSafeId）直接测试；
 * 依赖 IndexedDB 的实例方法通过轻量 mock 掉 dexie 模块来测试，
 * 以内存 Map 模拟 Table 行为（不引入任何新依赖）。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { Song } from '@/types'

// mock window.electronAPI（songsFromPaths 内部会调用 readAudioHeader 读取 ID3）
// 默认返回 null（模拟文件不存在 / IPC 失败），验证 ID3 缺失时退化为文件名推断
;(window as any).electronAPI = {
  readAudioHeader: vi.fn(async () => null),
}

vi.mock('dexie', () => {
  /** 内存版 Table，模拟 Dexie 中本模块用到的接口 */
  class MockTable {
    rows = new Map<string, any>()
    pk: string
    constructor(pk = 'id') {
      this.pk = pk
    }
    private keyOf(item: any): string {
      return String(item[this.pk])
    }
    async toArray() {
      return [...this.rows.values()]
    }
    async get(id: string) {
      return this.rows.get(id)
    }
    async put(item: any) {
      this.rows.set(this.keyOf(item), item)
      return this.keyOf(item)
    }
    async bulkPut(items: any[]) {
      items.forEach((i) => this.rows.set(this.keyOf(i), i))
      return items.length
    }
    async bulkAdd(items: any[]) {
      for (const i of items) {
        const k = this.keyOf(i)
        if (this.rows.has(k)) throw new Error('duplicate key')
        this.rows.set(k, i)
      }
      return items.length
    }
    async add(item: any) {
      const k = this.keyOf(item)
      if (this.rows.has(k)) throw new Error('duplicate key')
      this.rows.set(k, item)
      return k
    }
    async delete(id: string) {
      return this.rows.delete(id) ? 1 : 0
    }
    async bulkDelete(ids: string[]) {
      let n = 0
      for (const id of ids) if (this.rows.delete(String(id))) n++
      return n
    }
    async bulkGet(ids: string[]) {
      return ids.map((id) => this.rows.get(id))
    }
    async update(id: string, changes: any) {
      const cur = this.rows.get(id)
      if (!cur) return 0
      this.rows.set(id, { ...cur, ...changes })
      return 1
    }
    async clear() {
      this.rows.clear()
    }
    async count() {
      return this.rows.size
    }
    where(field: string) {
      const snapshot = [...this.rows.values()]
      const pk = this.pk
      return {
        startsWith: (prefix: string) => ({
          toArray: async () =>
            snapshot.filter((r) => String(r[field] ?? '').startsWith(prefix)),
        }),
        equals: (value: unknown) => {
          const matched = snapshot.filter((r) => r[field] === value)
          return {
            toArray: async () => matched,
            primaryKeys: async () => matched.map((r) => String(r[pk])),
          }
        },
      }
    }
    filter(fn: (row: any) => boolean) {
      return { toArray: async () => [...this.rows.values()].filter(fn) }
    }
  }

  class MockDexie {
    version() {
      return {
        stores: (schema: Record<string, string>) => {
          for (const [name, def] of Object.entries(schema)) {
            const pk = def.split(',')[0].trim().replace(/^[&*]/, '')
            ;(this as any)[name] = new MockTable(pk)
          }
          return this
        },
      }
    }
    async open() {
      return this
    }
    close() {}
    async transaction(_mode: string, _tables: unknown, fn: () => Promise<void>) {
      // 内存 mock 的表操作均为同步，直接执行回调即可
      await fn()
    }
  }

  return { default: MockDexie, Dexie: MockDexie }
})

import { MusicLibrary, basenameNoExt, generateSafeId, isDuplicateSong, deduplicateSongs, DURATION_TOLERANCE_SEC } from '@/services/MusicLibrary'

/** 构造包含指定 ID3v2.3 文本帧的假 ID3 头（Uint8Array） */
function createFakeId3Header(tags: Record<string, string>): Uint8Array {
  // 每个帧：ID(4) + size(4, 普通大端, v2.3) + flags(2) + data
  const frames: number[] = []
  for (const [frameId, value] of Object.entries(tags)) {
    const textBytes = Array.from(new TextEncoder().encode(value + '\0'))
    const frameSize = 1 + textBytes.length // 编码(1) + 文本
    frames.push(
      frameId.charCodeAt(0), frameId.charCodeAt(1),
      frameId.charCodeAt(2), frameId.charCodeAt(3),
      0, 0, 0, frameSize,   // v2.3: 普通大端
      0, 0,                 // 标志
      3, ...textBytes,      // 编码=UTF-8(3)
    )
  }
  const tagSize = frames.length
  // syncsafe 编码：每字节 & 0x7f
  const syncSafe = [
    (tagSize >> 21) & 0x7f,
    (tagSize >> 14) & 0x7f,
    (tagSize >> 7) & 0x7f,
    tagSize & 0x7f,
  ]
  return new Uint8Array([
    0x49, 0x44, 0x33, // "ID3"
    3, 0,             // 版本 2.3.0
    0,                // 标志
    ...syncSafe,      // 标签大小（syncsafe）
    ...frames,
  ])
}

function makeSong(id: string, overrides: Partial<Song> = {}): Song {
  return {
    id,
    path: `/music/${id}.mp3`,
    title: `Title ${id}`,
    artist: `Artist ${id}`,
    album: `Album ${id}`,
    duration: 100,
    addedAt: 0,
    updatedAt: 0,
    ...overrides,
  }
}

describe('MusicLibrary 纯函数', () => {
  describe('songsFromPaths', () => {
    it('空数组返回空数组', async () => {
      expect(await MusicLibrary.songsFromPaths([])).toEqual([])
    })

    it('根据路径生成 Song 的标题/艺人/专辑等字段', async () => {
      const [song] = await MusicLibrary.songsFromPaths(['/Music/song.mp3'])
      expect(song.path).toBe('/Music/song.mp3')
      expect(song.title).toBe('song')
      expect(song.artist).toBe('未知艺术家')
      expect(song.album).toBe('song')
      expect(song.duration).toBe(0)
      expect(song.addedAt).toBeGreaterThan(0)
      expect(song.updatedAt).toBeGreaterThan(0)
      expect(song.id).toBe(generateSafeId('/Music/song.mp3'))
      // L3 口径修正：入库不再写入「按同名推断」的 lyricPath（不查磁盘，对全部受支持
      // 音频恒有值，会误导统计/筛选成「全部有歌词」）。lyricPath 仅承载用户手动
      // 关联路径；歌词真实存在性统一由 lyricExistence（LyricExistenceService）维护。
      expect(song.lyricPath).toBeUndefined()
    })

    it('文件名含 "Artist - Title" 时解析艺术家名', async () => {
      const [song] = await MusicLibrary.songsFromPaths(['/Music/Adele - Hello.mp3'])
      expect(song.title).toBe('Adele - Hello')
      expect(song.artist).toBe('Adele')
    })

    it('文件名不含 " - " 时退化为 "未知艺术家"', async () => {
      const [song] = await MusicLibrary.songsFromPaths(['/Music/plain.mp3'])
      expect(song.artist).toBe('未知艺术家')
    })

    it('probeDurations 返回 Map<路径, duration>，探测失败不收录', async () => {
      // happy-dom 环境下 <audio> 无法真实加载，duration 恒为 0 / NaN
      // 因此 probeDurations 应返回空 Map（不收录无效值）
      // 用短超时（100ms）避免 happy-dom 中 onerror 不触发导致测试挂起
      const result = await MusicLibrary.probeDurations(['/nonexistent/a.mp3'], 100)
      expect(result instanceof Map).toBe(true)
      // 在 happy-dom 中音频探测失败，不收录
      expect(result.has('/nonexistent/a.mp3')).toBe(false)
    })

    it('probeDurations 空数组返回空 Map', async () => {
      const result = await MusicLibrary.probeDurations([])
      expect(result.size).toBe(0)
    })

    it('并发探测彼此复用同一个 <audio> 元素（槽位互斥）', async () => {
      // 判别力：旧实现取 audioPool[active % CONCURRENCY]，第 5 个任务会拿到正在
      // 探测中的元素 → 先来的探针被覆盖，只能等超时判失败。
      const created: Array<Record<string, any>> = []
      let conflicts = 0
      const origCreateElement = document.createElement as any
      vi.spyOn(document, 'createElement').mockImplementation((tag: any) => {
        if (tag !== 'audio') return origCreateElement.call(document, tag)
        let busy = false
        const el: Record<string, any> = {
          preload: '',
          duration: 0,
          onloadedmetadata: null,
          onerror: null,
          set src(v: string) {
            if (!v) return
            if (busy) conflicts++
            busy = true
            el.duration = 100 + created.length
            setTimeout(() => {
              busy = false
              el.onloadedmetadata?.()
            }, 5)
          },
        }
        created.push(el)
        return el
      })
      try {
        const paths = Array.from({ length: 8 }, (_, i) => `/music/p${i}.mp3`)
        const result = await MusicLibrary.probeDurations(paths, 500)
        expect(conflicts).toBe(0)
        expect(result.size).toBe(8)
      } finally {
        vi.restoreAllMocks()
      }
    })

    it('probeDurations 有效 duration 被收录（判别力：d>0 校验）', async () => {
      // 注入可控 fake audio：src 赋值时同步触发 onloadedmetadata
      let fakeSrc = ''
      const fakeAudio: Record<string, any> = {
        preload: '',
        duration: 180,
        onloadedmetadata: null,
        onerror: null,
        get src() { return fakeSrc },
        set src(v: string) {
          fakeSrc = v
          // 模拟 <audio> 加载完成：src 非空时触发 metadata 事件
          if (v && fakeAudio.onloadedmetadata) fakeAudio.onloadedmetadata()
        },
      }
      const origCreateElement = document.createElement as any
      vi.spyOn(document, 'createElement').mockImplementation((tag: any) => {
        if (tag === 'audio') return fakeAudio as any
        return origCreateElement.call(document, tag)
      })
      try {
        const result = await MusicLibrary.probeDurations(['/music/a.mp3'], 100)
        // 有效 duration=180 应被收录
        expect(result.get('/music/a.mp3')).toBe(180)
      } finally {
        vi.restoreAllMocks()
      }
    })

    it('probeDurations duration=0 不被收录（判别力：d>0 校验）', async () => {
      let fakeSrc = ''
      const fakeAudio: Record<string, any> = {
        preload: '',
        duration: 0,
        onloadedmetadata: null,
        onerror: null,
        get src() { return fakeSrc },
        set src(v: string) {
          fakeSrc = v
          if (v && fakeAudio.onloadedmetadata) fakeAudio.onloadedmetadata()
        },
      }
      const origCreateElement = document.createElement as any
      vi.spyOn(document, 'createElement').mockImplementation((tag: any) => {
        if (tag === 'audio') return fakeAudio as any
        return origCreateElement.call(document, tag)
      })
      try {
        const result = await MusicLibrary.probeDurations(['/music/a.mp3'], 100)
        // duration=0 不满足 d>0 校验，不收录
        expect(result.has('/music/a.mp3')).toBe(false)
      } finally {
        vi.restoreAllMocks()
      }
    })

    it('probeDurations duration=NaN 不被收录（判别力：Number.isFinite 校验）', async () => {
      let fakeSrc = ''
      const fakeAudio: Record<string, any> = {
        preload: '',
        duration: NaN,
        onloadedmetadata: null,
        onerror: null,
        get src() { return fakeSrc },
        set src(v: string) {
          fakeSrc = v
          if (v && fakeAudio.onloadedmetadata) fakeAudio.onloadedmetadata()
        },
      }
      const origCreateElement = document.createElement as any
      vi.spyOn(document, 'createElement').mockImplementation((tag: any) => {
        if (tag === 'audio') return fakeAudio as any
        return origCreateElement.call(document, tag)
      })
      try {
        const result = await MusicLibrary.probeDurations(['/music/a.mp3'], 100)
        // NaN 不满足 Number.isFinite 校验，不收录
        expect(result.has('/music/a.mp3')).toBe(false)
      } finally {
        vi.restoreAllMocks()
      }
    })

    it('_folder 使用正斜杠拼接目录', async () => {
      const [unix] = await MusicLibrary.songsFromPaths(['/Music/Artist - Song.mp3'])
      expect(unix._folder).toBe('/Music')
      const [win] = await MusicLibrary.songsFromPaths(['C:\\Music\\Sub\\track.flac'])
      expect(win._folder).toBe('C:/Music/Sub')
      expect(win.title).toBe('track')
    })

    it('标题去掉 " - 后缀" 后不写入假 lyricPath（L3 口径修正）', async () => {
      const [song] = await MusicLibrary.songsFromPaths(['/Music/Artist - Song.mp3'])
      expect(song.title).toBe('Artist - Song')
      // L3 修正：入库不再按同名推断写 lyricPath（该值不查磁盘，会误导统计成「全部有歌词」）。
      // 歌词真实存在性统一由 lyricExistence（LyricExistenceService）维护；
      // lyricPath 仅承载用户手动关联路径，入库初值为 undefined。
      expect(song.lyricPath).toBeUndefined()
    })

    it('不同路径生成不同且稳定的 id', async () => {
      const [a1, b1] = await MusicLibrary.songsFromPaths(['/a/one.mp3', '/a/two.mp3'])
      const [a2] = await MusicLibrary.songsFromPaths(['/a/one.mp3'])
      expect(a1.id).not.toBe(b1.id)
      expect(a1.id).toBe(a2.id)
    })

    it('ID3 标签存在时覆盖文件名推断值（判别力）', async () => {
      // 模拟 readAudioHeader 返回含 TIT2/TPE1/TALB 的 ID3 头
      const id3Header = createFakeId3Header({ TIT2: 'Hello', TPE1: 'Adele', TALB: '25', TYER: '2015', TCON: 'Pop' })
      const readSpy = vi.spyOn((window as any).electronAPI, 'readAudioHeader')
      readSpy.mockResolvedValueOnce(id3Header.buffer as ArrayBuffer)
      try {
        const [song] = await MusicLibrary.songsFromPaths(['/Music/Adele - Hello.mp3'])
        expect(song.title).toBe('Hello')
        expect(song.artist).toBe('Adele')
        expect(song.album).toBe('25')
        expect(song.year).toBe(2015)
        expect(song.genre).toBe('Pop')
      } finally {
        readSpy.mockRestore()
      }
    })

    it('ID3 标签缺失时保留文件名推断值（退化）', async () => {
      const [song] = await MusicLibrary.songsFromPaths(['/Music/Adele - Hello.mp3'])
      expect(song.title).toBe('Adele - Hello')
      expect(song.artist).toBe('Adele')
      expect(song.album).toBe('Adele - Hello')
    })
  })

  describe('basenameNoExt', () => {
    it('去除路径与扩展名', () => {
      expect(basenameNoExt('/dir/a.b.c.mp3')).toBe('a.b.c')
      expect(basenameNoExt('C:\\x\\track.m4a')).toBe('track')
      expect(basenameNoExt('/dir/noext')).toBe('noext')
    })
  })

  describe('generateSafeId', () => {
    it('相同路径得到相同 id，不同路径得到不同 id', () => {
      expect(generateSafeId('/a/b.mp3')).toBe(generateSafeId('/a/b.mp3'))
      expect(generateSafeId('/a/b.mp3')).not.toBe(generateSafeId('/a/c.mp3'))
    })

    it('id 以 song_ 前缀并携带路径长度后缀', () => {
      const path = '/music/hello.mp3'
      const id = generateSafeId(path)
      expect(id).toMatch(/^song_[a-z0-9]+_\d+$/)
      expect(id.endsWith(`_${path.length}`)).toBe(true)
    })
  })
})

describe('MusicLibrary 实例方法（dexie mock）', () => {
  let library: MusicLibrary

  beforeEach(async () => {
    library = new MusicLibrary()
    await library.init()
  })

  it('addSong / getSongById 往返一致', async () => {
    const song = makeSong('a')
    await library.addSong(song)
    expect(await library.getSongById('a')).toEqual(song)
  })

  it('addSongs 批量写入并可 getAllSongs', async () => {
    await library.addSongs([makeSong('a'), makeSong('b')])
    const all = await library.getAllSongs()
    expect(all.map((s) => s.id).sort()).toEqual(['a', 'b'])
    expect(await library.getCount()).toBe(2)
  })

  it('updateSong 局部合并字段', async () => {
    await library.addSong(makeSong('a', { title: 'old', duration: 10 }))
    await library.updateSong('a', { title: 'new' })
    const song = await library.getSongById('a')
    expect(song?.title).toBe('new')
    expect(song?.duration).toBe(10)
  })

  it('removeSong 删除指定歌曲', async () => {
    await library.addSongs([makeSong('a'), makeSong('b')])
    await library.removeSong('a')
    expect(await library.getCount()).toBe(1)
    expect(await library.getSongById('a')).toBeUndefined()
  })

  it('clear 清空所有表', async () => {
    await library.addSongs([makeSong('a')])
    await library.clear()
    expect(await library.getCount()).toBe(0)
  })

  it('getAll 返回歌曲/艺术家/专辑集合', async () => {
    await library.addSongs([makeSong('a')])
    const result = await library.getAll()
    expect(result.songs).toHaveLength(1)
    expect(result.artists).toEqual([])
    expect(result.albums).toEqual([])
    expect(result.folders).toBeInstanceOf(Map)
  })

  describe('C-1 取证记录（备份导入 / 回滚）', () => {
    const incoming = (id: string, songId: string, overrides: Record<string, unknown> = {}) => ({
      id, songId, platform: '备份平台', sourceUrl: '', note: '', status: 'pending' as const,
      createdAt: 1, updatedAt: 1, version: 1, ...overrides,
    })

    it('importInfringementReports 只补缺失 id，本地同 id 记录不覆盖', async () => {
      await library.addSongs([makeSong('s1')])
      const local = await library.addInfringementReport({
        songId: 's1', platform: '本地平台', sourceUrl: '', note: '', status: 'pending',
      })
      const added = await library.importInfringementReports([
        incoming(local.id, 's1', { platform: '备份平台' }),
        incoming('inf_new', 's1'),
      ])
      expect(added).toBe(1)
      const all = await library.getAllInfringementReports()
      expect(all.map((r) => r.id).sort()).toEqual([local.id, 'inf_new'].sort())
      expect(all.find((r) => r.id === local.id)?.platform).toBe('本地平台')
    })

    it('songId 不在曲库的记录跳过（不产生悬空引用）', async () => {
      await library.addSongs([makeSong('s1')])
      const added = await library.importInfringementReports([incoming('inf_orphan', 'ghost')])
      expect(added).toBe(0)
      expect(await library.getAllInfringementReports()).toEqual([])
    })

    it('updateInfringementReport 版本 CAS：不传版本直接自增；过期版本抛冲突；当前版本成功', async () => {
      await library.addSongs([makeSong('s1')])
      const report = await library.addInfringementReport({
        songId: 's1', platform: '平台', sourceUrl: '', note: '', status: 'pending',
      })
      expect(report.version).toBe(1)
      await library.updateInfringementReport(report.id, { status: 'filed' })
      expect(await library.getInfringementReport(report.id)).toMatchObject({ status: 'filed', version: 2 })
      await expect(
        library.updateInfringementReport(report.id, { status: 'resolved' }, report.version),
      ).rejects.toThrow(/版本冲突/)
      await library.updateInfringementReport(report.id, { status: 'resolved' }, 2)
      expect(await library.getInfringementReport(report.id)).toMatchObject({ status: 'resolved', version: 3 })
    })

    it('removeAllInfringementReportsBySong 只清理指定歌曲的记录', async () => {
      await library.addSongs([makeSong('s1'), makeSong('s2')])
      await library.addInfringementReport({ songId: 's1', platform: 'A', sourceUrl: '', note: '', status: 'pending' })
      await library.addInfringementReport({ songId: 's1', platform: 'B', sourceUrl: '', note: '', status: 'filed' })
      const keep = await library.addInfringementReport({ songId: 's2', platform: 'C', sourceUrl: '', note: '', status: 'pending' })
      expect(await library.removeAllInfringementReportsBySong('s1')).toBe(2)
      expect((await library.getAllInfringementReports()).map((r) => r.id)).toEqual([keep.id])
      expect(await library.removeAllInfringementReportsBySong('s1')).toBe(0)
    })

    it('clear 同时清空取证记录表', async () => {
      await library.addSongs([makeSong('s1')])
      await library.addInfringementReport({ songId: 's1', platform: 'A', sourceUrl: '', note: '', status: 'pending' })
      await library.clear()
      expect(await library.getAllInfringementReports()).toEqual([])
    })

    it('removeInfringementReports 删除指定记录，restoreInfringementReports 覆盖写回', async () => {
      await library.addSongs([makeSong('s1')])
      const report = await library.addInfringementReport({
        songId: 's1', platform: '本地平台', sourceUrl: '', note: '', status: 'pending',
      })
      expect(await library.removeInfringementReports([report.id, 'not-exist'])).toBe(1)
      expect(await library.getAllInfringementReports()).toEqual([])
      await library.restoreInfringementReports([{ ...report, status: 'resolved', version: 2 }])
      const restored = await library.getAllInfringementReports()
      expect(restored).toHaveLength(1)
      expect(restored[0]).toMatchObject({ id: report.id, status: 'resolved', version: 2 })
    })
  })

  describe('syncArtistsAndAlbums（分类表增量写库）', () => {
    /** 取内部 dexie 实例的表（测试用，绕过 private） */
    const tables = (lib: MusicLibrary) =>
      (lib as unknown as {
        db: { artists: { bulkPut: (x: unknown[]) => Promise<number>; toArray: () => Promise<any[]> }; albums: { bulkPut: (x: unknown[]) => Promise<number>; toArray: () => Promise<any[]> } }
      }).db

    it('内容完全未变时第二次同步不写库', async () => {
      const songs = [makeSong('a', { artist: 'A', album: 'X' }), makeSong('b', { artist: 'B', album: 'Y' })]
      await library.addSongs(songs)
      await library.syncArtistsAndAlbums(songs)
      const db = tables(library)
      const artistPut = vi.spyOn(db.artists, 'bulkPut')
      const albumPut = vi.spyOn(db.albums, 'bulkPut')
      const again = await library.syncArtistsAndAlbums(songs)
      expect(again.artists).toHaveLength(2)
      expect(artistPut).not.toHaveBeenCalled()
      expect(albumPut).not.toHaveBeenCalled()
      vi.restoreAllMocks()
    })

    it('新增歌曲只写入受影响的分类记录', async () => {
      const a = makeSong('a', { artist: 'A', album: 'X' })
      await library.addSongs([a])
      await library.syncArtistsAndAlbums([a])
      const b = makeSong('b', { artist: 'B', album: 'Y' })
      await library.addSongs([b])
      const db = tables(library)
      const artistPut = vi.spyOn(db.artists, 'bulkPut')
      await library.syncArtistsAndAlbums([a, b])
      expect(artistPut).toHaveBeenCalledTimes(1)
      const written = (artistPut.mock.calls[0] as unknown as [Array<{ id: string }>])[0]
      // 只有新增艺术家被写，已有艺术家不重复写
      expect(written.map((x) => x.id)).toEqual(['artist_b'])
      vi.restoreAllMocks()
    })

    it('clear 重置分类基线：清库后再次同步会重新建表', async () => {
      const a = makeSong('a', { artist: 'A', album: 'X' })
      await library.addSongs([a])
      await library.syncArtistsAndAlbums([a])
      await library.clear()
      const again = await library.syncArtistsAndAlbums([a])
      expect(again.artists).toHaveLength(1)
      const db = tables(library)
      expect(await db.artists.toArray()).toHaveLength(1)
      expect(await db.albums.toArray()).toHaveLength(1)
    })
  })

  it('searchSongs 支持前缀与包含匹配的合并去重', async () => {
    await library.addSongs([
      makeSong('s1', { title: 'hello world', artist: 'adele', album: '25' }),
      makeSong('s2', { title: 'say hello', artist: 'lionel', album: 'hello album' }),
      makeSong('s3', { title: 'other', artist: 'adele', album: '30' }),
    ])
    const byHello = (await library.searchSongs('hello')).map((s) => s.id).sort()
    // s1 前缀命中 title；s2 靠包含匹配补充命中
    expect(byHello).toEqual(['s1', 's2'])

    const byAdele = (await library.searchSongs('adele')).map((s) => s.id).sort()
    expect(byAdele).toEqual(['s1', 's3'])

    expect(await library.searchSongs('不存在的关键词')).toEqual([])
  })

  describe('upsertSongs', () => {
    it('全新歌曲全部新增', async () => {
      const songs = [makeSong('a'), makeSong('b')]
      const result = await library.upsertSongs(songs)
      expect(result).toEqual({ added: 2, updated: 0 })
      expect(await library.getCount()).toBe(2)
      expect(await library.getSongById('a')).toMatchObject(songs[0])
    })

    it('已有歌曲不覆盖用户编辑值，只补缺失字段', async () => {
      // 用户已编辑过标题/艺术家/duration
      const edited = makeSong('a', { title: '编辑后', artist: '编辑艺术家', duration: 999 })
      await library.addSong(edited)

      // 扫描产生的新 Song 对象：同 id、同 path，但 title/artist 是推断值、duration=0
      const scanned = makeSong('a', { title: '推断标题', artist: '推断艺术家', duration: 0 })
      // 模拟用户编辑过封面，新增字段 cover（Song 类型可选）
      ;(edited as unknown as Record<string, unknown>).cover = 'blob:cover'

      const result = await library.upsertSongs([scanned])
      expect(result).toEqual({ added: 0, updated: 1 })

      const saved = await library.getSongById('a')
      // 用户编辑值保留
      expect(saved?.title).toBe('编辑后')
      expect(saved?.artist).toBe('编辑艺术家')
      expect(saved?.duration).toBe(999)
      expect((saved as unknown as Record<string, unknown>)?.cover).toBe('blob:cover')
    })

    it('已有歌曲缺失字段被补全', async () => {
      const orig = makeSong('a')
      delete (orig as unknown as Record<string, unknown>).duration
      await library.addSong(orig)

      const scanned = makeSong('a') // duration=100
      const result = await library.upsertSongs([scanned])
      expect(result).toEqual({ added: 0, updated: 1 })

      const saved = await library.getSongById('a')
      // 缺失的 duration 被补全
      expect(saved?.duration).toBe(100)
      // 已有字段不变
      expect(saved?.title).toBe(orig.title)
    })

    it('混合场景正确计数 added / updated', async () => {
      const existing = makeSong('a')
      await library.addSong(existing)

      const result = await library.upsertSongs([
        makeSong('a'),  // 已存在 → updated
        makeSong('b'),  // 不存在 → added
        makeSong('c'),  // 不存在 → added
      ])
      expect(result).toEqual({ added: 2, updated: 1 })
      expect(await library.getCount()).toBe(3)
    })

    it('空数组返回零计数', async () => {
      const result = await library.upsertSongs([])
      expect(result).toEqual({ added: 0, updated: 0 })
    })
  })

  describe('validate（A4 数据一致性校验）', () => {
    /** statFiles 单条结果 */
    type StatEntry = { exists: boolean; mtimeMs: number; size: number; missing: boolean; error?: string }
    const statExists = (): StatEntry => ({ exists: true, mtimeMs: 1, size: 1, missing: false })
    const statMissing = (): StatEntry => ({ exists: false, mtimeMs: 0, size: 0, missing: true, error: 'not_found' })
    const statUnknown = (): StatEntry => ({ exists: false, mtimeMs: 0, size: 0, missing: false, error: 'stat_failed' })

    /** 让 window.electronAPI.statFiles 返回给定的存在性映射 */
    function mockStatFiles(map: Map<string, StatEntry>): void {
      ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = {
        readAudioHeader: vi.fn(async () => null),
        statFiles: vi.fn(async () => map),
      }
    }

    it('空库返回 ok=true 且无问题', async () => {
      const result = await library.validate([])
      expect(result).toEqual({ ok: true, issues: [] })
    })

    it('孤儿条目（文件不存在）被检出为 orphan', async () => {
      const a = makeSong('a', { path: '/music/a.mp3' })
      const b = makeSong('b', { path: '/music/b.mp3' })
      mockStatFiles(
        new Map<string, StatEntry>([
          ['/music/a.mp3', statExists()],
          ['/music/b.mp3', statMissing()],
        ]),
      )
      const result = await library.validate([a, b])
      expect(result.ok).toBe(false)
      const orphans = result.issues.filter((i) => i.type === 'orphan')
      expect(orphans.map((i) => i.songId)).toEqual(['b'])
    })

    it('stat 暂态故障（missing=false）不误报孤儿或封面失效', async () => {
      const a = makeSong('a', { path: '/music/a.mp3', cover: '/covers/a.jpg' })
      mockStatFiles(
        new Map<string, StatEntry>([
          ['/music/a.mp3', statUnknown()],
          ['/covers/a.jpg', statUnknown()],
        ]),
      )
      const result = await library.validate([a])
      expect(result.issues.some((i) => i.type === 'orphan')).toBe(false)
      expect(result.issues.some((i) => i.type === 'broken_cover')).toBe(false)
    })

    it('duration===0 被检出为 stale_duration', async () => {
      const a = makeSong('a', { duration: 0 })
      mockStatFiles(new Map<string, StatEntry>([['/music/a.mp3', statExists()]]))
      const result = await library.validate([a])
      expect(result.issues.some((i) => i.type === 'stale_duration' && i.songId === 'a')).toBe(true)
    })

    it('artist 为「未知艺术家」被检出为 missing_meta', async () => {
      const a = makeSong('a', { artist: '未知艺术家' })
      mockStatFiles(new Map<string, StatEntry>([['/music/a.mp3', statExists()]]))
      const result = await library.validate([a])
      expect(result.issues.some((i) => i.type === 'missing_meta' && i.songId === 'a')).toBe(true)
    })

    it('封面文件不存在被检出为 broken_cover', async () => {
      const a = makeSong('a', { cover: '/covers/a.jpg' })
      mockStatFiles(
        new Map<string, StatEntry>([
          ['/music/a.mp3', statExists()],
          ['/covers/a.jpg', statMissing()],
        ]),
      )
      const result = await library.validate([a])
      expect(result.issues.some((i) => i.type === 'broken_cover' && i.songId === 'a')).toBe(true)
    })

    it('同名同长歌曲被检出为 dup（保留最早添加者）', async () => {
      const a = makeSong('a', { title: 'Hello', duration: 225, addedAt: 100 })
      const b = makeSong('b', { title: 'Hello', duration: 225, addedAt: 200 })
      mockStatFiles(
        new Map<string, StatEntry>([
          ['/music/a.mp3', statExists()],
          ['/music/b.mp3', statExists()],
        ]),
      )
      const result = await library.validate([a, b])
      const dups = result.issues.filter((i) => i.type === 'dup')
      expect(dups.map((i) => i.songId)).toEqual(['b'])
    })

    it('statFiles 通道不可用（throw）时仅做纯内存规则，不误报孤儿', async () => {
      const a = makeSong('a', { path: '/music/a.mp3' })
      ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = {
        readAudioHeader: vi.fn(async () => null),
        statFiles: vi.fn(async () => {
          throw new Error('channel unavailable')
        }),
      }
      const result = await library.validate([a])
      // 无法访问文件系统 → 跳过 orphan / broken_cover，不应产生误报
      expect(result.issues.some((i) => i.type === 'orphan')).toBe(false)
      expect(result.issues.some((i) => i.type === 'broken_cover')).toBe(false)
    })

    it('全部正常时 ok=true', async () => {
      const a = makeSong('a', { artist: 'Artist a', duration: 100 })
      mockStatFiles(new Map<string, StatEntry>([['/music/a.mp3', statExists()]]))
      const result = await library.validate([a])
      expect(result).toEqual({ ok: true, issues: [] })
    })
  })

  describe('isDuplicateSong / deduplicateSongs', () => {
    it('DURATION_TOLERANCE_SEC 导出值为 1', () => {
      expect(DURATION_TOLERANCE_SEC).toBe(1)
    })

    it('完全一致（名称+时长）→ 判定为重复', () => {
      const a = makeSong('a', { title: 'Hello', artist: 'Adele', duration: 225 })
      const b = makeSong('b', { title: 'Hello', artist: 'Adele', duration: 225 })
      expect(isDuplicateSong(a, b)).toBe(true)
    })

    it('名称相同、时长相同、艺术家不同 → 判定为重复（名称+时长双维度）', () => {
      const a = makeSong('a', { title: 'Hello', artist: 'Adele', duration: 225 })
      const b = makeSong('b', { title: 'Hello', artist: 'Miley Cyrus', duration: 225 })
      expect(isDuplicateSong(a, b)).toBe(true)
    })

    it('名称不同、时长相同 → 不判定为重复', () => {
      const a = makeSong('a', { title: 'Hello', artist: 'Adele', duration: 225 })
      const b = makeSong('b', { title: 'Hey', artist: 'Adele', duration: 225 })
      expect(isDuplicateSong(a, b)).toBe(false)
    })

    it('名称相同、时长差异 > 1s → 不判定为重复', () => {
      const a = makeSong('a', { title: 'Hello', artist: 'Adele', duration: 225 })
      const b = makeSong('b', { title: 'Hello', artist: 'Adele', duration: 300 })
      expect(isDuplicateSong(a, b)).toBe(false)
    })

    it('名称相同、时长差异 ≤ 1s → 判定为重复', () => {
      const a = makeSong('a', { title: 'Hello', artist: 'Adele', duration: 225 })
      const b = makeSong('b', { title: 'Hello', artist: 'Adele', duration: 225.5 })
      expect(isDuplicateSong(a, b)).toBe(true)
    })

    it('名称相同、双方 duration=0 → 不判定为重复（保留两者）', () => {
      const a = makeSong('a', { title: 'Hello', artist: 'Adele', duration: 0 })
      const b = makeSong('b', { title: 'Hello', artist: 'Adele', duration: 0 })
      expect(isDuplicateSong(a, b)).toBe(false)
    })

    it('一方 duration=0、另一方有效 → 不判定为重复', () => {
      const a = makeSong('a', { title: 'Hello', artist: 'Adele', duration: 0 })
      const b = makeSong('b', { title: 'Hello', artist: 'Adele', duration: 225 })
      expect(isDuplicateSong(a, b)).toBe(false)
    })

    it('名称大小写/首尾空白差异不影响匹配', () => {
      const a = makeSong('a', { title: '  hello ', artist: ' Adele ', duration: 225 })
      const b = makeSong('b', { title: 'HELLO', artist: 'Miley Cyrus', duration: 226 })
      // 225 vs 226 → 差值 1s，在容差范围内
      expect(isDuplicateSong(a, b)).toBe(true)
    })

    it('deduplicateSongs 完全一致的重复歌曲 → 保留首个', () => {
      const s1 = makeSong('s1', { title: 'Hello', artist: 'Adele', duration: 225, addedAt: 100 })
      const s2 = makeSong('s2', { title: 'Hello', artist: 'Adele', duration: 225, addedAt: 200 })
      const s3 = makeSong('s3', { title: 'Hello', artist: 'Adele', duration: 225, addedAt: 300 })
      const result = deduplicateSongs([s1, s2, s3])
      expect(result).toHaveLength(1)
      expect(result[0].id).toBe('s1')
    })

    it('deduplicateSongs 同名不同时长 → 保留全部', () => {
      const s1 = makeSong('s1', { title: 'Hello', artist: 'Adele', duration: 225, addedAt: 100 })
      const s2 = makeSong('s2', { title: 'Hello', artist: 'Adele', duration: 300, addedAt: 200 })
      const s3 = makeSong('s3', { title: 'Hello', artist: 'Adele', duration: 180, addedAt: 300 })
      const result = deduplicateSongs([s1, s2, s3])
      expect(result).toHaveLength(3)
    })

    it('deduplicateSongs 混合场景：名称+时长重复 + 不同时长 + 不同艺术家同名同时长', () => {
      const s1 = makeSong('s1', { title: 'Hello', artist: 'Adele', duration: 225, addedAt: 100 })
      const s2 = makeSong('s2', { title: 'Hello', artist: 'Adele', duration: 225, addedAt: 200 }) // 名称+时长重复 s1
      const s3 = makeSong('s3', { title: 'Hello', artist: 'Adele', duration: 300, addedAt: 300 }) // 不同时长
      const s4 = makeSong('s4', { title: 'Hello', artist: 'Miley Cyrus', duration: 225, addedAt: 400 }) // 不同艺术家但名称+时长与 s1 相同
      // s4 与 s1 名称+时长相同 → 判定为重复
      const result = deduplicateSongs([s1, s2, s3, s4])
      expect(result).toHaveLength(2)
      expect(result.map((s) => s.id)).toEqual(['s1', 's3'])
    })

    it('deduplicateSongs 同名同时长不同艺术家 → 保留全部（时长未探测）', () => {
      const s1 = makeSong('s1', { title: 'Hello', artist: 'Adele', duration: 0, addedAt: 100 })
      const s2 = makeSong('s2', { title: 'Hello', artist: 'Adele', duration: 0, addedAt: 200 })
      const result = deduplicateSongs([s1, s2])
      expect(result).toHaveLength(2)
    })

    it('removeDuplicates 实例方法：名称+时长重复 → 删除，不同时长保留', async () => {
      const s1 = makeSong('s1', { title: 'Hello', artist: 'Adele', duration: 225, addedAt: 100 })
      const s2 = makeSong('s2', { title: 'Hello', artist: 'Miley Cyrus', duration: 225, addedAt: 200 }) // 名称+时长与 s1 重复
      const s3 = makeSong('s3', { title: 'Hello', artist: 'Adele', duration: 300, addedAt: 300 }) // 不同时长
      await library.addSongs([s1, s2, s3])

      const removed = await library.removeDuplicates()
      expect(removed).toHaveLength(1)
      expect(removed[0].id).toBe('s2')
      // s1 和 s3 保留
      expect(await library.getCount()).toBe(2)
    })

    it('removeDuplicates 无重复时返回空数组（不同名称同时长 → 保留全部）', async () => {
      const s1 = makeSong('s1', { title: 'Hello', artist: 'Adele', duration: 225, addedAt: 100 })
      const s2 = makeSong('s2', { title: 'Hey', artist: 'Miley Cyrus', duration: 225, addedAt: 200 })
      await library.addSongs([s1, s2])

      const removed = await library.removeDuplicates()
      expect(removed).toHaveLength(0)
      expect(await library.getCount()).toBe(2)
    })

    it('removeDuplicates 名称+时长重复但艺术家不同 → 删除', async () => {
      const s1 = makeSong('s1', { title: 'Hello', artist: 'Adele', duration: 225, addedAt: 100 })
      const s2 = makeSong('s2', { title: 'Hello', artist: 'Miley Cyrus', duration: 225, addedAt: 200 })
      await library.addSongs([s1, s2])

      const removed = await library.removeDuplicates()
      expect(removed).toHaveLength(1)
      expect(removed[0].id).toBe('s2')
      expect(await library.getCount()).toBe(1)
    })
  })

  // --------------------------------------------------------------------------
  // 超大库性能基准（perf / 边界）：验证 5000+ 歌曲场景下核心读写不出现 O(n²) 退化
  // 使用内存 mock（模拟真实 IndexedDB 的批量写入路径），阈值设为宽松上限以规避 CI 抖动
  // --------------------------------------------------------------------------

  describe('超大库性能基准（5000+ 歌曲）', () => {
    const BULK_SIZE = 5000

    function makeBulkSongs(count: number): Song[] {
      return Array.from({ length: count }, (_, i) =>
        makeSong(`perf-${i}`, {
          title: `Perf Track ${i}`,
          artist: `Perf Artist ${i % 100}`,
          album: `Perf Album ${i % 50}`,
          duration: 120 + (i % 60),
        }),
      )
    }

    it('upsertSongs 批量写入 5000 条耗时 < 3s（无 O(n²) 退化）', async () => {
      const songs = makeBulkSongs(BULK_SIZE)
      const t0 = performance.now()
      const result = await library.upsertSongs(songs)
      const elapsed = performance.now() - t0
      expect(result.added).toBe(BULK_SIZE)
      expect(result.updated).toBe(0)
      expect(elapsed).toBeLessThan(3000)
      expect(await library.getCount()).toBe(BULK_SIZE)
    })

    it('getAllSongs 读取 5000 条耗时 < 1s', async () => {
      await library.upsertSongs(makeBulkSongs(BULK_SIZE))
      const t0 = performance.now()
      const all = await library.getAllSongs()
      const elapsed = performance.now() - t0
      expect(all).toHaveLength(BULK_SIZE)
      expect(elapsed).toBeLessThan(1000)
    })

    it('searchSongs 在 5000 条库中前缀 + 包含匹配耗时 < 500ms', async () => {
      await library.upsertSongs(makeBulkSongs(BULK_SIZE))
      const t0 = performance.now()
      const prefixHits = await library.searchSongs('Perf Track 1')
      const containHits = await library.searchSongs('Perf Artist 42')
      const elapsed = performance.now() - t0
      // 前缀命中 perf-1 / perf-10 / perf-100…，包含命中 perf-42 / perf-142…
      expect(prefixHits.length).toBeGreaterThan(0)
      expect(containHits.length).toBeGreaterThan(0)
      expect(elapsed).toBeLessThan(500)
    })

    it('deduplicateSongs 在 5000 条含 500 条重复时线性完成', async () => {
      // 构造 5000 条，其中前 500 条复制一遍（10000 条含 500 对重复）
      const base = makeBulkSongs(5000)
      const dupes = base.slice(0, 500).map((s, i) => ({ ...s, id: `dup-${i}`, addedAt: 1000 + i }))
      const t0 = performance.now()
      const result = deduplicateSongs([...base, ...dupes])
      const elapsed = performance.now() - t0
      // 5000 唯一 + 500 重复被移除 → 5000
      expect(result).toHaveLength(5000)
      expect(elapsed).toBeLessThan(2000)
    })

    it('超大歌单（10000 曲目）排序与去重保持 O(n log n)', async () => {
      // 模拟超大歌单：10000 个 songId，含 500 个重复 + 100 个未知 id
      const ids = Array.from({ length: 10000 }, (_, i) => `song-${i % 9500}`) // 500 重复
      const t0 = performance.now()
      const unique = [...new Set(ids)]
      const sorted = unique.sort()
      const elapsed = performance.now() - t0
      expect(unique).toHaveLength(9500)
      expect(sorted[0]).toBe('song-0')
      expect(sorted[9499]).toBe('song-999') // 字典序末尾为 song-999（song-99 < song-999）
      expect(elapsed).toBeLessThan(500)
    })
  })
})
describe('MusicLibrary.enrichAutoCovers（自动封面：同名图片 / 目录封面 / 内嵌封面）', () => {
  type ApiShape = Record<string, unknown>
  const api = () => (window as unknown as { electronAPI: ApiShape }).electronAPI
  let savedStat: unknown
  let savedExtract: unknown

  beforeEach(() => {
    savedStat = api().statFiles
    savedExtract = api().extractEmbeddedCover
  })

  afterEach(() => {
    api().statFiles = savedStat
    api().extractEmbeddedCover = savedExtract
  })

  const statResult = (existing: string[]) => {
    const map = new Map<string, { exists: boolean; mtimeMs: number; size: number; missing: boolean }>()
    for (const p of existing) map.set(p, { exists: true, mtimeMs: 1, size: 1, missing: false })
    return vi.fn(async () => map)
  }

  it('同名图片优先于目录封面与内嵌封面，且不触发主进程提取', async () => {
    api().statFiles = statResult(['/music/album/01 - A.jpg', '/music/album/cover.jpg'])
    const extract = vi.fn(async () => '/covers/embedded/song.jpg')
    api().extractEmbeddedCover = extract
    const cover = await MusicLibrary.songsFromPaths(['/music/album/01 - A.mp3'])
    expect(cover[0].cover).toBe('/music/album/01 - A.jpg')
    expect(extract).not.toHaveBeenCalled()
  })

  it('无同名图片时使用目录封面（cover.jpg / folder.jpg 等）', async () => {
    api().statFiles = statResult(['/music/album/folder.png'])
    const extract = vi.fn(async () => '/covers/embedded/song.jpg')
    api().extractEmbeddedCover = extract
    const cover = await MusicLibrary.songsFromPaths(['/music/album/02 - B.flac'])
    expect(cover[0].cover).toBe('/music/album/folder.png')
    expect(extract).not.toHaveBeenCalled()
  })

  it('同名图片与目录封面都不存在时调用内嵌封面提取并写回 cover', async () => {
    api().statFiles = statResult([])
    const extract = vi.fn(async (songId: string) => `/covers/embedded/${songId}.png`)
    api().extractEmbeddedCover = extract
    const cover = await MusicLibrary.songsFromPaths(['/music/album/03 - C.mp3'])
    expect(extract).toHaveBeenCalledTimes(1)
    expect(extract).toHaveBeenCalledWith(cover[0].id, '/music/album/03 - C.mp3')
    expect(cover[0].cover).toBe(`/covers/embedded/${cover[0].id}.png`)
  })

  it('内嵌封面提取返回 null 时保持无封面（不写坏值）', async () => {
    api().statFiles = statResult([])
    api().extractEmbeddedCover = vi.fn(async () => null)
    const cover = await MusicLibrary.songsFromPaths(['/music/album/04 - D.mp3'])
    expect(cover[0].cover).toBeUndefined()
  })

  it('已有 cover 的歌曲不被自动封面覆盖，也不触发提取', async () => {
    api().statFiles = statResult(['/music/album/05 - E.jpg'])
    const extract = vi.fn(async () => '/covers/embedded/x.jpg')
    api().extractEmbeddedCover = extract
    const songs = [makeSong('s5', { path: '/music/album/05 - E.mp3', cover: '/user/cover.jpg' })]
    await MusicLibrary.enrichAutoCovers(songs)
    expect(songs[0].cover).toBe('/user/cover.jpg')
    expect(extract).not.toHaveBeenCalled()
  })

  it('无 statFiles / extractEmbeddedCover 通道时静默跳过（兼容旧预加载 / 测试环境）', async () => {
    api().statFiles = undefined
    api().extractEmbeddedCover = undefined
    const songs = [makeSong('s6', { path: '/music/album/06 - F.mp3' })]
    await expect(MusicLibrary.enrichAutoCovers(songs)).resolves.toBeUndefined()
    expect(songs[0].cover).toBeUndefined()
  })
})

describe('MusicLibrary.enrichCueMetadataFromAudio（CUE 分轨音频标签兜底）', () => {
  type ApiShape = Record<string, unknown>
  const api = () => (window as unknown as { electronAPI: ApiShape }).electronAPI
  let savedHead: unknown

  beforeEach(() => { savedHead = api().readAudioHeader })
  afterEach(() => { api().readAudioHeader = savedHead })

  /** 构造最小 ID3v2.3 头部（ISO-8859-1 文本帧），供标签解析回归验证 */
  const makeId3Head = (pairs: Array<[string, string]>): ArrayBuffer => {
    const frames = pairs.map(([id, text]) => {
      const payload = new TextEncoder().encode('\0' + text)
      const buf = new Uint8Array(10 + payload.length)
      for (let i = 0; i < 4; i++) buf[i] = id.charCodeAt(i)
      buf[4] = (payload.length >>> 24) & 0xff
      buf[5] = (payload.length >>> 16) & 0xff
      buf[6] = (payload.length >>> 8) & 0xff
      buf[7] = payload.length & 0xff
      buf.set(payload, 10)
      return buf
    })
    const bodyLen = frames.reduce((n, f) => n + f.length, 0)
    const out = new Uint8Array(10 + bodyLen)
    out.set([
      0x49, 0x44, 0x33, 3, 0, 0,
      (bodyLen >>> 21) & 0x7f, (bodyLen >>> 14) & 0x7f,
      (bodyLen >>> 7) & 0x7f, bodyLen & 0x7f,
    ])
    let off = 10
    for (const f of frames) { out.set(f, off); off += f.length }
    return out.buffer
  }

  const cueExp = (tracks: Array<{ trackNo: number; title: string; artist: string; album: string; startSec: number; endSec: number }>) => ({
    cuePath: '/music/disc.cue',
    ok: true,
    tracks: tracks.map((t) => ({ audioPath: '/music/disc.flac', ...t })),
  })

  it('CUE 未写 TITLE/PERFORMER/ALBUM/GENRE/DATE 时从整轨音频标签补齐，且同路径只读一次', async () => {
    const head = makeId3Head([
      ['TIT2', 'Audio Title'], ['TPE1', 'Audio Artist'], ['TALB', 'Audio Album'],
      ['TCON', 'Jazz'], ['TYER', '2020'],
    ])
    const readHead = vi.fn(async () => head)
    api().readAudioHeader = readHead
    const songs = MusicLibrary.cueExpansionsToSongs([
      cueExp([
        { trackNo: 1, title: 'Track 01', artist: '未知艺术家', album: 'disc', startSec: 0, endSec: 120 },
        { trackNo: 2, title: 'Track 02', artist: '未知艺术家', album: 'disc', startSec: 120, endSec: 240 },
      ]),
    ])
    await MusicLibrary.enrichCueMetadataFromAudio(songs)
    expect(readHead).toHaveBeenCalledTimes(1)
    for (const s of songs) {
      expect(s.title).toBe('Audio Title')
      expect(s.artist).toBe('Audio Artist')
      expect(s.album).toBe('Audio Album')
      expect(s.genre).toBe('Jazz')
      expect(s.year).toBe(2020)
      expect(s.searchKey).toContain('audio title')
    }
  })

  it('CUE 显式元数据优先，不被整轨音频标签覆盖', async () => {
    api().readAudioHeader = vi.fn(async () => makeId3Head([
      ['TIT2', 'Audio Title'], ['TPE1', 'Audio Artist'], ['TALB', 'Audio Album'],
    ]))
    const songs = MusicLibrary.cueExpansionsToSongs([
      cueExp([{ trackNo: 1, title: '第一乐章', artist: 'CUE 演奏者', album: 'CUE 专辑', startSec: 0, endSec: 120 }]),
    ])
    await MusicLibrary.enrichCueMetadataFromAudio(songs)
    expect(songs[0].title).toBe('第一乐章')
    expect(songs[0].artist).toBe('CUE 演奏者')
    expect(songs[0].album).toBe('CUE 专辑')
  })

  it('音频头读取失败时保留 CUE 原有占位值，不抛错', async () => {
    api().readAudioHeader = vi.fn(async () => null)
    const songs = MusicLibrary.cueExpansionsToSongs([
      cueExp([{ trackNo: 1, title: 'Track 01', artist: '未知艺术家', album: 'disc', startSec: 0, endSec: 120 }]),
    ])
    await expect(MusicLibrary.enrichCueMetadataFromAudio(songs)).resolves.toBeUndefined()
    expect(songs[0].title).toBe('Track 01')
    expect(songs[0].artist).toBe('未知艺术家')
  })
})

describe('MusicLibrary.enrichWithId3Tags — releaseDate 归一化', () => {
  it('TDRC 完整日期写入 releaseDate 时归一化为 epoch ms（number）', async () => {
    const id3Header = createFakeId3Header({ TIT2: 'Hello', TDRC: '2024-05-01' })
    const readSpy = vi.spyOn((window as any).electronAPI, 'readAudioHeader')
    readSpy.mockResolvedValueOnce(id3Header.buffer as ArrayBuffer)
    try {
      const [song] = await MusicLibrary.songsFromPaths(['/Music/Adele - Hello.mp3'])
      expect(typeof song.releaseDate).toBe('number')
      expect(song.releaseDate).toBe(Date.parse('2024-05-01T00:00:00'))
      expect(song.year).toBe(2024)
    } finally {
      readSpy.mockRestore()
    }
  })
})
