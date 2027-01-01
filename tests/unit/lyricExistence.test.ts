/**
 * lyricExistence - 曲库级歌词真实存在性缓存单测（L3）
 *
 * 覆盖：
 * - lyricPath 字段残留但文件已删（旧筛选误判「有歌词」）→ missing
 * - lyricPath 为空但同名 .lrc 存在（旧筛选误判「无歌词」）→ has
 * - 非受支持音频格式 / 尚未探测完成 → unknown（不误判为无歌词）
 * - 路径级缓存：重复刷新不重探；新增歌曲只 stat 新候选；失效后重探
 * - filterSongs 注入解析器时的有/无歌词语义，与不传时的旧字段回退兼容
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { Song } from '@/types'
import {
  clearLyricExistenceCache,
  deriveLyricExistence,
  invalidateLyricExistencePaths,
  refreshLyricExistence,
  type FileStatLike,
} from '@/services/LyricExistenceService'
import { filterSongs } from '@/utils/libraryFilter'
import { lyricCandidatesFor } from '@/utils/inferLyricPath'

function song(path: string, extra: Partial<Song> = {}): Song {
  return {
    id: path,
    path,
    title: path,
    artist: 'Artist',
    album: 'Album',
    duration: 100,
    addedAt: 0,
    updatedAt: 0,
    ...extra,
  }
}

function fakeStat(exists: string[]) {
  const set = new Set(exists)
  const calls: string[][] = []
  const fn = vi.fn(async (paths: string[]) => {
    calls.push(paths)
    const map = new Map<string, FileStatLike>()
    for (const p of paths) map.set(p, { exists: set.has(p) })
    return map
  })
  return { fn, calls }
}

beforeEach(() => {
  clearLyricExistenceCache()
})

describe('deriveLyricExistence 三态判定', () => {
  it('lyricPath 字段残留但文件已不存在 → missing（部分候选未探测时保持 unknown）', () => {
    const s = song('E:/music/residual.mp3', { lyricPath: 'E:/music/residual-old.lrc' })
    const cache = new Map<string, { exists: boolean }>([['E:/music/residual-old.lrc', { exists: false }]])
    expect(deriveLyricExistence([s], cache).get(s.id)?.status).toBe('unknown')
    for (const p of lyricCandidatesFor(s.lyricPath, s.path)) cache.set(p, { exists: false })
    expect(deriveLyricExistence([s], cache).get(s.id)).toEqual({ status: 'missing' })
  })

  it('lyricPath 残留失效但同名 .lrc 真实存在 → has（命中同名候选而非残留路径）', () => {
    const s = song('E:/music/residual2.mp3', { lyricPath: 'E:/music/residual2-old.lrc' })
    const cache = new Map<string, { exists: boolean }>([
      ['E:/music/residual2-old.lrc', { exists: false }],
      ['E:/music/residual2.lrc', { exists: true }],
    ])
    expect(deriveLyricExistence([s], cache).get(s.id)).toEqual({ status: 'has', path: 'E:/music/residual2.lrc' })
  })

  it('lyricPath 为空但同名 .lrc 存在 → has 且记录命中路径', () => {
    const s = song('E:/music/named.mp3')
    const cache = new Map([['E:/music/named.lrc', { exists: true }]])
    const out = deriveLyricExistence([s], cache)
    expect(out.get(s.id)).toEqual({ status: 'has', path: 'E:/music/named.lrc' })
  })

  it('手动关联路径优先于同名候选', () => {
    const s = song('E:/music/a.mp3', { lyricPath: 'E:/docs/a-lyric.lrc' })
    const cache = new Map([
      ['E:/docs/a-lyric.lrc', { exists: true }],
      ['E:/music/a.lrc', { exists: true }],
    ])
    expect(deriveLyricExistence([s], cache).get(s.id)?.path).toBe('E:/docs/a-lyric.lrc')
  })

  it('非受支持音频格式（无法推断候选）→ unknown', () => {
    const s = song('E:/music/unknown.xyz')
    expect(deriveLyricExistence([s], new Map()).get(s.id)?.status).toBe('unknown')
  })
})

describe('refreshLyricExistence 批量探测与路径缓存', () => {
  it('首次刷新 stat 全部候选；相同歌曲再次刷新不发起 IPC', async () => {
    const s = song('E:/music/a.mp3', { lyricPath: 'E:/music/a.lrc' })
    const stat = fakeStat(['E:/music/a.lrc'])
    const first = await refreshLyricExistence([s], stat.fn)
    expect(first.get(s.id)?.status).toBe('has')
    expect(stat.calls.length).toBe(1)
    const second = await refreshLyricExistence([s], stat.fn)
    expect(second.get(s.id)?.status).toBe('has')
    expect(stat.calls.length).toBe(1)
  })

  it('新增歌曲只 stat 自己的新候选，已缓存路径不重复请求', async () => {
    const a = song('E:/music/a.mp3')
    const b = song('E:/music/b.mp3')
    const stat = fakeStat(['E:/music/a.lrc', 'E:/music/b.lrc'])
    await refreshLyricExistence([a], stat.fn)
    const aPaths = stat.calls[0]
    expect(aPaths).toContain('E:/music/a.lrc')
    await refreshLyricExistence([a, b], stat.fn)
    const bPaths = stat.calls[1]
    expect(bPaths).toContain('E:/music/b.lrc')
    expect(bPaths.some((p) => p.startsWith('E:/music/a'))).toBe(false)
  })

  it('失效指定路径后仅重探该路径', async () => {
    const s = song('E:/music/a.mp3', { lyricPath: 'E:/music/a.lrc' })
    const stat = fakeStat([])
    await refreshLyricExistence([s], stat.fn)
    const callsBefore = stat.calls.length
    invalidateLyricExistencePaths(['E:/music/a.lrc'])
    await refreshLyricExistence([s], stat.fn)
    expect(stat.calls.length).toBe(callsBefore + 1)
    expect(stat.calls[callsBefore]).toEqual(['E:/music/a.lrc'])
  })

  it('大小写不敏感回退命中时输出磁盘真实路径 realPath', async () => {
    const s = song('E:/music/Song.mp3')
    const stat = vi.fn(async (paths: string[]) => {
      const map = new Map<string, FileStatLike>()
      for (const p of paths) {
        map.set(p, p.toLowerCase() === 'e:/music/song.lrc'
          ? { exists: true, realPath: 'E:/music/Song.LRC' }
          : { exists: false })
      }
      return map
    })
    const out = await refreshLyricExistence([s], stat)
    expect(out.get(s.id)).toEqual({ status: 'has', path: 'E:/music/Song.LRC' })
  })
})

describe('filterSongs 歌词真实态筛选（L3）', () => {
  const hasOne = song('E:/m/has.mp3', { lyricPath: 'E:/m/has.lrc' })
  const residual = song('E:/m/residual.mp3', { lyricPath: 'E:/m/residual.lrc' })
  const unknownOne = song('E:/m/unknown.xyz')
  const songs = [hasOne, residual, unknownOne]
  const statuses = new Map<string, 'has' | 'missing' | 'unknown'>([
    [hasOne.id, 'has'],
    [residual.id, 'missing'],
    [unknownOne.id, 'unknown'],
  ])
  const resolver = (s: Song) => statuses.get(s.id)

  it('有歌词：仅磁盘真实存在（残留 lyricPath 但文件已删不命中）', () => {
    const out = filterSongs(songs, { hasLyric: true }, [], resolver)
    expect(out.map((s) => s.id)).toEqual([hasOne.id])
  })

  it('无歌词：仅已探测缺失，unknown 不误判为无歌词', () => {
    const out = filterSongs(songs, { noLyric: true }, [], resolver)
    expect(out.map((s) => s.id)).toEqual([residual.id])
  })

  it('不传解析器时保持旧字段行为（兼容智能歌单等既有调用）', () => {
    const out = filterSongs(songs, { hasLyric: true })
    expect(out.map((s) => s.id).sort()).toEqual([hasOne.id, residual.id].sort())
    const noOut = filterSongs(songs, { noLyric: true })
    expect(noOut.map((s) => s.id)).toEqual([unknownOne.id])
  })
})
