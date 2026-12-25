/**
 * smartPlaylist 派生引擎单测
 *
 * 覆盖：筛选派生、排序维度、limit 截断、recent 退化、手动/智能共存、
 * 空规则命中全曲库、稳定排序（同权重按 id 定序）。
 */
import { describe, it, expect, vi } from 'vitest'
import type { Song } from '@/types'
import { deriveSmartSongs, resolvePlaylistSongs, toRecentOrderById } from '@/services/smartPlaylist'

// buildRecentOrder 隔离：统计未启用时 PluginManager.isEnabled('stats')=false → 返回 undefined。
// vi.mock 提升到模块顶层（vitest 会 hoist，但顶层写法无未来报错隐患）。
vi.mock('@/plugins/PluginManager', () => ({
  PluginManager: { getInstance: () => ({ isEnabled: () => false, getPlugin: () => null }) },
}))
import { EMPTY_FILTER, OTHER_FOLDER } from '@/utils/libraryFilter'

function mkSong(over: Partial<Song> & { id: string; title: string }): Song {
  return {
    artist: '默认歌手',
    album: '默认专辑',
    duration: 100,
    addedAt: 1000,
    updatedAt: 2000,
    ...over,
  } as Song
}

describe('deriveSmartSongs', () => {
  const songs = [
    mkSong({ id: 'a', title: 'Alpha', artist: 'Alice', genre: 'pop', duration: 100 }),
    mkSong({ id: 'b', title: 'Bravo', artist: 'Bob', genre: 'rock', duration: 200 }),
    mkSong({ id: 'c', title: 'Charlie', artist: 'Alice', genre: 'pop', duration: 300 }),
    mkSong({ id: 'd', title: 'Delta', artist: 'Dave', genre: 'jazz', duration: 50 }),
  ]

  it('空规则命中全曲库（智能"全曲库"视图）', () => {
    const out = deriveSmartSongs(songs, { filter: EMPTY_FILTER, sort: 'title' })
    expect(out.map((s) => s.id)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('按流派筛选（复用 libraryFilter AND 语义）', () => {
    const out = deriveSmartSongs(songs, { filter: { genre: 'pop' }, sort: 'title' })
    expect(out.map((s) => s.id)).toEqual(['a', 'c'])
  })

  it('多条件 AND：流派 + 时长下限', () => {
    const out = deriveSmartSongs(songs, { filter: { genre: 'pop', minDurationSec: 150 }, sort: 'title' })
    expect(out.map((s) => s.id)).toEqual(['c'])
  })

  it('recent 排序优先用传入的 recentOrder（最近在前）', () => {
    const out = deriveSmartSongs(songs, { filter: EMPTY_FILTER, sort: 'recent' }, new Map([
      ['d', 100], ['b', 900], ['a', 500], ['c', 300],
    ]))
    expect(out.map((s) => s.id)).toEqual(['b', 'a', 'c', 'd'])
  })

  it('recent 缺省退化 updatedAt → addedAt（统计未启用时仍确定）', () => {
    const custom = songs.map((s) => ({ ...s, updatedAt: 1, addedAt: 1 }))
    const out = deriveSmartSongs(custom, { filter: EMPTY_FILTER, sort: 'recent' })
    // 全部权重相同 → 稳定按 id 定序
    expect(out.map((s) => s.id)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('duration 降序', () => {
    const out = deriveSmartSongs(songs, { filter: EMPTY_FILTER, sort: 'duration' })
    expect(out.map((s) => s.id)).toEqual(['c', 'b', 'a', 'd'])
  })

  it('artist 字母序（同歌手内按标题）', () => {
    const out = deriveSmartSongs(songs, { filter: EMPTY_FILTER, sort: 'artist' })
    // Alice(a,c) → Bob(b) → Dave(d)
    expect(out.map((s) => s.id)).toEqual(['a', 'c', 'b', 'd'])
  })

  it('limit 截断取前 N', () => {
    const out = deriveSmartSongs(songs, { filter: EMPTY_FILTER, sort: 'title', limit: 2 })
    expect(out.map((s) => s.id)).toEqual(['a', 'b'])
  })

  it('有歌词规则使用歌词真实态解析器，而非 song.lyricPath 推断字段', () => {
    const withLegacyPath = [
      mkSong({ id: 'a', title: 'Alpha', lyricPath: 'E:/Music/Alpha.lrc' }),
      mkSong({ id: 'b', title: 'Bravo', lyricPath: 'E:/Music/Bravo.lrc' }),
      mkSong({ id: 'c', title: 'Charlie' }),
    ]
    const status = (s: Song) => (s.id === 'b' ? 'has' : s.id === 'a' ? 'missing' : 'unknown')
    const out = deriveSmartSongs(
      withLegacyPath,
      { filter: { hasLyric: true }, sort: 'title' },
      undefined,
      [],
      status,
    )
    expect(out.map((s) => s.id)).toEqual(['b'])
    const noLyric = deriveSmartSongs(
      withLegacyPath,
      { filter: { noLyric: true }, sort: 'title' },
      undefined,
      [],
      status,
    )
    expect(noLyric.map((s) => s.id)).toEqual(['a'])
  })

  it('文件夹维度与 folderRoots 同源：OTHER_FOLDER 仅命中不在已配置文件夹内的歌曲', () => {
    const located = [
      mkSong({ id: 'in', title: 'In', path: 'E:/Music/a.mp3' }),
      mkSong({ id: 'out', title: 'Out', path: 'E:/Other/b.mp3' }),
    ]
    const other = deriveSmartSongs(
      located,
      { filter: { folder: OTHER_FOLDER }, sort: 'title' },
      undefined,
      ['E:/Music'],
    )
    expect(other.map((s) => s.id)).toEqual(['out'])
    const inFolder = deriveSmartSongs(
      located,
      { filter: { folder: 'E:/Music' }, sort: 'title' },
      undefined,
      ['E:/Music'],
    )
    expect(inFolder.map((s) => s.id)).toEqual(['in'])
  })
})

describe('resolvePlaylistSongs（手动/智能共存）', () => {
  const songs = [
    mkSong({ id: 'a', title: 'Alpha', artist: 'Alice' }),
    mkSong({ id: 'b', title: 'Bravo', artist: 'Bob' }),
    mkSong({ id: 'c', title: 'Charlie', artist: 'Alice' }),
  ]

  it('手动歌单：按 songIds 原序返回（现状不变）', () => {
    const out = resolvePlaylistSongs({ songIds: ['c', 'a'], rule: undefined }, songs)
    expect(out.map((s) => s.id)).toEqual(['c', 'a'])
  })

  it('手动歌单：失效引用被过滤（未知 id 丢弃）', () => {
    const out = resolvePlaylistSongs({ songIds: ['b', 'missing', 'a'], rule: undefined }, songs)
    expect(out.map((s) => s.id)).toEqual(['b', 'a'])
  })

  it('智能歌单：按 rule 派生（不读 songIds）', () => {
    const out = resolvePlaylistSongs(
      { songIds: [], rule: { filter: { artist: 'Alice' }, sort: 'title' } },
      songs,
    )
    expect(out.map((s) => s.id)).toEqual(['a', 'c'])
  })

  it('空 playlist 返回空数组', () => {
    expect(resolvePlaylistSongs(undefined, songs)).toEqual([])
  })
})

describe('toRecentOrderById', () => {
  const songs = [
    mkSong({ id: 'a', title: 'Alpha', path: '/x/a.mp3' }),
    mkSong({ id: 'b', title: 'Bravo', path: '/x/b.mp3' }),
    mkSong({ id: 'c', title: 'Charlie', path: '/x/c.mp3' }),
  ]

  it('path→lastPlayed 翻译为 songId→时间戳', () => {
    const pathOrder = new Map<string, number>([['a', 0], ['/x/a.mp3', 1000], ['/x/b.mp3', 2000]])
    const out = toRecentOrderById(pathOrder, songs)
    expect(out?.get('a')).toBe(1000)
    expect(out?.get('b')).toBe(2000)
    // 无统计的 song 不入序（c）
    expect(out?.has('c')).toBe(false)
  })

  it('Record 形态同样翻译', () => {
    const out = toRecentOrderById({ '/x/a.mp3': 500 }, songs)
    expect(out?.get('a')).toBe(500)
  })

  it('undefined / 空序 返回 undefined（recent 退化到 updatedAt）', () => {
    expect(toRecentOrderById(undefined, songs)).toBeUndefined()
    expect(toRecentOrderById(new Map(), songs)).toBeUndefined()
  })
})

describe('buildRecentOrder', () => {
  it('统计未启用时返回 undefined（recent 排序退化，不抛错）', async () => {
    const { buildRecentOrder } = await import('@/services/smartPlaylist')
    expect(buildRecentOrder()).toBeUndefined()
  })
})
