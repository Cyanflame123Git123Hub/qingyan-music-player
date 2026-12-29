/**
 * 听歌日记「记录—回顾」闭环单元测试
 *
 * 覆盖：
 * - 心情分布聚合与排序（预设优先、自定义靠后）
 * - 曲目回看统计（日记嵌入 + 每日听歌记录合并、去重、排序）
 * - 按心情 / 曲目筛选手动日记与每日听歌记录
 * - 当日日记筛选、当日歌曲排序
 * - 收听热力等级阈值（15 / 45 / 90 分钟四档）
 * - 日记页与音乐日历的接线守护（防止 UI 入口回退）
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import {
  ALL_REVIEW_FILTER,
  LISTEN_HEAT_BG,
  collectMoodStats,
  collectTrackStats,
  filterDailyEntries,
  filterDiaryPosts,
  getListenHeatLevel,
  isReviewFilterActive,
  selectPostsByDate,
  sortDiarySongs,
} from '@/utils/diaryReview'
import type { DailyDiaryEntry, DiaryPost, DiarySongRef } from '@/types'

function song(path: string, title: string, patch: Partial<DiarySongRef> = {}): DiarySongRef {
  return { path, title, artist: '歌手', album: '专辑', duration: 200, ...patch }
}

function post(patch: Partial<DiaryPost> = {}): DiaryPost {
  return {
    id: `p-${Math.random().toString(36).slice(2, 8)}`,
    date: '2026-12-20',
    title: '日记',
    content: '内容',
    createdAt: 1000,
    ...patch,
  }
}

function day(date: string, songs: DiarySongRef[], patch: Partial<DailyDiaryEntry> = {}): DailyDiaryEntry {
  return {
    date,
    playCount: songs.reduce((sum, s) => sum + (s.playCount ?? 1), 0),
    totalListenSeconds: 600,
    songs,
    lastPlayedAt: 1000,
    ...patch,
  }
}

describe('collectMoodStats 心情分布', () => {
  it('忽略空心情，按预设顺序排列，自定义心情排在后面', () => {
    const posts = [
      post({ mood: '疲惫' }),
      post({ mood: '自定义B' }),
      post({ mood: '开心' }),
      post({ mood: '开心' }),
      post({ mood: '自定义A' }),
      post({}),
      post({ mood: '   ' }),
      post({ mood: '怀旧' }),
    ]
    const stats = collectMoodStats(posts)
    expect(stats.map((s) => s.mood)).toEqual(['开心', '怀旧', '疲惫', '自定义A', '自定义B'])
    expect(stats[0].count).toBe(2)
    expect(stats.find((s) => s.mood === '自定义A')?.count).toBe(1)
  })

  it('没有心情时返回空数组', () => {
    expect(collectMoodStats([post(), post({ mood: '  ' })])).toEqual([])
  })
})

describe('collectTrackStats 曲目回看统计', () => {
  it('合并日记嵌入与每日听歌记录，统计篇数 / 天数 / 播放次数', () => {
    const posts = [
      post({ songs: [song('/a.mp3', 'A', { playCount: 5 })], createdAt: 5000 }),
      post({ songs: [song('/a.mp3', 'A'), song('/b.mp3', 'B')], createdAt: 4000 }),
      // 同一篇日记重复嵌入只计 1 篇
      post({ songs: [song('/b.mp3', 'B'), song('/b.mp3', 'B')], createdAt: 3000 }),
    ]
    const days: Record<string, DailyDiaryEntry> = {
      '2026-12-18': day('2026-12-18', [song('/a.mp3', 'A', { playCount: 2, lastPlayedAt: 10 })]),
      '2026-12-19': day('2026-12-19', [song('/a.mp3', 'A', { playCount: 3, lastPlayedAt: 20 }), song('/c.mp3', 'C')]),
    }
    const stats = collectTrackStats(posts, days)
    const a = stats.find((t) => t.path === '/a.mp3')!
    expect(a).toMatchObject({ title: 'A', diaryCount: 2, listenDays: 2, playCount: 5 })
    const b = stats.find((t) => t.path === '/b.mp3')!
    expect(b).toMatchObject({ diaryCount: 2, listenDays: 0, playCount: 0 })
    const c = stats.find((t) => t.path === '/c.mp3')!
    expect(c).toMatchObject({ diaryCount: 0, listenDays: 1, playCount: 1 })
    // 关联天数总和：A=4 排第一
    expect(stats[0].path).toBe('/a.mp3')
  })

  it('空歌曲路径被忽略，无数据返回空数组', () => {
    const stats = collectTrackStats(
      [post({ songs: [{ ...song('', ''), path: '', title: '' }] })],
      { '2026-12-20': day('2026-12-20', [{ ...song('/x.mp3', 'X'), path: '' }]) },
    )
    expect(stats).toEqual([])
  })
})

describe('filterDiaryPosts / filterDailyEntries 回顾筛选', () => {
  const posts = [
    post({ id: 'p1', mood: '开心', songs: [song('/a.mp3', 'A')] }),
    post({ id: 'p2', mood: '怀旧', songs: [song('/b.mp3', 'B')] }),
    post({ id: 'p3', mood: '开心' }),
  ]
  const days: Record<string, DailyDiaryEntry> = {
    '2026-12-18': day('2026-12-18', [song('/a.mp3', 'A')]),
    '2026-12-19': day('2026-12-19', [song('/b.mp3', 'B')]),
    '2026-12-20': day('2026-12-20', [song('/a.mp3', 'A'), song('/b.mp3', 'B')]),
  }

  it('全部筛选不修改原数组并保留所有条目', () => {
    expect(isReviewFilterActive(ALL_REVIEW_FILTER)).toBe(false)
    expect(filterDiaryPosts(posts, ALL_REVIEW_FILTER)).toBe(posts)
    expect(filterDailyEntries(days, ALL_REVIEW_FILTER).map((e) => e.date))
      .toEqual(['2026-12-20', '2026-12-19', '2026-12-18'])
  })

  it('按心情只筛选手动日记，每日记录返回空', () => {
    const filter = { kind: 'mood', mood: '开心' } as const
    expect(isReviewFilterActive(filter)).toBe(true)
    expect(filterDiaryPosts(posts, filter).map((p) => p.id)).toEqual(['p1', 'p3'])
    expect(filterDailyEntries(days, filter)).toEqual([])
  })

  it('心情筛选忽略历史数据的首尾空格（与统计口径一致）', () => {
    const legacy = [
      post({ id: 'legacy', mood: ' 开心 ' }),
      post({ id: 'clean', mood: '开心' }),
      post({ id: 'other', mood: '开心果' }),
    ]
    const filter = { kind: 'mood', mood: '开心' } as const
    expect(filterDiaryPosts(legacy, filter).map((p) => p.id)).toEqual(['legacy', 'clean'])
  })

  it('按曲目同时筛选嵌入该曲的日记与听过该曲的日期（日期倒序）', () => {
    const filter = { kind: 'track', path: '/a.mp3', title: 'A', artist: '歌手' } as const
    expect(filterDiaryPosts(posts, filter).map((p) => p.id)).toEqual(['p1'])
    expect(filterDailyEntries(days, filter).map((e) => e.date)).toEqual(['2026-12-20', '2026-12-18'])
  })
})

describe('selectPostsByDate / sortDiarySongs', () => {
  it('按日期取当日日记并按创建时间倒序', () => {
    const posts = [
      post({ id: 'old', date: '2026-12-20', createdAt: 100 }),
      post({ id: 'other', date: '2026-12-19', createdAt: 200 }),
      post({ id: 'new', date: '2026-12-20', createdAt: 300 }),
    ]
    expect(selectPostsByDate(posts, '2026-12-20').map((p) => p.id)).toEqual(['new', 'old'])
    expect(selectPostsByDate(posts, '2026-12-21')).toEqual([])
  })

  it('歌曲按最近播放时间优先、其次播放次数排序，不修改原数组', () => {
    const list = [
      song('/a.mp3', 'A', { lastPlayedAt: 100, playCount: 5 }),
      song('/b.mp3', 'B', { lastPlayedAt: 300, playCount: 1 }),
      song('/c.mp3', 'C', { lastPlayedAt: 100, playCount: 9 }),
    ]
    expect(sortDiarySongs(list).map((s) => s.path)).toEqual(['/b.mp3', '/c.mp3', '/a.mp3'])
    expect(list.map((s) => s.path)).toEqual(['/a.mp3', '/b.mp3', '/c.mp3'])
  })
})

describe('getListenHeatLevel 收听热力等级', () => {
  function entryWithSeconds(seconds: number, playCount = 1): DailyDiaryEntry {
    return day('2026-12-20', [], { totalListenSeconds: seconds, playCount })
  }

  it('无记录 / 全零记录为 0 级', () => {
    expect(getListenHeatLevel(undefined)).toBe(0)
    expect(getListenHeatLevel(null)).toBe(0)
    expect(getListenHeatLevel(entryWithSeconds(0, 0))).toBe(0)
  })

  it('按时长阈值分为 1–4 级，边界值归入更高一档', () => {
    expect(getListenHeatLevel(entryWithSeconds(1))).toBe(1)
    expect(getListenHeatLevel(entryWithSeconds(15 * 60 - 1))).toBe(1)
    expect(getListenHeatLevel(entryWithSeconds(15 * 60))).toBe(2)
    expect(getListenHeatLevel(entryWithSeconds(45 * 60 - 1))).toBe(2)
    expect(getListenHeatLevel(entryWithSeconds(45 * 60))).toBe(3)
    expect(getListenHeatLevel(entryWithSeconds(90 * 60 - 1))).toBe(3)
    expect(getListenHeatLevel(entryWithSeconds(90 * 60))).toBe(4)
  })

  it('仅切歌登记（有时长 0、播放次数 > 0）记为 1 级', () => {
    expect(getListenHeatLevel(entryWithSeconds(0, 1))).toBe(1)
  })

  it('四级热力底色均有定义', () => {
    expect(LISTEN_HEAT_BG[0]).toBe('transparent')
    for (const level of [1, 2, 3, 4] as const) {
      expect(LISTEN_HEAT_BG[level]).toContain('color-mix')
    }
  })
})

describe('日记页 / 音乐日历回顾入口接线守护', () => {
  const diarySrc = readFileSync(resolve(process.cwd(), 'src/renderer/components/views/DiaryView.tsx'), 'utf-8')
  const calendarSrc = readFileSync(resolve(process.cwd(), 'src/renderer/components/views/MusicCalendar.tsx'), 'utf-8')
  const statsSrc = readFileSync(resolve(process.cwd(), 'src/renderer/components/views/DiaryStatsPanel.tsx'), 'utf-8')

  it('日记页提供心情标签、曲目下拉、结果摘要与清除筛选', () => {
    for (const token of [
      'collectMoodStats', 'collectTrackStats', 'filterDiaryPosts', 'filterDailyEntries',
      '按心情回看', '按曲目回看日记', '正在回顾心情', '正在回顾曲目', '清除筛选', '没有符合条件的日记',
    ]) {
      expect(diarySrc).toContain(token)
    }
  })

  it('音乐日历按收听时长渲染热力并支持当日回顾联动日记详情', () => {
    for (const token of [
      'getListenHeatLevel', 'LISTEN_HEAT_BG', 'data-heat', '收听热力',
      '当日收听', '当日日记', '当日动态', 'onOpenPost', 'selectPostsByDate',
    ]) {
      expect(calendarSrc).toContain(token)
    }
    expect(statsSrc).toContain('onOpenPost')
  })

  it('热力格文字用自适应前景色，悬停靠外描边而非覆盖热力底色', () => {
    // 白字压在半透明强调色上在浅色主题对比不足，故不再使用 --text-on-accent
    expect(calendarSrc).not.toContain('--text-on-accent')
    const cssSrc = readFileSync(resolve(process.cwd(), 'src/renderer/index.css'), 'utf-8')
    // .mc-day 必须有真实规则（含悬停与键盘焦点），避免类名落空
    expect(cssSrc).toContain('.mc-day:hover')
    expect(cssSrc).toContain('.mc-day:focus-visible')
  })

  it('当日回顾弹窗清理关闭动画定时器，图例与实际热力 / 事件标记一致', () => {
    // 卸载时清理 setTimeout，避免晚到回调操作已卸载组件
    expect(calendarSrc).toContain('closeTimerRef')
    expect(calendarSrc).toContain('clearTimeout')
    // 图例只展示 1–4 级热力，不再出现与格子透明底色不一致的 0 级灰色块
    expect(calendarSrc).not.toContain("level === 0 ? 'var(--glass-subtle)'")
    // 听歌由热力底色表达，图例不含热力格不会绘制的 song_play，并补齐 other
    expect(calendarSrc).toContain("kind !== 'song_play'")
  })
})
