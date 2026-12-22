/**
 * diaryStore - 每日听歌日记状态（首页）
 *
 * 两类数据：
 * 1. dailyRecords：每日自动听歌记录（按本地日期聚合，由 useDiaryAutoLog 在
 *    歌曲播放结束时累积写入，纯自动、用户无感）。
 * 2. posts：手动创建/编辑的听歌日记（标题 + 听歌感想 + 可选心情/图片/曲库嵌入歌曲），
 *    兼容旧版纯文字灵感帖。
 *
 * 持久化：zustand persist（localStorage），重启保留。dailyRecords 按日期键
 * 去重聚合，长期累积的日期上限做裁剪（保留最近 90 天），避免无限膨胀；
 * posts 永不被日期裁剪，用户创作内容长期保留。
 */

import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { CalendarEvent, DailyDiaryEntry, DiaryPost, DiarySongRef } from '@/types'
import { generateId } from '@/utils/helpers'
import { createStoreStorage } from '@/utils/storeStorage'
import { validateDiaryEntry, type DiaryEntryInput } from '@/utils/diaryEntry'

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
  /** 音乐日历事件日志（自动记录，按日期键分组，保留最近 CALENDAR_RETENTION_DAYS 天） */
  calendarEvents: Record<string, CalendarEvent[]>

  // Actions
  /**
   * 记录一次歌曲播放结束（纯自动累积）。
   * - playCount +1
   * - totalListenSeconds += listenSeconds（仅传真实收听秒数，未听完不计）
   * - songs 按 path 去重合并
   * - lastPlayedAt 刷新
   * - 日历自动记录一条听歌事件
   */
  recordPlayEnd: (song: DiarySongRef, listenSeconds: number) => void
  /** 仅累加当日真实收听秒数（由 1s 计时器驱动；不触碰 playCount / songs / 日历） */
  addListenSeconds: (seconds: number) => void
  /** 手动发布一条日记灵感（兼容旧调用，仅文字 + 心情；同时写日历事件） */
  publishPost: (content: string, mood?: string) => void
  /** 创建一条完整听歌日记（校验不通过返回 null；写入日历事件） */
  saveDiaryEntry: (input: DiaryEntryInput) => DiaryPost | null
  /** 编辑已有听歌日记（校验不通过或 id 不存在返回 null；刷新 updatedAt 与日历事件） */
  updateDiaryPost: (id: string, input: DiaryEntryInput) => DiaryPost | null
  /** 删除一条日记灵感/记录 */
  deletePost: (id: string) => void
  /** 记录一条音乐日历事件（设置修改 / 其他手动事件；听歌与发布由对应 action 内部自动写入） */
  recordCalendarEvent: (kind: CalendarEvent['kind'], label: string) => void
}

/** 归一化日记输入：首尾去空格、图片与歌曲按值去重 */
function normalizeDiaryInput(input: DiaryEntryInput): DiaryEntryInput {
  const songs = input.songs ?? []
  const uniqueSongs: DiarySongRef[] = []
  const seen = new Set<string>()
  for (const s of songs) {
    if (!s.path || seen.has(s.path)) continue
    seen.add(s.path)
    uniqueSongs.push(s)
  }
  return {
    title: (input.title ?? '').trim(),
    content: (input.content ?? '').trim(),
    mood: input.mood?.trim() || undefined,
    images: Array.from(new Set(input.images ?? [])),
    songs: uniqueSongs,
  }
}

/** 日历事件标签截断（与 recordCalendarEvent 的 60 字上限对齐） */
function clipLabel(title: string): string {
  return title.length > 40 ? `${title.slice(0, 40)}…` : title
}

