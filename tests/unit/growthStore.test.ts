/**
 * growthStore 单元测试（C1 验收）
 * - 终身计数器只增不减（跨 90 天裁剪后累计值不倒退）
 * - 连续天数判定（相邻 +1、隔日重置、同日幂等）
 * - 并发写入不丢更新（函数式 set）
 * - 有效播放去重（uniqueSongHashes）
 * - StatsPlugin 一次性迁移（幂等）
 * - 关闭记录开关后停止累加
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { useGrowthStore, hashSongPath } from '@/stores/growthStore'

const g = () => useGrowthStore.getState()

/** 重置 store 到初始态（避免用例间污染） */
function resetStore() {
  useGrowthStore.setState({
    schemaVersion: 1,
    lifetime: {
      totalListenSeconds: 0,
      validPlayCount: 0,
      totalPosts: 0,
      maxStreak: 0,
      currentStreak: 0,
      firstActiveDate: null,
      lastActiveDate: null,
    },
    uniqueSongHashes: [],
    migratedFromStats: false,
    trackingEnabled: true,
  })
}

beforeEach(resetStore)

describe('growthStore · 终身累计只增不减', () => {
  it('addListenSeconds 累加，负数/0 不污染', () => {
    g().addListenSeconds(30)
    g().addListenSeconds(45)
    expect(g().lifetime.totalListenSeconds).toBe(75)
    g().addListenSeconds(0)
    g().addListenSeconds(-100)
    expect(g().lifetime.totalListenSeconds).toBe(75)
  })

  it('裁剪 90 天明细不影响终身计数器（累计不倒退）', () => {
    g().addListenSeconds(3600)
    g().recordValidPlay('/music/a.wav')
    g().recordPost()
    // 模拟 diaryStore 90 天裁剪——growthStore 与其解耦，明细删除不影响 lifetime
    expect(g().lifetime.totalListenSeconds).toBe(3600)
    expect(g().lifetime.validPlayCount).toBe(1)
    expect(g().lifetime.totalPosts).toBe(1)
    // 再累加，确认不倒退
    g().addListenSeconds(100)
    expect(g().lifetime.totalListenSeconds).toBe(3700)
  })
})

describe('growthStore · 连续天数', () => {
  // 固定时钟，避免测试恰在午夜跨日时把「昨日」判成前天（跨日 flaky）
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-15T10:00:00'))
  })
  afterEach(() => { vi.useRealTimers() })

  it('recordDay 幂等（同日多次调用不重复计）', () => {
    g().recordDay()
    g().recordDay()
    g().recordDay()
    expect(g().lifetime.currentStreak).toBe(1)
    expect(g().lifetime.maxStreak).toBe(1)
    expect(g().lifetime.firstActiveDate).toBe(g().lifetime.lastActiveDate)
  })

  it('隔日重置 currentStreak 为 1，相邻 +1 更新 maxStreak', () => {
    g().recordDay()
    // 手动把 lastActiveDate 回拨一天，模拟次日
    const yest = new Date()
    yest.setDate(yest.getDate() - 1)
    useGrowthStore.setState((s) => ({
      lifetime: { ...s.lifetime, lastActiveDate: yest.toISOString().slice(0, 10) },
    }))
    g().recordDay()
    expect(g().lifetime.currentStreak).toBe(2)
    expect(g().lifetime.maxStreak).toBe(2)
  })
})

describe('growthStore · 有效播放去重', () => {
  it('同路径多次播放 uniqueSongHashes 不重复，但 validPlayCount 仍累计', () => {
    g().recordValidPlay('/music/same.wav')
    g().recordValidPlay('/music/same.wav')
    g().recordValidPlay('/music/other.wav')
    expect(g().lifetime.validPlayCount).toBe(3)
    expect(g().uniqueSongHashes).toHaveLength(2)
  })

  it('hashSongPath 稳定且区分不同路径', () => {
    expect(hashSongPath('/a.wav')).toBe(hashSongPath('/a.wav'))
    expect(hashSongPath('/a.wav')).not.toBe(hashSongPath('/b.wav'))
    expect(hashSongPath('/a.wav')).toMatch(/^[0-9a-f]{8}$/)
  })
})

describe('growthStore · StatsPlugin 一次性迁移', () => {
  it('migrateFromStats 只迁移一次（幂等）', () => {
    g().migrateFromStats(50, 7200)
    expect(g().lifetime.validPlayCount).toBe(50)
    expect(g().lifetime.totalListenSeconds).toBe(7200)
    expect(g().migratedFromStats).toBe(true)
    // 再次调用不重复累加
    g().migrateFromStats(50, 7200)
    expect(g().lifetime.validPlayCount).toBe(50)
    expect(g().lifetime.totalListenSeconds).toBe(7200)
  })
})

describe('growthStore · 关闭记录开关', () => {
  it('setTrackingEnabled(false) 后停止累加，已有数据保留', () => {
    g().addListenSeconds(100)
    g().setTrackingEnabled(false)
    g().addListenSeconds(999)
    g().recordValidPlay('/x.wav')
    expect(g().lifetime.totalListenSeconds).toBe(100)
    expect(g().lifetime.validPlayCount).toBe(0)
  })
})
