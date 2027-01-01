/**
 * Zustand Store - 播放队列状态
 */

import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { createStoreStorage } from '@/utils/storeStorage'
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
 * @param manual 是否为用户手动切歌（P7）：单曲循环下自动回退重播当前曲，
 *               手动按「上一首」应回到队列上一首（循环回绕），符合主流播放器习惯
 * @returns 索引，或 -1 表示没有上一首
 */
function resolveModePrevIndex(items: QueueItem[], currentIndex: number, mode: PlayMode, manual = false): number {
  switch (mode) {
    case 'single':
      return manual ? (currentIndex - 1 + items.length) % items.length : currentIndex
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

/** P2 持久化快照：超长队列按「保留最近使用」截断 1000 条并重映射当前索引（partialize/merge 共用） */
const MAX_PERSIST = 1000
/** 「下一首播放」插队队列入队上限（FIFO，保留最早的）；内存与持久化共用同一上限 */
export const MAX_INTERRUPT = 100
/** 标记历史中的插队曲，区别于已被移出原队列的普通历史项 */
const INTERRUPT_SOURCE = 'interrupt'
function queuePersistSnapshot(s: {
  mode: PlayMode
  items: QueueItem[]
  currentIndex: number
  interrupt: QueueItem[]
}): {
  mode: PlayMode
  items: QueueItem[]
  currentIndex: number
  interrupt: QueueItem[]
} {
  const items = s.items.length > MAX_PERSIST
    ? s.items.slice(s.items.length - MAX_PERSIST)
    : s.items
  const currentIndex = s.items.length > MAX_PERSIST
    ? Math.max(0, s.currentIndex - (s.items.length - MAX_PERSIST))
    : s.currentIndex
  const interrupt = s.interrupt.length > MAX_INTERRUPT
    ? s.interrupt.slice(0, MAX_INTERRUPT)
    : s.interrupt
  return { mode: s.mode, items, currentIndex, interrupt }
}

/** 校验持久化队列项（唯一绕过类型系统的入口，失效项丢弃） */
function sanitizeQueueItems(raw: unknown): QueueItem[] {
  if (!Array.isArray(raw)) return []
  return (raw as unknown[]).filter(
    (it): it is QueueItem =>
      typeof it === 'object' && it !== null &&
      typeof (it as QueueItem).song === 'object' && (it as QueueItem).song !== null &&
      typeof (it as QueueItem).song.id === 'string' &&
      typeof (it as QueueItem).song.path === 'string',
  )
}

interface QueueStore extends QueueState {
  /** 当前在播的插队歌（不持久化，仅用于 history 回退溯源） */
  activeInterrupt: QueueItem | null
  /** 经「上一首」回到插队曲时记录的原队列停留索引（不持久化），下一次 playNext 先恢复到该位置，避免跳过原当前曲 */
  interruptResumeIndex: number | null
  // Actions
  setQueue: (songs: Song[], startIndex?: number) => void
  addToQueue: (song: Song, afterIndex?: number) => void
  /** 「下一首播放」：仅入队不切歌（无播放副作用）；已入队或为当前在播曲则忽略；返回是否入队 */
  enqueueNext: (song: Song) => boolean
  removeInterrupt: (index: number) => void
  clearInterrupt: () => void
  removeFromQueue: (index: number) => void
  moveInQueue: (fromIndex: number, toIndex: number) => void
  setQueueMode: (mode: PlayMode) => void
  setCurrentIndex: (index: number) => void
  /** 播放下一首；options.manual=true 表示用户手动切歌（单曲循环下切到下一首而非重播当前曲，P4） */
  playNext: (options?: { manual?: boolean }) => QueueItem | null
  /** 播放上一首；options.manual=true 表示用户手动切歌（单曲循环下无历史时回退上一首而非重播，P7） */
  playPrev: (options?: { manual?: boolean }) => QueueItem | null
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
      interrupt: [],
      activeInterrupt: null,
      interruptResumeIndex: null,

      setQueue: (songs, startIndex = 0) =>
        set({
          items: songs.map((s) => ({ song: s })),
          currentIndex: Math.max(0, Math.min(startIndex, songs.length - 1)),
          history: [],
          interrupt: [],
          activeInterrupt: null,
          interruptResumeIndex: null,
        }),

      addToQueue: (song, afterIndex) =>
        set((s) => {
          const insertAt = afterIndex !== undefined ? afterIndex + 1 : s.items.length
          const newItems = [...s.items]
          newItems.splice(insertAt, 0, { song })
          return { items: newItems }
        }),

      enqueueNext: (song) => {
        const { items, currentIndex, interrupt, activeInterrupt } = get()
        const currentId = (activeInterrupt ?? items[currentIndex])?.song.id
        if (song.id === currentId) return false
        if (interrupt.some((item) => item.song.id === song.id)) return false
        // 内存与持久化同口径限流：满 100 条直接拒收，避免内存无限增长、重启后被快照截断静默丢失
        if (interrupt.length >= MAX_INTERRUPT) return false
        set({ interrupt: [...interrupt, { song, source: INTERRUPT_SOURCE }] })
        return true
      },

      removeInterrupt: (index) =>
        set((s) => ({ interrupt: s.interrupt.filter((_, i) => i !== index) })),

      clearInterrupt: () => set({ interrupt: [] }),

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

      // 显式点选原队列曲目即离开插队曲：先把离开的插队曲记入历史（供「上一首」回溯），
      // 再清 activeInterrupt / interruptResumeIndex，避免后续 playNext 重复压入陈旧插队曲
      setCurrentIndex: (currentIndex) =>
        set((s) => {
          const leaving = s.activeInterrupt
          const target = s.items[currentIndex]
          return {
            currentIndex,
            activeInterrupt: null,
            interruptResumeIndex: null,
            history:
              leaving && target && leaving.song.id !== target.song.id
                ? pushHistory(s.history, leaving)
                : s.history,
          }
        }),

      playNext: (options) => {
        const { items, currentIndex, mode, history, interrupt, activeInterrupt, interruptResumeIndex } = get()
        if (items.length === 0 && interrupt.length === 0) return null
        const manual = options?.manual === true

        // 「下一首播放」插队队列优先：与播放模式正交（single/shuffle 同样先播插队歌）
        if (interrupt.length > 0) {
          const nextItem = interrupt[0]
          const current = activeInterrupt ?? items[currentIndex]
          set({
            interrupt: interrupt.slice(1),
            activeInterrupt: nextItem,
            // 离开的当前曲入历史（同曲不重复入栈）；currentIndex 保持不变
            history: current && current.song.id !== nextItem.song.id ? pushHistory(history, current) : history,
          })
          return nextItem
        }
        if (items.length === 0) return null

        // 单曲循环：当前在播插队歌且为自动续播时，重播该插队歌（不跳回原队列）
        if (mode === 'single' && !manual && activeInterrupt) return activeInterrupt

        // P1：经「上一首」从历史回到插队曲后，下一次「下一首」先恢复到离开时的原队列位置
        // （如 s0→x→s1→上一首(回到 x)→下一首 若不恢复会直接跳到 s2，s1 被跳过且 x 再次入栈）
        if (activeInterrupt && interruptResumeIndex !== null) {
          const resumeIdx = Math.max(0, Math.min(interruptResumeIndex, items.length - 1))
          const resumeItem = items[resumeIdx]
          set({
            currentIndex: resumeIdx,
            activeInterrupt: null,
            interruptResumeIndex: null,
            // 离开的插队曲入历史（同曲不重复入栈），往返后仍可再「上一首」回到它
            history: activeInterrupt.song.id !== resumeItem.song.id
              ? pushHistory(history, activeInterrupt)
              : history,
          })
          return resumeItem
        }

        let nextIndex: number

        switch (mode) {
          case 'single':
            // P4：自动播完（单曲循环语义）仍重播当前曲；用户手动点下一首时切到下一首
            // （循环回绕），避免"手动点下一首却重播当前曲"与主流播放器习惯不符
            nextIndex = manual ? (currentIndex + 1) % items.length : currentIndex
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
        const current = activeInterrupt ?? items[currentIndex]
        const leaving = activeInterrupt !== null || nextIndex !== currentIndex
        set({
          currentIndex: nextIndex,
          activeInterrupt: null,
          interruptResumeIndex: null,
          // P6：单曲循环自动重播（含单曲队列 loop/shuffle 原地回绕）索引未变时不入历史栈，
          // 否则最多 50 条的历史会被同一首歌刷满，切到其他模式后「上一首」回溯异常
          history: leaving && current ? pushHistory(history, current) : history,
        })
        return nextItem
      },

      playPrev: (options) => {
        const { items, currentIndex, mode, history } = get()

        // 优先回溯历史：历史栈顶才是真实上一首（shuffle 下线性回退是错的）。
        // 弹出栈顶，避免连续按上一首反复跳回同一首。
        const histIndex = indexFromHistory(items, history)
        if (histIndex !== -1) {
          set({
            currentIndex: histIndex,
            history: history.slice(0, -1),
            activeInterrupt: null,
            interruptResumeIndex: null,
          })
          return items[histIndex]
        }

        // 历史栈顶不在 items（此前播过的插队歌）：直接弹出并恢复 activeInterrupt。
        // 与 playNext 允许空队列消费插队曲对称：空队列时也能经历史回到插队曲；
        // 同时记录恢复点，下一次 playNext 先回到离开时的原队列位置（P1）。
        const lastHist = history[history.length - 1]
        if (lastHist?.source === INTERRUPT_SOURCE && !items.some((it) => it.song.id === lastHist.song.id)) {
          set({
            history: history.slice(0, -1),
            activeInterrupt: lastHist,
            interruptResumeIndex: currentIndex,
          })
          return lastHist
        }

        if (items.length === 0) return null

        // 无可用历史（如用户点选歌曲后直接按上一首）：按播放模式回退
        const prevIndex = resolveModePrevIndex(items, currentIndex, mode, options?.manual === true)
        if (prevIndex === -1) return null
        set({ currentIndex: prevIndex, activeInterrupt: null, interruptResumeIndex: null })
        return items[prevIndex]
      },
      clearHistory: () => set({ history: [] }),

      /** 只读：查看下一首（不推进索引） */
      peekNext: (): QueueItem | null => {
        const { items, currentIndex, mode, interrupt, activeInterrupt, interruptResumeIndex } = get()
        // 插队队列优先（与 playNext 对齐）
        if (interrupt.length > 0) return interrupt[0]
        if (items.length === 0) return null
        // 单曲循环：在播插队歌时预览该插队歌
        if (mode === 'single' && activeInterrupt) return activeInterrupt
        // 与 playNext 对齐：经上一首回到插队曲后，预览原队列恢复点而非按模式推进
        if (activeInterrupt && interruptResumeIndex !== null) {
          return items[Math.max(0, Math.min(interruptResumeIndex, items.length - 1))] ?? null
        }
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
        // 与 playPrev 保持一致：优先预览历史栈顶（含不在 items 中的插队歌，空队列同样可用）
        const histIndex = indexFromHistory(items, history)
        if (histIndex !== -1) return items[histIndex] ?? null
        const lastHist = history[history.length - 1]
        if (lastHist?.source === INTERRUPT_SOURCE) return lastHist
        if (items.length === 0) return null
        const prevIndex = resolveModePrevIndex(items, currentIndex, mode)
        return prevIndex === -1 ? null : items[prevIndex] ?? null
      },
    }),
    {
      name: 'qingyan-queue',
      // 镜像窗口（迷你播放器 / 桌面背景）只读：防止迷你窗写 mode 时用陈旧队列快照覆盖主窗口持久化
      storage: createStoreStorage(),
      // P2（播放模式审核）：队列结构与当前索引持久化，应用重启后恢复上次播放上下文
      // （不自动播放，isPlaying 恒为 false；用户点播放/双击即可续听）。
      // 历史栈不持久化：重启后无"真实上一首"，playPrev 走模式回退（可接受）。
      partialize: (s) => queuePersistSnapshot(s),
      /**
       * 持久化数据是唯一绕过类型系统的入口（localStorage 可能残留旧版本或被手改的值）。
       * 不校验时非法模式会让 playNext 静默走 default 分支按顺序播放，
       * 同时 UI 查不到该模式、显示不出名称。
       */
      merge: (persisted, current) => {
        const saved = persisted as {
          mode?: unknown
          items?: unknown
          currentIndex?: unknown
          interrupt?: unknown
        } | undefined
        // 队列结构校验：数组且每项含合法 song（id/path 为字符串），失效项整体丢弃回落空队列
        let items = current.items
        if (Array.isArray(saved?.items)) {
          const valid = sanitizeQueueItems(saved.items)
          if (valid.length > 0) items = valid
        }
        const interrupt = saved?.interrupt === undefined
          ? current.interrupt
          : sanitizeQueueItems(saved.interrupt).map((item) => ({ ...item, source: INTERRUPT_SOURCE }))
        // currentIndex 校验：越界/非法收敛到 [0, items.length-1]；
        // 随后走持久化快照截断（手改/旧版本的超长数据同样收敛到 1000 条上限）
        const rawIndex = typeof saved?.currentIndex === 'number' ? saved.currentIndex : 0
        const validatedIndex = Math.max(0, Math.min(rawIndex, items.length - 1))
        const snapshot = queuePersistSnapshot({
          mode: isPlayMode(saved?.mode) ? saved.mode : current.mode,
          items,
          currentIndex: validatedIndex,
          interrupt,
        })
        return { ...current, ...snapshot, activeInterrupt: null, interruptResumeIndex: null }
      },
    }
  )
)