export const useDiaryStore = create<DiaryStore>()(
  persist(
    (set, get) => ({
      dailyRecords: {},
      posts: [],
      calendarEvents: {},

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
        // 自动记录一条听歌日历事件（纯后台，用户无感）
        get().recordCalendarEvent('song_play', `播放 ${song.title} · ${song.artist}`)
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
        // 自动记录一条日记发布事件到日历（截断内容作展示用 label）
        const label = trimmed.length > 40 ? `${trimmed.slice(0, 40)}…` : trimmed
        get().recordCalendarEvent('diary_publish', `发布灵感「${label}」${mood ? `· ${mood}` : ''}`)
      },

      saveDiaryEntry: (input) => {
        const normalized = normalizeDiaryInput(input)
        if (Object.keys(validateDiaryEntry(normalized)).length > 0) return null
        const post: DiaryPost = {
          id: generateId(),
          date: todayKey(),
          title: normalized.title,
          content: normalized.content,
          mood: normalized.mood,
          images: normalized.images && normalized.images.length > 0 ? normalized.images : undefined,
          songs: normalized.songs && normalized.songs.length > 0 ? normalized.songs : undefined,
          createdAt: Date.now(),
        }
        set((s) => ({ posts: [post, ...s.posts] }))
        get().recordCalendarEvent('diary_publish', `发布日记「${clipLabel(post.title!)}」`)
        return post
      },

      updateDiaryPost: (id, input) => {
        const normalized = normalizeDiaryInput(input)
        if (Object.keys(validateDiaryEntry(normalized)).length > 0) return null
        const existing = get().posts.find((p) => p.id === id)
        if (!existing) return null
        const updated: DiaryPost = {
          ...existing,
          title: normalized.title,
          content: normalized.content,
          mood: normalized.mood,
          images: normalized.images && normalized.images.length > 0 ? normalized.images : undefined,
          songs: normalized.songs && normalized.songs.length > 0 ? normalized.songs : undefined,
          updatedAt: Date.now(),
        }
        set((s) => ({ posts: s.posts.map((p) => (p.id === id ? updated : p)) }))
        get().recordCalendarEvent('diary_publish', `编辑日记「${clipLabel(updated.title ?? '')}」`)
        return updated
      },

      deletePost: (id) => {
        set((s) => ({ posts: s.posts.filter((p) => p.id !== id) }))
      },

      recordCalendarEvent: (kind, label) => {
        const date = todayKey()
        const now = Date.now()
        set((s) => {
          const prev = s.calendarEvents[date] ?? []
          const truncatedLabel = label.slice(0, 60)
          // 同一时间（±60s 窗口）+ 同 kind + 同 label 只保留最后一条：
          // 从尾部向前扫描，移除所有同窗口同事件的旧条目，再追加当前条目
          const windowMs = 60_000
          const deduped = prev.filter((e) => {
            if (e.kind !== kind || e.label !== truncatedLabel) return true
            // 检查是否与当前时间在 60s 内（与任意一条同事件条目时间差 < 60s 则视为重复）
            return Math.abs(e.at - now) >= windowMs
          })
          const event: CalendarEvent = { date, kind, label: truncatedLabel, at: now }
          return {
            calendarEvents: {
              ...s.calendarEvents,
              [date]: [...deduped, event].slice(-CALENDAR_PER_DAY_LIMIT),
            },
          }
        })
        pruneCalendarEvents(get())
      },
    }),
    {
      name: 'qingyan-diary',
      storage: createStoreStorage(),
      partialize: (s) => ({
        dailyRecords: s.dailyRecords,
        posts: s.posts,
        calendarEvents: s.calendarEvents,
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

/** 音乐日历事件保留天数上限 */
const CALENDAR_RETENTION_DAYS = 180
/** 每日日历事件上限 */
const CALENDAR_PER_DAY_LIMIT = 100

/**
 * 裁剪超限的日历事件：按日期键降序保留最近 CALENDAR_RETENTION_DAYS 个，
 * 其余删除。调用后若发生裁剪则写回 store。
 */
function pruneCalendarEvents(store: { calendarEvents: Record<string, CalendarEvent[]> }): void {
  const keys = Object.keys(store.calendarEvents).sort()
  if (keys.length <= CALENDAR_RETENTION_DAYS) return
  const drop = new Set(keys.slice(0, keys.length - CALENDAR_RETENTION_DAYS))
  const next: Record<string, CalendarEvent[]> = {}
  for (const k of Object.keys(store.calendarEvents)) {
    if (!drop.has(k)) next[k] = store.calendarEvents[k]
  }
  useDiaryStore.setState({ calendarEvents: next })
}

export default useDiaryStore
