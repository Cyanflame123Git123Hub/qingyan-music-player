/**
 * DataBackup 纯逻辑单元测试
 *
 * shouldRunAutoBackup 是导出的纯判定函数（无 IO / 无副作用），直接断言：
 * - 开关关闭 → 永不备份
 * - 从未备份（lastMtime=0）→ 需要备份
 * - 在间隔内 → 不备份
 * - 超过间隔 / 恰到期 → 备份
 */

import { describe, it, expect } from 'vitest'
import { shouldRunAutoBackup } from '@/services/DataBackup'

const DAY = 86_400_000

describe('shouldRunAutoBackup', () => {
  it('关闭时无论间隔都不备份', () => {
    expect(shouldRunAutoBackup(false, 1, 0)).toBe(false)
    expect(shouldRunAutoBackup(false, 1, Date.now() - 365 * DAY)).toBe(false)
  })

  it('从未备份（lastMtime=0）且开启 → 需要备份', () => {
    expect(shouldRunAutoBackup(true, 7, 0)).toBe(true)
  })

  it('在间隔内（最近刚备份）→ 不备份', () => {
    expect(shouldRunAutoBackup(true, 7, Date.now() - DAY)).toBe(false)
  })

  it('超过间隔 → 需要备份', () => {
    expect(shouldRunAutoBackup(true, 7, Date.now() - 8 * DAY)).toBe(true)
  })

  it('恰好到期（lastMtime = now - interval）→ 需要备份', () => {
    const now = Date.now()
    expect(shouldRunAutoBackup(true, 7, now - 7 * DAY)).toBe(true)
  })

  it('间隔非法（0 / 负数 / NaN）时按最小 1 天兜底，不抛错', () => {
    expect(shouldRunAutoBackup(true, 0, 0)).toBe(true)
    expect(shouldRunAutoBackup(true, -3, Date.now() - 100 * DAY)).toBe(true)
    expect(shouldRunAutoBackup(true, NaN, Date.now() - 100 * DAY)).toBe(true)
  })
})
