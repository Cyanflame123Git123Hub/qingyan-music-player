/**
 * PlayerStatsPanel.readPlayerOverviewStats - 歌词数口径回归测试
 *
 * 回归根因（P0）：统计卡「歌词 N 首」原用 `s.lyricPath || inferLyricPath(s.path)`
 * 判定「有歌词」。入库时 `MusicLibrary.songsFromPaths` 曾写入 `lyricPath:
 * inferLyricPath(path)`（按同名拼 .lrc，不查磁盘），对全部受支持音频恒真，
 * 导致歌词数 = 曲库总数。
 *
 * L3 口径修正后：
 * - 入库不再写假 lyricPath（musicLibrary.test.ts 同步断言 lyricPath 为 undefined）；
 * - 统计卡改为消费 `libraryStore.lyricExistence`（真实态，status === 'has' 才计入），
 *   与音乐库「有歌词」筛选、歌词库计数同口径。
 *
 * 本测试直接驱动 readPlayerOverviewStats + useLibraryStore.lyricExistence，
 * 覆盖：has 计入 / missing 不计 / unknown 不计 / 缓存空 → 0。
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { readPlayerOverviewStats } from '@/components/views/PlayerStatsPanel'
import { useLibraryStore } from '@/stores/libraryStore'
import type { LyricExistenceEntry } from '@/services/LyricExistenceService'
import type { Song } from '@/types'

function makeSong(id: string, path: string, overrides: Partial<Song> = {}): Song {
  return {
    id,
    path,
    title: `Title ${id}`,
    artist: 'Artist',
    album: 'Album',
    duration: 100,
    addedAt: 0,
    updatedAt: 0,
    ...overrides,
  }
}

describe('readPlayerOverviewStats - 歌词数按 lyricExistence 真实态统计', () => {
  beforeEach(() => {
    // 每个用例前重置：空曲库 + 空 lyricExistence（模拟启动直进播放页、缓存未探测）
    useLibraryStore.setState({ songs: new Map(), lyricExistence: new Map() })
  })

  it('缓存未探测（lyricExistence 为空）时歌词数为 0，而非曲库总数', () => {
    // 2 首入库，均未写假 lyricPath（L3 修正后入库 lyricPath 为 undefined）
    const songs = [makeSong('a', '/m/a.mp3'), makeSong('b', '/m/b.mp3')]
    useLibraryStore.setState({
      songs: new Map(songs.map((s) => [s.id, s])),
      lyricExistence: new Map(),
    })
    const stats = readPlayerOverviewStats()
    expect(stats.songCount).toBe(2)
    // 关键断言：缓存空 → 歌词数 0（旧实现这里会得 2，等于曲库总数）
    expect(stats.lyricCount).toBe(0)
  })

  it('status === "has" 计入；missing / unknown 不计入', () => {
    const songs = [makeSong('a', '/m/a.mp3'), makeSong('b', '/m/b.mp3'), makeSong('c', '/m/c.mp3'), makeSong('d', '/m/d.mp3')]
    useLibraryStore.setState({
      songs: new Map(songs.map((s) => [s.id, s])),
      lyricExistence: new Map<string, LyricExistenceEntry>([
        ['a', { status: 'has', path: '/m/a.lrc' }],
        ['b', { status: 'missing' }],
        ['c', { status: 'unknown' }],
        // d 未探测（缓存里缺条目）→ 不计入
      ]),
    })
    const stats = readPlayerOverviewStats()
    expect(stats.songCount).toBe(4)
    expect(stats.lyricCount).toBe(1)
  })

  it('lyricPath 残留但文件不存在（missing）→ 不计入歌词数', () => {
    // 历史入库数据可能残留「同名推断」的 lyricPath；若该文件实际不存在，
    // lyricExistence 判为 missing，统计卡不得因此计入歌词数。
    const songs = [makeSong('a', '/m/a.mp3', { lyricPath: '/m/a.lrc' })]
    useLibraryStore.setState({
      songs: new Map(songs.map((s) => [s.id, s])),
      lyricExistence: new Map<string, LyricExistenceEntry>([['a', { status: 'missing' }]]),
    })
    const stats = readPlayerOverviewStats()
    expect(stats.songCount).toBe(1)
    expect(stats.lyricCount).toBe(0)
  })

  it('lyricExistence 残留已删歌曲的 has 条目时不计入歌词数', () => {
    const songs = [makeSong('a', '/m/a.mp3')]
    useLibraryStore.setState({
      songs: new Map(songs.map((s) => [s.id, s])),
      lyricExistence: new Map<string, LyricExistenceEntry>([
        ['a', { status: 'has', path: '/m/a.lrc' }],
        ['deleted', { status: 'has', path: '/m/deleted.lrc' }],
      ]),
    })
    const stats = readPlayerOverviewStats()
    expect(stats.songCount).toBe(1)
    expect(stats.lyricCount).toBe(1)
  })

  it('lyricCount 类型收敛为 number（非 null）', () => {
    const stats = readPlayerOverviewStats()
    expect(typeof stats.lyricCount).toBe('number')
  })
})
