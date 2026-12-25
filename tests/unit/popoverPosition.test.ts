/**
 * popoverPosition - 锚定浮层视口定位单测
 */
import { describe, it, expect } from 'vitest'
import { computeAnchoredPosition } from '@/utils/popoverPosition'

const VIEWPORT = { width: 1000, height: 700 }

describe('computeAnchoredPosition 水平定位', () => {
  it('默认右对齐锚点右边缘', () => {
    const pos = computeAnchoredPosition(
      { left: 800, right: 880, top: 100, bottom: 130 },
      { width: 190, height: 300 },
      VIEWPORT,
    )
    expect(pos.left).toBe(690)
  })

  it('靠左时夹紧到 8px 留白', () => {
    const pos = computeAnchoredPosition(
      { left: 10, right: 60, top: 100, bottom: 130 },
      { width: 190, height: 100 },
      VIEWPORT,
    )
    expect(pos.left).toBe(8)
  })

  it('靠右越界时夹紧到视口右边缘内侧', () => {
    const pos = computeAnchoredPosition(
      { left: 950, right: 1000, top: 100, bottom: 130 },
      { width: 190, height: 100 },
      VIEWPORT,
    )
    expect(pos.left).toBe(1000 - 190 - 8)
  })
})

describe('computeAnchoredPosition 垂直定位', () => {
  it('下方空间充足时向下展开', () => {
    const pos = computeAnchoredPosition(
      { left: 500, right: 560, top: 100, bottom: 130 },
      { width: 190, height: 200 },
      VIEWPORT,
    )
    expect(pos.placement).toBe('bottom')
    expect(pos.top).toBe(136)
  })

  it('下方空间不足且上方更宽裕时向上翻折', () => {
    const pos = computeAnchoredPosition(
      { left: 500, right: 560, top: 600, bottom: 630 },
      { width: 190, height: 300 },
      VIEWPORT,
    )
    expect(pos.placement).toBe('top')
    expect(pos.top).toBe(600 - 6 - 300)
  })

  it('上下空间都不足时保持下方并夹紧视口（不出现越界）', () => {
    const pos = computeAnchoredPosition(
      { left: 500, right: 560, top: 300, bottom: 330 },
      { width: 190, height: 660 },
      VIEWPORT,
    )
    expect(pos.placement).toBe('bottom')
    expect(pos.top).toBeGreaterThanOrEqual(8)
    expect(pos.top + 660).toBeLessThanOrEqual(700)
  })
})
