/**
 * CUE 虚拟曲目入库转换测试（MusicLibrary.cueExpansionsToSongs）
 */
import { describe, it, expect } from 'vitest'
import { MusicLibrary, generateSafeId } from '@/services/MusicLibrary'
import type { CueExpansion } from '../../src/shared/cue'

describe('MusicLibrary.cueExpansionsToSongs', () => {
  const expansions: CueExpansion[] = [
    {
      cuePath: '/music/album.cue',
      ok: true,
      tracks: [
        { audioPath: '/music/album.flac', trackNo: 1, title: 'T1', artist: 'A', album: 'Alb', genre: 'Rock', year: 2001, startSec: 0, endSec: 120 },
        { audioPath: '/music/album.flac', trackNo: 2, title: 'T2', artist: 'A', album: 'Alb', startSec: 120, endSec: 0 },
      ],
    },
    { cuePath: '/music/bad.cue', ok: false, error: 'x', tracks: [] },
  ]

  it('仅转换成功的 CUE；每轨一个虚拟歌曲，id 由 cue 路径 + TRACK 号稳定生成', () => {
    const songs = MusicLibrary.cueExpansionsToSongs(expansions)
    expect(songs).toHaveLength(2)
    expect(songs[0].id).toBe(generateSafeId('/music/album.cue#1'))
    expect(songs[1].id).toBe(generateSafeId('/music/album.cue#2'))
    expect(songs[0].id).not.toBe(songs[1].id)
    // 重复调用生成同一 id（重扫不产生重复条目）
    expect(MusicLibrary.cueExpansionsToSongs(expansions).map((s) => s.id)).toEqual(songs.map((s) => s.id))
  })

  it('Song.path 指向真实音频文件，附带 CUE 区间与元数据', () => {
    const [s1, s2] = MusicLibrary.cueExpansionsToSongs(expansions)
    expect(s1.path).toBe('/music/album.flac')
    expect(s1).toMatchObject({
      title: 'T1', artist: 'A', album: 'Alb', genre: 'Rock', year: 2001,
      duration: 120, cuePath: '/music/album.cue', cueStartSec: 0, cueEndSec: 120, cueTrackNo: 1,
    })
    expect(s1.searchKey).toBe('t1 a alb')
    expect(s2).toMatchObject({ title: 'T2', duration: 0, cueStartSec: 120, cueEndSec: 0, cueTrackNo: 2 })
  })

  it('空数组 / 全部失败返回空列表', () => {
    expect(MusicLibrary.cueExpansionsToSongs([])).toEqual([])
    expect(MusicLibrary.cueExpansionsToSongs([expansions[1]])).toEqual([])
  })
})
