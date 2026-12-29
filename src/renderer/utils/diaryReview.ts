/**
 * diaryReview - 听歌日记「记录—回顾」闭环纯函数
 *
 * 职责：
 * 1. 汇总日记里的心情分布，以及「日记 + 每日听歌记录」中的曲目回看统计；
 * 2. 按心情 / 曲目筛选手动日记与每日听歌记录；
 * 3. 计算每日收听热力等级（供音乐日历热力图使用）；
 * 4. 当日歌曲排序与当日日记筛选（供日历详情弹窗复用）。
 *
 * 全部为无副作用纯函数，便于单测覆盖。
 */

import type { DailyDiaryEntry, DiaryPost, DiarySongRef } from '@/types'
import { DIARY_MOODS } from '@/utils/diaryEntry'

/** 日记回顾筛选条件：全部 / 按心情 / 按曲目 */
export type DiaryReviewFilter =
  | { kind: 'all' }
  | { kind: 'mood'; mood: string }
  | { kind: 'track'; path: string; title: string; artist: string }

export const ALL_REVIEW_FILTER: DiaryReviewFilter = { kind: 'all' }

export function isReviewFilterActive(filter: DiaryReviewFilter): boolean {
  return filter.kind !== 'all'
}

export interface MoodReviewStat {
  mood: string
  /** 带有该心情的日记篇数 */
  count: number
}

/**
 * 汇总心情分布：只统计已填写心情的日记；
 * 预设心情按 DIARY_MOODS 顺序排列，自定义心情排在其后按中文排序。
 */
export function collectMoodStats(posts: DiaryPost[]): MoodReviewStat[] {
  const counts = new Map<string, number>()
  for (const post of posts) {
    const mood = post.mood?.trim()
    if (!mood) continue
    counts.set(mood, (counts.get(mood) ?? 0) + 1)
  }
  const presetOrder = new Map<string, number>(DIARY_MOODS.map((m, i) => [m, i]))
  return Array.from(counts.entries())
    .map(([mood, count]) => ({ mood, count }))
    .sort((a, b) => {
      const ai = presetOrder.get(a.mood)
      const bi = presetOrder.get(b.mood)
      if (ai !== undefined && bi !== undefined) return ai - bi
      if (ai !== undefined) return -1
      if (bi !== undefined) return 1
      return a.mood.localeCompare(b.mood, 'zh-CN')
    })
}

export interface TrackReviewStat {
  path: string
  title: string
  artist: string
  /** 嵌入该曲目的手动日记篇数 */
  diaryCount: number
  /** 每日听歌记录中出现该曲目的天数 */
  listenDays: number
  /** 每日听歌记录中该曲目的累计播放次数 */
  playCount: number
  /** 最近一次关联时间（日记编辑/创建时间或最后一次播放时间） */
  lastAt: number
}

/**
 * 汇总可回看的曲目：合并「日记嵌入歌曲」与「每日听歌记录歌曲」。
 * 排序优先级：关联天数总和（日记篇数 + 听歌天数）→ 播放次数 → 最近时间 → 标题。
 */
export function collectTrackStats(
  posts: DiaryPost[],
  dailyRecords: Record<string, DailyDiaryEntry>,
): TrackReviewStat[] {
  const map = new Map<string, TrackReviewStat>()

  const ensure = (song: DiarySongRef): TrackReviewStat | null => {
    if (!song.path) return null
    let item = map.get(song.path)
    if (!item) {
      item = {
        path: song.path,
        title: song.title || '未知歌曲',
        artist: song.artist || '未知歌手',
        diaryCount: 0,
        listenDays: 0,
        playCount: 0,
        lastAt: 0,
      }
      map.set(song.path, item)
    } else {
      // 以较新的标题/歌手信息为准（歌曲改名后回看展示保持一致）
      if (song.title) item.title = song.title
      if (song.artist) item.artist = song.artist
    }
    return item
  }

  for (const post of posts) {
    const at = post.updatedAt ?? post.createdAt
    // 同一篇日记里重复嵌入同一首歌只计 1 篇
    const seen = new Set<string>()
    for (const song of post.songs ?? []) {
      if (seen.has(song.path)) continue
      seen.add(song.path)
      const item = ensure(song)
      if (!item) continue
      item.diaryCount += 1
      item.lastAt = Math.max(item.lastAt, at)
    }
  }

  for (const entry of Object.values(dailyRecords)) {
    const seen = new Set<string>()
    for (const song of entry.songs ?? []) {
      if (!song.path || seen.has(song.path)) continue
      seen.add(song.path)
      const item = ensure(song)
      if (!item) continue
      item.listenDays += 1
      item.playCount += Math.max(1, song.playCount ?? 1)
      item.lastAt = Math.max(item.lastAt, song.lastPlayedAt ?? entry.lastPlayedAt ?? 0)
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    const linkDiff = (b.diaryCount + b.listenDays) - (a.diaryCount + a.listenDays)
    if (linkDiff !== 0) return linkDiff
    if (b.playCount !== a.playCount) return b.playCount - a.playCount
    if (b.lastAt !== a.lastAt) return b.lastAt - a.lastAt
    return a.title.localeCompare(b.title, 'zh-CN')
  })
}

