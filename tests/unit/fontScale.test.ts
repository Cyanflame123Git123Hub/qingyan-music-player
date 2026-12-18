/**
 * fontScale 单元测试：字号常量、范围钳位、缩放系数换算
 */

import { describe, expect, it } from 'vitest'
import {
  FONT_BASE, FONT_MIN, FONT_MAX, FONT_STEP, clampFontSize, fontScaleOf,
} from '@/theme/fontScale'

describe('fontScale 常量', () => {
  it('基准/范围/步长符合设计口径', () => {
    expect(FONT_BASE).toBe(13)
    expect(FONT_MIN).toBe(10)
    expect(FONT_MAX).toBe(20)
    expect(FONT_STEP).toBe(2)
  })
})

describe('clampFontSize - 范围钳位', () => {
  it('区间内原样返回', () => {
    expect(clampFontSize(13)).toBe(13)
    expect(clampFontSize(10)).toBe(10)
    expect(clampFontSize(20)).toBe(20)
  })

  it('越界收敛到边界', () => {
    expect(clampFontSize(5)).toBe(10)
    expect(clampFontSize(99)).toBe(20)
  })

  it('小数四舍五入取整', () => {
    expect(clampFontSize(14.6)).toBe(15)
    expect(clampFontSize(13.4)).toBe(13)
  })

  it('非法输入回落基准 13', () => {
    expect(clampFontSize(undefined)).toBe(13)
    expect(clampFontSize('18')).toBe(13)
    expect(clampFontSize(NaN)).toBe(13)
  })
})

describe('fontScaleOf - 缩放系数', () => {
  it('基准字号 → 1', () => {
    expect(fontScaleOf(13)).toBe('1.0000')
  })

  it('最大字号 → 边界系数', () => {
    expect(fontScaleOf(20)).toBe((20 / 13).toFixed(4))
  })

  it('越界输入先钳位再换算', () => {
    expect(fontScaleOf(26)).toBe((20 / 13).toFixed(4))
    expect(fontScaleOf(0)).toBe((10 / 13).toFixed(4))
  })
})
