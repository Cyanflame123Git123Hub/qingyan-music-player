/**
 * growthStore - 成长勋章终身累计状态（C1）
 *
 * 设计原则（对应改进计划 §4）：
 * - 独立、永不裁剪：与 diaryStore.dailyRecords（90 天裁剪）解耦，终身计数器只增不减；
 * - 版本化信封：schemaVersion 字段，未来扩展可无损迁移；
 * - 一次迁移：首次加载时从 StatsPlugin 的 localStorage 读入 totalPlays/totalTime；
 * - 并发安全：用 set(state => ...) 函数式更新防丢更新。
 *
 * 数据源（C1 只建地基，C2 接入有效播放判定）：
 * - totalListenSeconds：由 addListenSeconds(秒) 累加（复用 useDiaryAutoLog 的 1s 计时器）
 * - validPlayCount：由 recordValidPlay() 累加（C2 实现阈值判定后调用）
 * - totalPosts：由 recordPost() 累加（publishPost 时调用）
 * - maxStreak / consecutiveDays：由 recordDay() 维护（C2 接入）
 * - firstActiveDate / lastActiveDate：首次与最近活跃日（YYYY-MM-DD 本地日期键）
 *
 * uniqueSongs 不存全量路径数组（10 万首逼近 localStorage 5MB 上限），
 * 改存 hash 集合（FNV-1a 32-bit），内存占用可控且去重判定 O(1)。
 */
import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { todayKey } from '@/stores/diaryStore'

// ============================================================================
// 类型
// ============================================================================

/** 终身累计（只增不减，无裁剪） */
export interface GrowthLifetime {
  /** 累计真实收听秒数 */
  totalListenSeconds: number
  /** 有效播放次数（C2：分段 ≥30s 或 ≥ 时长 50% 才计） */
  validPlayCount: number
  /** 累计发布日记数 */
  totalPosts: number
  /** 最长连续听歌天数 */
  maxStreak: number
  /** 当前连续天数（今日未听则冻结；隔日听歌重置为 1） */
  currentStreak: number
  /** 首次活跃日（YYYY-MM-DD） */
  firstActiveDate: string | null
  /** 最近活跃日（YYYY-MM-DD） */
  lastActiveDate: string | null
}

/** 成长状态（版本化信封） */
export interface GrowthState {
  /** 数据 schema 版本（扩展字段时 +1） */
  schemaVersion: number
  lifetime: GrowthLifetime
  /** 听过的歌曲 hash 集合（FNV-1a 32-bit，去重 + 控制内存） */
  uniqueSongHashes: string[]
  /** 已迁移过 StatsPlugin 数据（避免重复迁移） */
  migratedFromStats: boolean
}

interface GrowthActions {
  /** 累加真实收听秒数（由 useDiaryAutoLog 的 1s 计时器驱动） */
  addListenSeconds: (seconds: number) => void
  /** 记录一次有效播放（C2 阈值判定通过后调用） */
  recordValidPlay: (songPath: string) => void
  /** 记录一次日记发布 */
  recordPost: () => void
  /** 记录今日活跃（维护连续天数；幂等，同日多次调用不重复计） */
  recordDay: () => void
  /** 关闭成长记录（C4 开关）：停止后续累加，已有数据保留 */
  setTrackingEnabled: (enabled: boolean) => void
  /** 一次性迁移 StatsPlugin 数据（老用户） */
  migrateFromStats: (totalPlays: number, totalTime: number) => void
}

/** 运行时成长记录开关（不持久化，避免误关；C4 成就页提供 UI 开关） */
interface GrowthRuntime {
  trackingEnabled: boolean
}

// ============================================================================
// 工具
// ============================================================================

