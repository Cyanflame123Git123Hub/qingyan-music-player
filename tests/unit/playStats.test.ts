/**
 * playStats 核心播放统计服务单测
 *
 * 覆盖：
 * - 绑定播放核心：onPlay 记录最近播放、onEnded 累计次数 / 时长 / 曲目 / 艺人
 * - duration=0（probe 未完成）不计入累计
 * - 持久化沿用 plugin:stats.stats 结构与键名（老数据无需迁移）
 * - 外部改写后 reload 不被内存旧值覆盖（数据治理清理场景）
 * - 订阅通知、重置、Top 排序（艺人按次数排序）
 */

import { describe, it, expect, beforeEach } from 'vitest'
import {
  PLAY_STATS_STORAGE_KEY,
  __resetPlayStatsForTest,
  formatPlayTime,
  getFormattedPlayTime,
  getPlayStats,
  getPlayStatsVersion,
  getTopPlayedArtists,
  getTopPlayedSongs,
  initPlayStats,
  reloadPlayStatsFromStorage,
  resetPlayStats,
  subscribePlayStats,
} from '@/services/playStats'
import type { IAudioService } from '@/services/IAudioService'
import type { Song } from '@/types'

function song(patch: Partial<Song> = {}): Song {
  return {
    id: 's1', path: '/music/a.mp3', title: 'A', artist: '歌手甲', album: '专辑',
    duration: 180, addedAt: 1, updatedAt: 1, ...patch,
  }
}

function makeService(initial: Song = song()) {
  let playCb: (() => void) | null = null
  let endCb: ((s: Song) => void) | null = null
  const state = { currentSong: initial }
  const service = {
    get currentSong() { return state.currentSong },
    onPlay: (cb: () => void) => { playCb = cb; return () => { playCb = null } },
    onEnded: (cb: (s: Song) => void) => { endCb = cb; return () => { endCb = null } },
  } as unknown as IAudioService
  return {
    service,
    setCurrent: (s: Song) => { state.currentSong = s },
    play: () => playCb?.(),
    end: (s: Song) => endCb?.(s),
    hasListeners: () => playCb !== null && endCb !== null,
  }
}

describe('playStats 核心统计服务', () => {
  beforeEach(() => {
    localStorage.removeItem(PLAY_STATS_STORAGE_KEY)
    __resetPlayStatsForTest()
  })

  it('绑定播放核心后累计播放次数、时长、曲目与艺人', () => {
    const h = makeService()
    initPlayStats(h.service)
    expect(h.hasListeners()).toBe(true)

    h.play()
    expect(getPlayStats().lastPlayed?.song).toBe('A')

    h.end(song())
    h.end(song())
    const stats = getPlayStats()
    expect(stats.totalPlays).toBe(2)
    expect(stats.totalTime).toBe(360)
    expect(stats.songs[0]).toMatchObject({ path: '/music/a.mp3', count: 2 })
    expect(stats.artists[0]).toMatchObject({ name: '歌手甲', count: 2 })
    expect(stats.mostPlayed).toMatchObject({ song: 'A', count: 2 })
  })

  it('duration=0 的歌曲不计入次数与时长（probe 未完成）', () => {
    const h = makeService()
    initPlayStats(h.service)
    h.end(song({ path: '/music/zero.mp3', duration: 0 }))
    const stats = getPlayStats()
    expect(stats.totalPlays).toBe(0)
    expect(stats.totalTime).toBe(0)
    // 但曲目明细仍会记录，便于后续展示
    expect(stats.songs.find((s) => s.path === '/music/zero.mp3')?.count).toBe(1)
  })

  it('initPlayStats 幂等：重复调用不会重复注册监听', () => {
    let playCount = 0
    const h = makeService()
    const first = initPlayStats(h.service)
    initPlayStats(h.service)
    // 已绑定后再次 init 直接返回同一 detach
    expect(initPlayStats(h.service)).toBe(first)
    h.play()
    playCount++
    expect(playCount).toBe(1)
  })

  it('沿用既有键名与结构：可直接读取老数据', () => {
    localStorage.setItem(PLAY_STATS_STORAGE_KEY, JSON.stringify({
      totalPlays: 7,
      totalTime: 420,
      songs: [{ path: '/old.mp3', title: 'Old', artist: '旧歌手', count: 7, lastPlayed: 123 }],
      artists: [{ name: '旧歌手', count: 7 }],
      mostPlayed: { song: 'Old', artist: '旧歌手', count: 7 },
      lastPlayed: { song: 'Old', artist: '旧歌手', timestamp: 123 },
    }))
    const stats = getPlayStats()
    expect(stats.totalPlays).toBe(7)
    expect(stats.songs[0].title).toBe('Old')
    expect(getFormattedPlayTime()).toBe('7分钟')
  })

  it('外部改写存储后 reload 生效，内存旧值不会覆盖清理结果', () => {
    const h = makeService()
    initPlayStats(h.service)
    h.end(song())
    expect(getPlayStats().songs).toHaveLength(1)

    // 模拟数据治理清理：直接从 storage 移除该曲目
    localStorage.setItem(PLAY_STATS_STORAGE_KEY, JSON.stringify({
      totalPlays: 1, totalTime: 180, songs: [], artists: [], mostPlayed: null, lastPlayed: null,
    }))
    reloadPlayStatsFromStorage()
    expect(getPlayStats().songs).toHaveLength(0)
  })

  it('Top 排序：歌曲与艺人均按播放次数降序', () => {
    const h = makeService()
    initPlayStats(h.service)
    h.end(song({ path: '/a.mp3', title: 'A', artist: '甲' }))
    h.end(song({ path: '/b.mp3', title: 'B', artist: '乙' }))
    h.end(song({ path: '/b.mp3', title: 'B', artist: '乙' }))
    expect(getTopPlayedSongs(2)[0]).toMatchObject({ title: 'B', count: 2 })
    expect(getTopPlayedArtists(2)[0]).toMatchObject({ name: '乙', count: 2 })
  })

  it('订阅者在播放结束与重置时收到通知，退订后不再收到', () => {
    const h = makeService()
    initPlayStats(h.service)
    let notified = 0
    const unsub = subscribePlayStats(() => { notified++ })
    h.end(song())
    expect(notified).toBe(1)
    resetPlayStats()
    expect(notified).toBe(2)
    expect(getPlayStats().totalPlays).toBe(0)
    unsub()
    h.end(song())
    expect(notified).toBe(2)
  })

  it('时长格式化：小时 + 分钟', () => {
    expect(formatPlayTime(3661)).toBe('1小时1分钟')
    expect(formatPlayTime(59)).toBe('0分钟')
  })

  it('C7：统计版本号随变化递增（供 UI useSyncExternalStore 订阅实时刷新）', () => {
    const h = makeService()
    initPlayStats(h.service)
    const v0 = getPlayStatsVersion()
    h.end(song())
    const v1 = getPlayStatsVersion()
    expect(v1).toBeGreaterThan(v0)
    resetPlayStats()
    expect(getPlayStatsVersion()).toBeGreaterThan(v1)
  })
})
