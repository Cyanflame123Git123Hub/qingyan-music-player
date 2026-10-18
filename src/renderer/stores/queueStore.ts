/**
 * Zustand Store - 播放队列状态
 */

import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { Song, PlayMode } from '@/types'
import { isPlayMode } from '@/types'
import type { QueueState, QueueItem } from '@/types/models'

/** 历史上限：最多保留 50 条，防止长时间播放后内存线性增长 */
const MAX_HISTORY = 50

/** 追加一条历史，超出上限则丢弃最旧记录 */
function pushHistory(history: QueueItem[], item: QueueItem): QueueItem[] {
  return history.length >= MAX_HISTORY
    ? [...history.slice(history.length - MAX_HISTORY + 1), item]
    : [...history, item]
}

/**
 * 取历史栈顶（最近一次播放过的歌曲）在当前队列中的索引。
 * 队列可能已被增删改，歌曲不存在时返回 -1。
 * playPrev/peekPrev 调用频率低、MAX_HISTORY=50 限制了队列规模，
 * 用 for 循环替代 findIndex（零 GC 分配，性能等价但更轻）。
 */
function indexFromHistory(items: QueueItem[], history: QueueItem[]): number {
  if (history.length === 0) return -1
  const lastId = history[history.length - 1].song.id
  for (let i = 0; i < items.length; i++) {
    if (items[i].song.id === lastId) return i
  }
  return -1
}

/**
 * 无有效历史时，按播放模式解析"上一首"应落到的索引。
 * @returns 索引，或 -1 表示没有上一首
 */
function resolveModePrevIndex(items: QueueItem[], currentIndex: number, mode: PlayMode): number {
  switch (mode) {
    case 'single':
      // 单曲循环：重播当前曲
      return currentIndex
    case 'loop':
      return (currentIndex - 1 + items.length) % items.length
    case 'shuffle':
      // 与 playNext 一致：随机取一个非当前索引
      return items.length > 1
        ? (currentIndex + 1 + Math.floor(Math.random() * (items.length - 1))) % items.length
        : 0
    default: // sequential
      return currentIndex > 0 ? currentIndex - 1 : -1
  }
}

interface QueueStore extends QueueState {
  // Actions
  setQueue: (songs: Song[], startIndex?: number) => void
  addToQueue: (song: Song, afterIndex?: number) => void
  removeFromQueue: (index: number) => void
  moveInQueue: (fromIndex: number, toIndex: number) => void
  setQueueMode: (mode: PlayMode) => void
  setCurrentIndex: (index: number) => void
  playNext: () => QueueItem | null
  playPrev: () => QueueItem | null
  clearHistory: () => void
  /** 只读：查看下一首（不推进索引） */
  peekNext: () => QueueItem | null
  /** 只读：查看上一首（不推进索引） */
  peekPrev: () => QueueItem | null
}