/** 按回顾条件筛选手动日记（全部条件不修改原数组） */
export function filterDiaryPosts(posts: DiaryPost[], filter: DiaryReviewFilter): DiaryPost[] {
  if (filter.kind === 'all') return posts
  if (filter.kind === 'mood') {
    // 与 collectMoodStats 的 trim 口径保持一致：历史数据可能带首尾空格
    return posts.filter((p) => p.mood?.trim() === filter.mood)
  }
  return posts.filter((p) => (p.songs ?? []).some((s) => s.path === filter.path))
}

/**
 * 按回顾条件筛选每日听歌记录，返回按日期倒序的条目。
 * - all：全部日期
 * - track：当日听过该曲目的日期
 * - mood：每日听歌记录没有心情字段，返回空数组（心情只作用于手动日记）
 */
export function filterDailyEntries(
  dailyRecords: Record<string, DailyDiaryEntry>,
  filter: DiaryReviewFilter,
): DailyDiaryEntry[] {
  const entries = Object.values(dailyRecords)
  if (filter.kind === 'mood') return []
  const matched = filter.kind === 'track'
    ? entries.filter((e) => (e.songs ?? []).some((s) => s.path === filter.path))
    : entries
  return matched.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
}

/** 当日所属的手动日记（按创建时间倒序） */
export function selectPostsByDate(posts: DiaryPost[], dateKey: string): DiaryPost[] {
  return posts
    .filter((p) => p.date === dateKey)
    .sort((a, b) => b.createdAt - a.createdAt)
}

/** 当日歌曲排序：最近播放优先，其次播放次数 */
export function sortDiarySongs(songs: DiarySongRef[]): DiarySongRef[] {
  return [...songs].sort(
    (a, b) =>
      (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0) ||
      (b.playCount ?? 1) - (a.playCount ?? 1),
  )
}

/** 每日收听热力等级：0 = 无记录；1–4 按时长递增（仅切歌未收听也记为 1） */
export type ListenHeatLevel = 0 | 1 | 2 | 3 | 4

/**
 * 依据当日累计收听秒数计算热力等级：
 * - 0：无记录
 * - 1：有收听但不足 15 分钟（含仅有播放次数、时长为 0 的切歌记录）
 * - 2：15–45 分钟
 * - 3：45–90 分钟
 * - 4：≥ 90 分钟
 */
export function getListenHeatLevel(entry?: DailyDiaryEntry | null): ListenHeatLevel {
  if (!entry) return 0
  const seconds = Math.max(0, entry.totalListenSeconds || 0)
  const plays = Math.max(0, entry.playCount || 0)
  if (seconds === 0 && plays === 0) return 0
  const minutes = seconds / 60
  if (minutes >= 90) return 4
  if (minutes >= 45) return 3
  if (minutes >= 15) return 2
  return 1
}

/** 收听热力等级 → 背景色（0 级由调用方决定是否显示事件底色） */
export const LISTEN_HEAT_BG: Record<ListenHeatLevel, string> = {
  0: 'transparent',
  1: 'color-mix(in srgb, var(--accent) 14%, transparent)',
  2: 'color-mix(in srgb, var(--accent) 28%, transparent)',
  3: 'color-mix(in srgb, var(--accent) 46%, transparent)',
  4: 'color-mix(in srgb, var(--accent) 68%, transparent)',
}
