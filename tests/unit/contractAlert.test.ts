/**
 * contractAlert.scanContractAlerts 单测
 *
 * 覆盖：临期 / 过期 / 长期有效 / 生效中 四态派生 + 多合同命中去重 + 无合同歌曲跳过。
 */
import { describe, it, expect } from 'vitest'
import { scanContractAlerts } from '@/utils/contractAlert'
import type { Song, LicensingContract } from '@/types'

const NOW = 1_700_000_000_000
const DAY = 86_400_000

function song(id: string, contracts?: Array<Partial<LicensingContract>>): Song {
  const s = {
    id,
    path: `/music/${id}.mp3`,
    title: `T${id}`,
    artist: 'A',
    album: '',
    duration: 100,
    addedAt: NOW,
    updatedAt: NOW,
  } as Song
  if (contracts) {
    s.licensingContracts = contracts.map((c, i) => ({
      id: `${id}-c${i}`,
      platform: c.platform ?? '平台',
      startDate: c.startDate ?? NOW - 10 * DAY,
      autoRenew: c.autoRenew ?? false,
      createdAt: NOW,
      endDate: c.endDate,
    }))
  }
  return s
}

describe('scanContractAlerts', () => {
  it('临期（到期前 ≤N 天）命中', () => {
    const s = song('s1', [{ endDate: NOW + 3 * DAY, platform: '网易云' }])
    const r = scanContractAlerts([s], 7, NOW)
    expect(r.expiringCount).toBe(1)
    expect(r.expiredCount).toBe(0)
    expect(r.songs.map((x) => x.id)).toEqual(['s1'])
  })

  it('已过期命中', () => {
    const s = song('s1', [{ endDate: NOW - 1 * DAY, platform: 'QQ' }])
    const r = scanContractAlerts([s], 7, NOW)
    expect(r.expiredCount).toBe(1)
    expect(r.expiringCount).toBe(0)
    expect(r.songs.map((x) => x.id)).toEqual(['s1'])
  })

  it('长期有效（endDate 为空）不提醒', () => {
    const s = song('s1', [{ endDate: undefined, platform: 'Spotify' }])
    const r = scanContractAlerts([s], 7, NOW)
    expect(r.expiringCount).toBe(0)
    expect(r.expiredCount).toBe(0)
    expect(r.songs).toHaveLength(0)
  })

  it('生效中（到期日远大于 N 天）不提醒', () => {
    const s = song('s1', [{ endDate: NOW + 100 * DAY, platform: '网易云' }])
    const r = scanContractAlerts([s], 7, NOW)
    expect(r.expiringCount).toBe(0)
    expect(r.expiredCount).toBe(0)
    expect(r.songs).toHaveLength(0)
  })

  it('同一首歌多个合同命中只计一次歌、条目数累加', () => {
    const s = song('s1', [
      { endDate: NOW + 2 * DAY, platform: 'A' },
      { endDate: NOW + 3 * DAY, platform: 'B' },
      { endDate: NOW + 50 * DAY, platform: 'C' }, // active 不算
    ])
    const r = scanContractAlerts([s], 7, NOW)
    expect(r.expiringCount).toBe(2)
    expect(r.songs).toHaveLength(1)
    expect(r.songs[0].id).toBe('s1')
  })

  it('无签约合同的歌曲被跳过', () => {
    const s = song('s1')
    const r = scanContractAlerts([s], 7, NOW)
    expect(r.songs).toHaveLength(0)
  })

  it('到期日当天不算过期（按本地自然日结束时刻判定）', () => {
    // 日期选择器存入的是本地当日零点；当天 10:00 应仍为临期而非已过期
    const endMidnight = new Date(2026, 11, 28, 0, 0, 0, 0).getTime()
    const sameDayMorning = new Date(2026, 11, 28, 10, 0, 0, 0).getTime()
    const sameDayLastMs = new Date(2026, 11, 28, 23, 59, 59, 999).getTime()
    const nextDay = new Date(2026, 11, 29, 0, 0, 0, 1).getTime()
    const s = song('s1', [{ endDate: endMidnight }])

    const morning = scanContractAlerts([s], 7, sameDayMorning)
    expect(morning.expiredCount).toBe(0)
    expect(morning.expiringCount).toBe(1)

    expect(scanContractAlerts([s], 7, sameDayLastMs).expiredCount).toBe(0)
    const after = scanContractAlerts([s], 7, nextDay)
    expect(after.expiredCount).toBe(1)
    expect(after.expiringCount).toBe(0)
  })

  it('remindDays 影响临期判定边界', () => {
    const s = song('s1', [{ endDate: NOW + 10 * DAY }])
    // 提前 7 天不提醒（10 > 7）；提前 14 天提醒（10 ≤ 14）
    expect(scanContractAlerts([s], 7, NOW).expiringCount).toBe(0)
    expect(scanContractAlerts([s], 14, NOW).expiringCount).toBe(1)
  })
})
