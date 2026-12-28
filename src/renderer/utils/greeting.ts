/**
 * greeting.ts - 动态问候语生成（纯函数，可单测）
 *
 * 优先级（取第一条命中）：
 * 1. 自定义欢迎语（customGreeting 非空时直接返回）
 * 2. 生日（今天 = 用户生日）
 * 3. 节日（公历固定节日）
 * 4. 节气（24 节气）
 * 5. 听歌记忆（曲库非空 + 上次播放）
 * 6. 日夜问候（按时间段）
 * 7. 兜底（按日期哈希轮播）
 */

import { getSolarTerm, getFestival } from './lunar'

export interface GreetingInput {
  /** 当前时间（测试可注入） */
  now: Date
  /** 用户昵称（可空） */
  nickname?: string
  /** 用户生日 ISO "YYYY-MM-DD"（可空） */
  birthday?: string
  /** 自定义欢迎语（非空时直接返回） */
  customGreeting?: string
  /** 曲库歌曲数（听歌记忆维度） */
  songCount?: number
  /** 上次播放歌曲名（可空） */
  lastSongTitle?: string
}

/** 兜底问候语池（按日期哈希轮播，避免每天同一句） */
const FALLBACK_GREETINGS: readonly string[] = [
  '今天也要好心情',
  '音乐陪伴每一天',
  '愿你被世界温柔以待',
  '愿旋律治愈你的疲惫',
  '今天也是值得听歌的日子',
]

/** 日夜问候语池 */
const DAY_GREETINGS: readonly { start: number; end: number; text: string }[] = [
  { start: 5, end: 9, text: '早上好' },
  { start: 9, end: 12, text: '上午好' },
  { start: 12, end: 14, text: '中午好' },
  { start: 14, end: 18, text: '下午好' },
  { start: 18, end: 22, text: '晚上好' },
  { start: 22, end: 24, text: '夜深了' },
  { start: 0, end: 5, text: '夜深了' },
]

/**
 * 生成问候语（单行，≤30 字）
 */
export function generateGreeting(input: GreetingInput): string {
  const { now, nickname, birthday, customGreeting, songCount, lastSongTitle } = input

  // 1. 自定义欢迎语（最高优先级）
  if (customGreeting && customGreeting.trim()) {
    return customGreeting.trim()
  }

  const hour = now.getHours()
  const month = now.getMonth() + 1
  const day = now.getDate()

  // 2. 生日
  if (birthday) {
    const [bMonth, bDay] = birthday.split('-').slice(1).map(Number)
    if (bMonth === month && bDay === day) {
      return nickname ? `生日快乐，${nickname}！` : '生日快乐！'
    }
  }

  // 3. 节日
  const festival = getFestival(month, day)
  if (festival) {
    return nickname ? `${festival}，${nickname}` : festival
  }

  // 4. 节气
  const solarTerm = getSolarTerm(now)
  if (solarTerm) {
    return nickname ? `${solarTerm}，${nickname}` : solarTerm
  }

  // 5. 听歌记忆
  if (songCount && songCount > 0 && lastSongTitle) {
    return nickname
      ? `${nickname}，上次听的《${lastSongTitle}》`
      : `上次听的《${lastSongTitle}》`
  }
  if (songCount && songCount > 0) {
    return nickname
      ? `${nickname}，你的曲库有 ${songCount} 首歌`
      : `你的曲库有 ${songCount} 首歌`
  }

  // 6. 日夜问候
  const dayGreeting = DAY_GREETINGS.find((g) => hour >= g.start && hour < g.end)
  if (dayGreeting) {
    return nickname ? `${dayGreeting.text}，${nickname}` : dayGreeting.text
  }

  // 7. 兜底（按日期哈希轮播）
  const dateKey = now.getFullYear() * 10000 + month * 100 + day
  const fallback = FALLBACK_GREETINGS[dateKey % FALLBACK_GREETINGS.length]
  return nickname ? `${fallback}，${nickname}` : fallback
}
