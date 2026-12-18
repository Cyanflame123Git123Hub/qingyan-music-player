/**
 * diaryStore 单元测试
 *
 * 覆盖：
 * - recordPlayEnd：playCount 累加、totalListenSeconds 累加、songs 按 path 去重、lastPlayedAt 刷新
 * - addListenSeconds：仅累加收听秒数，不动 playCount/songs
 * - publishPost：trim 空白、空内容不入库、mood 收敛、新帖在前
 * - deletePost：按 id 移除
 * - todayKey：本地日期键格式
 * - pruneDailyRecords（经 recordPlayEnd 触发）：超出保留天数裁剪最旧
 *
 * 注意：diaryStore 为 zustand persist（localStorage），测试间用 useDiaryStore.setState
 * 重置状态，避免污染。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { useDiaryStore, todayKey } from '@/stores/diaryStore'
import type { DiarySongRef } from '@/types'

function ref(title: string, path = `/${title}.mp3`): DiarySongRef {
  return { path, title, artist: 'A', album: 'AL', duration: 200 }
}

function reset(): void {
  useDiaryStore.setState({ dailyRecords: {}, posts: [] })
}

describe('todayKey', () => {
  it('生成本地日期键 YYYY-MM-DD', () => {
    const d = new Date(2026, 11, 18) // 2026-12-18（本地）
    expect(todayKey(d)).toBe('2026-12-18')
  })

  it('月份/日期补零', () => {
    expect(todayKey(new Date(2026, 0, 5))).toBe('2026-01-05')
  })
})

describe('recordPlayEnd', () => {
  beforeEach(reset)

  it('首条记录：playCount=1，songs 含该曲', () => {
    useDiaryStore.getState().recordPlayEnd(ref('s1'), 60)
    const entry = useDiaryStore.getState().dailyRecords[todayKey()]
    expect(entry).toBeDefined()
    expect(entry!.playCount).toBe(1)
    expect(entry!.totalListenSeconds).toBe(60)
    expect(entry!.songs).toHaveLength(1)
    expect(entry!.songs[0].title).toBe('s1')
  })

  it('同曲重复累加 playCount 与收听秒数，songs 保持去重一条', () => {
    useDiaryStore.getState().recordPlayEnd(ref('s1'), 30)
    useDiaryStore.getState().recordPlayEnd(ref('s1'), 45)
    const entry = useDiaryStore.getState().dailyRecords[todayKey()]
    expect(entry!.playCount).toBe(2)
    expect(entry!.totalListenSeconds).toBe(75)
    expect(entry!.songs).toHaveLength(1)
  })

  it('不同歌曲 songs 去重合并', () => {
    useDiaryStore.getState().recordPlayEnd(ref('s1'), 10)
    useDiaryStore.getState().recordPlayEnd(ref('s2'), 10)
    useDiaryStore.getState().recordPlayEnd(ref('s3'), 10)
    const entry = useDiaryStore.getState().dailyRecords[todayKey()]
    expect(entry!.songs).toHaveLength(3)
    expect(entry!.playCount).toBe(3)
  })

  it('0 秒登记（歌曲切换快照）也计 playCount，不影响收听时长', () => {
    useDiaryStore.getState().recordPlayEnd(ref('s1'), 0)
    const entry = useDiaryStore.getState().dailyRecords[todayKey()]
    expect(entry!.playCount).toBe(1)
    expect(entry!.totalListenSeconds).toBe(0)
  })
})

describe('addListenSeconds', () => {
  beforeEach(reset)

  it('累加收听秒数，不创建新歌曲 / 不动 playCount', () => {
    useDiaryStore.getState().recordPlayEnd(ref('s1'), 0) // 先建记录
    useDiaryStore.getState().addListenSeconds(3)
    useDiaryStore.getState().addListenSeconds(4)
    const entry = useDiaryStore.getState().dailyRecords[todayKey()]
    expect(entry!.totalListenSeconds).toBe(7)
    expect(entry!.playCount).toBe(1) // recordPlayEnd 的 0 秒登记仍 +1
  })

  it('无既有记录时创建空歌曲的当日记录', () => {
    useDiaryStore.getState().addListenSeconds(5)
    const entry = useDiaryStore.getState().dailyRecords[todayKey()]
    expect(entry!.totalListenSeconds).toBe(5)
    expect(entry!.playCount).toBe(0)
    expect(entry!.songs).toHaveLength(0)
  })

  it('负数 / 零秒忽略', () => {
    useDiaryStore.getState().recordPlayEnd(ref('s1'), 10)
    useDiaryStore.getState().addListenSeconds(-5)
    useDiaryStore.getState().addListenSeconds(0)
    expect(useDiaryStore.getState().dailyRecords[todayKey()]!.totalListenSeconds).toBe(10)
  })
})

describe('publishPost / deletePost', () => {
  beforeEach(reset)

  it('发布后新帖在前，内容 trim', () => {
    useDiaryStore.getState().publishPost('  第一条  ')
    useDiaryStore.getState().publishPost('第二条', '开心')
    const posts = useDiaryStore.getState().posts
    expect(posts).toHaveLength(2)
    expect(posts[0].content).toBe('第二条')
    expect(posts[0].mood).toBe('开心')
    expect(posts[1].content).toBe('第一条')
  })

  it('空白内容不入库', () => {
    useDiaryStore.getState().publishPost('   ')
    expect(useDiaryStore.getState().posts).toHaveLength(0)
  })

  it('空 mood 收敛为 undefined（不存空串）', () => {
    useDiaryStore.getState().publishPost('x', '   ')
    expect(useDiaryStore.getState().posts[0].mood).toBeUndefined()
  })

  it('按 id 删除', () => {
    useDiaryStore.getState().publishPost('a')
    useDiaryStore.getState().publishPost('b')
    const id = useDiaryStore.getState().posts[0].id // "b"
    useDiaryStore.getState().deletePost(id)
    const posts = useDiaryStore.getState().posts
    expect(posts).toHaveLength(1)
    expect(posts[0].content).toBe('a')
  })
})

describe('日期裁剪（recordPlayEnd 触发 prune）', () => {
  beforeEach(reset)

  it('超出 90 天保留上限时裁剪最旧日期键', () => {
    const store = useDiaryStore.getState()
    // 造 92 个不同日期的记录（降序日期键，最早 90 个应被裁）
    const base = new Date(2026, 11, 1)
    const records = useDiaryStore.getState().dailyRecords
    for (let i = 0; i < 92; i++) {
      const d = new Date(base)
      d.setDate(base.getDate() + i)
      const key = todayKey(d)
      records[key] = { date: key, playCount: 1, totalListenSeconds: 0, songs: [], lastPlayedAt: 0 }
    }
    useDiaryStore.setState({ dailyRecords: { ...records } })
    // 触发一次 recordPlayEnd 以运行 pruneDailyRecords（今日键已含在 92 个内，不新增）
    store.recordPlayEnd(ref('s1'), 0)
    const remaining = Object.keys(useDiaryStore.getState().dailyRecords)
    // 92 个日期键 > 保留上限 90，裁剪后恰好剩 90 个（保留最近 90 天）
    expect(remaining.length).toBe(90)
  })
})
