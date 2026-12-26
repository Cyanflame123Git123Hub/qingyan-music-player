/**
 * 歌词库三态筛选单一真源单测（§9.14）
 *
 * 判别力：
 * - `linked` 仅认磁盘真实态 has，`missing` 仅认已探测 missing，unknown 不误判为缺失
 * - 与音乐库 `filterSongs(..., { noLyric: true }, [], resolver)` 同口径
 * - 搜索词与三态为 AND 组合；三态计数为全库口径
 */
import { describe, it, expect } from 'vitest'
import type { Song } from '@/types'
import { filterSongs } from '@/utils/libraryFilter'
import {
  countLyricLinkFilters,
  DEFAULT_LYRIC_LINK_FILTER,
  filterLyricLibrarySongs,
  lyricStatusOf,
  type LyricExistenceLookup,
} from '@/utils/lyricLibraryFilter'

function makeSong(id: string): Song {
  return {
    id,
    path: `/music/${id}.mp3`,
    title: `Title ${id}`,
    artist: 'Artist',
    album: 'Album',
    duration: 100,
    addedAt: 0,
    updatedAt: 0,
  }
}

const SONGS = [makeSong('a'), makeSong('b'), makeSong('c'), makeSong('d')]
const EXISTENCE: LyricExistenceLookup = new Map([
  ['a', { status: 'has', path: '/music/a.lrc' }],
  ['b', { status: 'missing' }],
  ['c', { status: 'unknown' }],
  // d 无缓存条目 → unknown
])

describe('lyricLibraryFilter 三态口径', () => {
  it('默认态为已关联', () => {
    expect(DEFAULT_LYRIC_LINK_FILTER).toBe('linked')
  })

  it('all 包含所有状态；linked 仅 has；missing 仅 missing（unknown 不误判）', () => {
    expect(filterLyricLibrarySongs(SONGS, '', 'all', EXISTENCE).map((s) => s.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(filterLyricLibrarySongs(SONGS, '', 'linked', EXISTENCE).map((s) => s.id)).toEqual(['a'])
    expect(filterLyricLibrarySongs(SONGS, '', 'missing', EXISTENCE).map((s) => s.id)).toEqual(['b'])
    expect(lyricStatusOf('d', EXISTENCE)).toBe('unknown')
  })

  it('与音乐库无歌词筛选口径一致', () => {
    const resolver = (s: Song) => lyricStatusOf(s.id, EXISTENCE)
    const lyricMissing = filterLyricLibrarySongs(SONGS, '', 'missing', EXISTENCE).map((s) => s.id)
    const libraryNoLyric = filterSongs(SONGS, { noLyric: true }, [], resolver).map((s) => s.id)
    expect(lyricMissing).toEqual(libraryNoLyric)
  })

  it('搜索词与三态为 AND 组合', () => {
    expect(filterLyricLibrarySongs(SONGS, 'Title b', 'linked', EXISTENCE)).toEqual([])
    expect(filterLyricLibrarySongs(SONGS, 'Title b', 'missing', EXISTENCE).map((s) => s.id)).toEqual(['b'])
    expect(filterLyricLibrarySongs(SONGS, 'Title', 'all', EXISTENCE).length).toBe(4)
    expect(filterLyricLibrarySongs(SONGS, '  ', 'linked', EXISTENCE).map((s) => s.id)).toEqual(['a'])
  })

  it('三态计数按全库口径派生，unknown 不计入已关联或缺失', () => {
    expect(countLyricLinkFilters(SONGS, EXISTENCE)).toEqual({ all: 4, linked: 1, missing: 1 })
    expect(countLyricLinkFilters([], EXISTENCE)).toEqual({ all: 0, linked: 0, missing: 0 })
  })
})