/** FNV-1a 32-bit hash（字符串 → 8 位十六进制） */
export function hashSongPath(path: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < path.length; i++) {
    h ^= path.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

/** 本地日期键（YYYY-MM-DD） */
function dateKey(d: Date = new Date()): string {
  return todayKey(d)
}

/** 两日是否相邻（差 1 天） */
function isAdjacentDays(a: string, b: string): boolean {
  const da = new Date(a + 'T00:00:00')
  const db = new Date(b + 'T00:00:00')
  const diff = Math.abs(db.getTime() - da.getTime())
  return diff === 86400000
}

// ============================================================================
// Store
// ============================================================================

const SCHEMA_VERSION = 1

const initialLifetime: GrowthLifetime = {
  totalListenSeconds: 0,
  validPlayCount: 0,
  totalPosts: 0,
  maxStreak: 0,
  currentStreak: 0,
  firstActiveDate: null,
  lastActiveDate: null,
}

export const useGrowthStore = create<GrowthState & GrowthActions & GrowthRuntime>()(
  persist(
    (set, get) => ({
      schemaVersion: SCHEMA_VERSION,
      lifetime: { ...initialLifetime },
      uniqueSongHashes: [],
      migratedFromStats: false,
      trackingEnabled: true,

      addListenSeconds: (seconds) => {
        const secs = Math.max(0, Math.round(seconds))
        if (secs === 0 || !get().trackingEnabled) return
        set((s) => ({
          lifetime: { ...s.lifetime, totalListenSeconds: s.lifetime.totalListenSeconds + secs },
        }))
      },

      recordValidPlay: (songPath) => {
        if (!get().trackingEnabled) return
        const hash = hashSongPath(songPath)
        set((s) => {
          const unique = !s.uniqueSongHashes.includes(hash)
          return {
            lifetime: { ...s.lifetime, validPlayCount: s.lifetime.validPlayCount + 1 },
            uniqueSongHashes: unique ? [...s.uniqueSongHashes, hash] : s.uniqueSongHashes,
          }
        })
      },

      recordPost: () => {
        if (!get().trackingEnabled) return
        set((s) => ({
          lifetime: { ...s.lifetime, totalPosts: s.lifetime.totalPosts + 1 },
        }))
      },

      recordDay: () => {
        if (!get().trackingEnabled) return
        const today = dateKey()
        set((s) => {
          const lt = s.lifetime
          const first = lt.firstActiveDate ?? today
          // 连续天数判定：今日已记录过 → 幂等返回
          if (lt.lastActiveDate === today) return s
          // 昨日活跃 → currentStreak +1；隔日听歌 → 重置为 1
          const streak = lt.lastActiveDate && isAdjacentDays(lt.lastActiveDate, today)
            ? lt.currentStreak + 1
            : 1
          return {
            ...s,
            lifetime: {
              ...lt,
              firstActiveDate: first,
              lastActiveDate: today,
              currentStreak: streak,
              maxStreak: Math.max(lt.maxStreak, streak),
            },
          }
        })
      },

      setTrackingEnabled: (enabled) => {
        set({ trackingEnabled: enabled })
      },

      migrateFromStats: (totalPlays, totalTime) => {
        const s = get()
        if (s.migratedFromStats) return
        set(() => ({
          migratedFromStats: true,
          lifetime: {
            ...s.lifetime,
            validPlayCount: s.lifetime.validPlayCount + totalPlays,
            totalListenSeconds: s.lifetime.totalListenSeconds + Math.max(0, Math.round(totalTime)),
          },
        }))
      },
    }),
    {
      name: 'qingyan-growth',
      storage: createJSONStorage(() => localStorage),
      // 只持久化数据，不持久化 actions
      partialize: (s) => ({
        schemaVersion: s.schemaVersion,
        lifetime: s.lifetime,
        uniqueSongHashes: s.uniqueSongHashes,
        migratedFromStats: s.migratedFromStats,
      }),
      // 旧数据缺字段时补齐
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<GrowthState>
        const cur = current
        const lt = { ...initialLifetime, ...(p.lifetime ?? {}) }
        // 防御：只增不减，迁移后若 lifetime 字段为 NaN/负数归零
        lt.totalListenSeconds = Math.max(0, lt.totalListenSeconds || 0)
        lt.validPlayCount = Math.max(0, lt.validPlayCount || 0)
        return {
          ...cur,
          schemaVersion: p.schemaVersion ?? SCHEMA_VERSION,
          lifetime: lt,
          uniqueSongHashes: Array.isArray(p.uniqueSongHashes) ? p.uniqueSongHashes : [],
          migratedFromStats: !!p.migratedFromStats,
        }
      },
    },
  ),
)

export default useGrowthStore
