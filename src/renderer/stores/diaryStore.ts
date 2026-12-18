/**
 * diaryStore - 每日听歌日记状态（首页）
 *
 * 两类数据：
 * 1. dailyRecords：每日自动听歌记录（按本地日期聚合，由 useDiaryAutoLog 在
 *    歌曲播放结束时累积写入，纯自动、用户无感）。
 * 2. posts：手动发布的日记灵感（文字 + 可选心情标签），用户主动创作。
 *
 * 持久化：zustand persist（localStorage），重启保留。dailyRecords 按日期键
 * 去重聚合，长期累积的日期上限做裁剪（保留最近 90 天），避免无限膨胀。
 */

import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { DailyDiaryEntry, DiaryPost, DiarySongRef } from '@/types'
import { generateId } from '@/utils/helpers'

/** 每日记录保留天数上限（超出裁剪最旧，控制 localStorage 体积） */
const DAILY_RETENTION_DAYS = 90
/** 每日记录内去重歌曲上限（避免异常日堆积） */
const SONGS_PER_DAY_LIMIT = 200

/** 生成本地日期键 YYYY-MM-DD */
export function todayKey(d: Date = new Date()): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

interface DiaryStore {
  // State
  dailyRecords: Record<string, DailyDiaryEntry>
  posts: DiaryPost[]

  // Actions
  /**
   * 记录一次歌曲播放结束（纯自动累积）。
   * - playCount +1
   * - totalListenSeconds += listenSeconds（仅传真实收听秒数，未听完不计）
   * - songs 按 path 去重合并
   * - lastPlayedAt 刷新
   */
  recordPlayEnd: (song: DiarySongRef, listenSeconds: number) => void
  /** 仅累加当日真实收听秒数（由 1s 计时器驱动；不触碰 playCount / songs） */
  addListenSeconds: (seconds: number) => void
  /** 手动发布一条日记灵感 */
  publishPost: (content: string, mood?: string) => void
  /** 删除一条日记灵感 */
  deletePost: (id: string) => void
}

export const useDiaryStore = create<DiaryStore>()(
  persist(
    (set, get) => ({
      dailyRecords: {},
      posts: [],

      recordPlayEnd: (song, listenSeconds) => {
        const date = todayKey()
        const seconds = Math.max(0, Math.round(listenSeconds))
        const now = Date.now()
        set((s) => {
          const prev = s.dailyRecords[date]
          const songsMap = new Map<string, DiarySongRef>()
          for (const existing of prev?.songs ?? []) songsMap.set(existing.path, existing)
          // 合并新歌曲（同 path 保留已有快照，避免标题被改名覆盖）；
          // playCount 按日累计（同日重播 +1），lastPlayedAt 刷新到本次（供最近播放排序）
          const existing = songsMap.get(song.path)
          if (existing) {
            songsMap.set(song.path, {
              ...existing,
              playCount: (existing.playCount ?? 1) + 1,
              lastPlayedAt: now,
            })
          } else {
            songsMap.set(song.path, { ...song, playCount: 1, lastPlayedAt: now })
          }
          const mergedSongs = Array.from(songsMap.values())

          const entry: DailyDiaryEntry = {
            date,
            playCount: (prev?.playCount ?? 0) + 1,
            totalListenSeconds: (prev?.totalListenSeconds ?? 0) + seconds,
            songs: mergedSongs.slice(0, SONGS_PER_DAY_LIMIT),
            lastPlayedAt: now,
          }
          return {
            dailyRecords: { ...s.dailyRecords, [date]: entry },
          }
        })
        // 裁剪超限日期（保留最近 DAILY_RETENTION_DAYS 天）
        pruneDailyRecords(get())
      },

      addListenSeconds: (seconds) => {
        const secs = Math.max(0, Math.round(seconds))
        if (secs === 0) return
        const date = todayKey()
        set((s) => {
          const prev = s.dailyRecords[date]
          const entry: DailyDiaryEntry = prev
            ? { ...prev, totalListenSeconds: prev.totalListenSeconds + secs }
            : {
                date,
                playCount: 0,
                totalListenSeconds: secs,
                songs: [],
                lastPlayedAt: Date.now(),
              }
          return { dailyRecords: { ...s.dailyRecords, [date]: entry } }
        })
      },

      publishPost: (content, mood) => {
        const trimmed = content.trim()
        if (!trimmed) return
        const post: DiaryPost = {
          id: generateId(),
          date: todayKey(),
          content: trimmed,
          mood: mood?.trim() || undefined,
          createdAt: Date.now(),
        }
        set((s) => ({ posts: [post, ...s.posts] }))
      },

      deletePost: (id) => {
        set((s) => ({ posts: s.posts.filter((p) => p.id !== id) }))
      },
    }),
    {
      name: 'qingyan-diary',
      partialize: (s) => ({
        dailyRecords: s.dailyRecords,
        posts: s.posts,
      }),
    }
  )
)

/**
 * 裁剪超限的每日记录：按日期键降序保留最近 DAILY_RETENTION_DAYS 个，
 * 其余删除。调用后若发生裁剪则写回 store。
 */
function pruneDailyRecords(store: { dailyRecords: Record<string, DailyDiaryEntry> }): void {
  const keys = Object.keys(store.dailyRecords).sort()
  if (keys.length <= DAILY_RETENTION_DAYS) return
  const drop = new Set(keys.slice(0, keys.length - DAILY_RETENTION_DAYS))
  const next: Record<string, DailyDiaryEntry> = {}
  for (const k of Object.keys(store.dailyRecords)) {
    if (!drop.has(k)) next[k] = store.dailyRecords[k]
  }
  useDiaryStore.setState({ dailyRecords: next })
}

export default useDiaryStore