export const useQueueStore = create<QueueStore>()(
  persist(
    (set, get) => ({
      items: [],
      currentIndex: 0,
      mode: 'sequential',
      history: [],

      setQueue: (songs, startIndex = 0) =>
        set({
          items: songs.map((s) => ({ song: s })),
          currentIndex: Math.max(0, Math.min(startIndex, songs.length - 1)),
          history: [],
        }),

      addToQueue: (song, afterIndex) =>
        set((s) => {
          const insertAt = afterIndex !== undefined ? afterIndex + 1 : s.items.length
          const newItems = [...s.items]
          newItems.splice(insertAt, 0, { song })
          return { items: newItems }
        }),

      removeFromQueue: (index) =>
        set((s) => {
          const newItems = s.items.filter((_, i) => i !== index)
          const newIndex =
            s.currentIndex >= index && s.currentIndex > 0
              ? s.currentIndex - 1
              : s.currentIndex
          return {
            items: newItems,
            currentIndex: Math.min(newIndex, newItems.length - 1),
          }
        }),

      moveInQueue: (fromIndex, toIndex) =>
        set((s) => {
          const newItems = [...s.items]
          const [item] = newItems.splice(fromIndex, 1)
          newItems.splice(toIndex, 0, item)
          const newIndex =
            s.currentIndex === fromIndex
              ? toIndex
              : s.currentIndex === toIndex
                ? fromIndex
                : s.currentIndex
          return { items: newItems, currentIndex: newIndex }
        }),

      setQueueMode: (mode) => set({ mode }),

      setCurrentIndex: (currentIndex) => set({ currentIndex }),

      playNext: () => {
        const { items, currentIndex, mode, history } = get()
        if (items.length === 0) return null

        let nextIndex: number

        switch (mode) {
          case 'single':
            nextIndex = currentIndex
            break
          case 'shuffle':
            // F-03: 排除当前索引，避免随机到自身形成"死循环"
            // 算法：在 [currentIndex+1, currentIndex+items.length-1] 区间取随机偏移再 mod
            nextIndex =
              items.length > 1
                ? (currentIndex + 1 + Math.floor(Math.random() * (items.length - 1))) %
                  items.length
                : 0
            break
          case 'loop':
            nextIndex = (currentIndex + 1) % items.length
            break
          default: // sequential
            if (currentIndex >= items.length - 1) return null
            nextIndex = currentIndex + 1
        }

        const nextItem = items[nextIndex]
        set({
          currentIndex: nextIndex,
          history: pushHistory(history, items[currentIndex]),
        })
        return nextItem
      },

      playPrev: () => {
        const { items, currentIndex, mode, history } = get()
        if (items.length === 0) return null

        // 优先回溯历史：shuffle 等模式下线性回退是错的，历史栈顶才是真实上一首。
        // 弹出栈顶，避免连续按"上一首"反复跳回同一首。
        const histIndex = indexFromHistory(items, history)
        if (histIndex !== -1) {
          set({ currentIndex: histIndex, history: history.slice(0, -1) })
          return items[histIndex]
        }

        // 无可用历史（如用户点选歌曲后直接按上一首）：按播放模式回退
        const prevIndex = resolveModePrevIndex(items, currentIndex, mode)
        if (prevIndex === -1) return null
        set({ currentIndex: prevIndex })
        return items[prevIndex]
      },

      clearHistory: () => set({ history: [] }),

      /** 只读：查看下一首（不推进索引） */
      peekNext: (): QueueItem | null => {
        const { items, currentIndex, mode } = get()
        if (items.length === 0) return null
        let nextIndex: number
        switch (mode) {
          case 'single':
            nextIndex = currentIndex
            break
          case 'shuffle':
            // F-03: 与 playNext 保持一致的随机算法，避免预览到自身
            nextIndex =
              items.length > 1
                ? (currentIndex + 1 + Math.floor(Math.random() * (items.length - 1))) %
                  items.length
                : 0
            break
          case 'loop':
            nextIndex = (currentIndex + 1) % items.length
            break
          default: // sequential
            if (currentIndex >= items.length - 1) return null
            nextIndex = currentIndex + 1
        }
        return items[nextIndex] ?? null
      },

      /** 只读：查看上一首（不推进索引） */
      peekPrev: (): QueueItem | null => {
        const { items, currentIndex, mode, history } = get()
        if (items.length === 0) return null
        // 与 playPrev 保持一致：优先预览历史栈顶
        const histIndex = indexFromHistory(items, history)
        const prevIndex =
          histIndex !== -1 ? histIndex : resolveModePrevIndex(items, currentIndex, mode)
        return prevIndex === -1 ? null : items[prevIndex] ?? null
      },
    }),
    {
      name: 'qingyan-queue',
      partialize: (s) => ({
        mode: s.mode,
      }),
      /**
       * 持久化数据是唯一绕过类型系统的入口（localStorage 可能残留旧版本或被手改的值）。
       * 不校验时非法模式会让 playNext 静默走 default 分支按顺序播放，
       * 同时 UI 查不到该模式、显示不出名称。
       */
      merge: (persisted, current) => {
        const saved = persisted as { mode?: unknown } | undefined
        return { ...current, mode: isPlayMode(saved?.mode) ? saved.mode : current.mode }
      },
    }
  )
)
