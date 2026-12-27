/**
 * albumGroups - 专辑聚合纯函数单测
 *
 * 判别力：
 * - 按 album 字符串分组、空/未填归「未知专辑」桶且恒排末尾；
 * - 封面取该专辑下任一首有 cover 的歌；
 * - songsInAlbum 按 trim 后小写专辑名过滤，未知桶 / 空串恒返回 []。
 */
import { describe, it, expect } from 'vitest'
import type { Song } from '@/types'
import {
  groupSongsByAlbum,
  songsInAlbum,
  UNKNOWN_ALBUM_KEY,
} from '@/utils/albumGroups'

function makeSong(patch: Partial<Song> = {}): Song {
  return {
    id: 's1',
    path: 'E:/music/a.flac',
    title: '标题',
    artist: '歌手',
    album: '',
    duration: 200,
    addedAt: 0,
    updatedAt: 0,
    ...patch,
  } as Song
}

describe('groupSongsByAlbum', () => {
  it('按专辑名聚合，首数为该专辑歌曲数', () => {
    const songs = [
      makeSong({ id: 'a', album: 'Abb' }),
      makeSong({ id: 'b', album: 'abb' }), // 大小写合并
      makeSong({ id: 'c', album: 'Ccc' }),
    ]
    const groups = groupSongsByAlbum(songs)
    expect(groups).toHaveLength(2)
    // 已知专辑按 zh 字典序，未知桶（无）
    expect(groups.map((g) => g.name)).toEqual(['Abb', 'Ccc'])
    expect(groups[0].count).toBe(2)
    expect(groups[1].count).toBe(1)
  })

  it('空 / 未填专辑归「未知专辑」桶并排末尾，标记 unknown', () => {
    const songs = [
      makeSong({ id: 'a', album: 'X' }),
      makeSong({ id: 'b', album: '' }),
      makeSong({ id: 'c' }), // 无 album 字段
    ]
    const groups = groupSongsByAlbum(songs)
    expect(groups).toHaveLength(2)
    expect(groups[0].name).toBe('X')
    expect(groups[0].unknown).toBe(false)
    expect(groups[1].name).toBe('未知专辑')
    expect(groups[1].unknown).toBe(true)
    expect(groups[1].key).toBe(UNKNOWN_ALBUM_KEY)
    expect(groups[1].count).toBe(2)
  })

  it('封面取该专辑下任一首有 cover 的歌；无 cover 则 undefined', () => {
    const songs = [
      makeSong({ id: 'a', album: 'X' }),
      makeSong({ id: 'b', album: 'X', cover: 'E:/covers/x.jpg' }),
    ]
    const groups = groupSongsByAlbum(songs)
    expect(groups[0].cover).toBe('E:/covers/x.jpg')

    const noCover = groupSongsByAlbum([makeSong({ id: 'c', album: 'Y' })])
    expect(noCover[0].cover).toBeUndefined()
  })

  it('未知桶与已知桶混合时，未知桶恒排末尾', () => {
    const songs = [
      makeSong({ id: 'z', album: '' }),
      makeSong({ id: 'a', album: 'Alpha' }),
      makeSong({ id: 'b', album: '' }),
    ]
    const groups = groupSongsByAlbum(songs)
    expect(groups[groups.length - 1].unknown).toBe(true)
    expect(groups.some((g, i) => i < groups.length - 1 && g.unknown)).toBe(false)
  })
})

describe('songsInAlbum', () => {
  it('按 trim 后小写专辑名过滤，保持原数组顺序', () => {
    const songs = [
      makeSong({ id: 'a', album: '  X ' }),
      makeSong({ id: 'b', album: 'x' }),
      makeSong({ id: 'c', album: 'Y' }),
    ]
    const out = songsInAlbum(songs, 'x')
    expect(out.map((s) => s.id)).toEqual(['a', 'b'])
  })

  it('未知桶 / 空专辑名恒返回 []', () => {
    const songs = [makeSong({ id: 'a', album: '' })]
    expect(songsInAlbum(songs, UNKNOWN_ALBUM_KEY)).toEqual([])
    expect(songsInAlbum(songs, '')).toEqual([])
  })
})
