/**
 * window-geometry - 主窗口几何夹紧单测（R3 空 workArea 保护）
 */
import { describe, it, expect } from 'vitest'
import {
  clampToBounds,
  clampMiniPosition,
  MAIN_WINDOW_MIN_WIDTH,
  MAIN_WINDOW_MIN_HEIGHT,
  type MainWindowGeometry,
} from '../../src/shared/window-geometry'

const geom = (extra: Partial<MainWindowGeometry> = {}): MainWindowGeometry => ({
  x: 100,
  y: 100,
  width: 1200,
  height: 800,
  maximized: false,
  ...extra,
})

describe('clampToBounds', () => {
  it('无可用显示器 workArea 时回落到原点而非崩溃', () => {
    const out = clampToBounds(geom({ x: 320, y: 240 }), [])
    expect(out).toEqual({ x: 0, y: 0, width: 1200, height: 800, maximized: false })
  })

  it('尺寸夹紧到最小宽高后空 workArea 仍以夹紧尺寸为虚拟区', () => {
    const out = clampToBounds(geom({ width: 100, height: 50 }), [])
    expect(out.width).toBe(MAIN_WINDOW_MIN_WIDTH)
    expect(out.height).toBe(MAIN_WINDOW_MIN_HEIGHT)
    expect(out.x).toBe(0)
    expect(out.y).toBe(0)
  })

  it('落在主显示器内时保持原坐标', () => {
    const wa = [{ x: 0, y: 0, width: 1920, height: 1080 }]
    expect(clampToBounds(geom({ x: 100, y: 100 }), wa)).toEqual(geom({ x: 100, y: 100 }))
  })

  it('越界坐标夹紧到 workArea 可见区', () => {
    const wa = [{ x: 0, y: 0, width: 1920, height: 1080 }]
    const out = clampToBounds(geom({ x: 1800, y: 900 }), wa)
    expect(out.x).toBe(1920 - 1200)
    expect(out.y).toBe(1080 - 800)
  })

  it('命中副屏 workArea 时按该屏夹紧', () => {
    const areas = [
      { x: 0, y: 0, width: 1920, height: 1080 },
      { x: 1920, y: 0, width: 1280, height: 800 },
    ]
    const out = clampToBounds(geom({ x: 2400, y: 100, width: 1000, height: 600 }), areas)
    // 副屏右缘 3200，宽 1000 → 最大左上角 2200，2400 被夹回
    expect(out.x).toBe(2200)
    expect(out.y).toBe(100)
  })
})

describe('clampMiniPosition', () => {
  it('无 workArea 返回 null', () => {
    expect(clampMiniPosition({ x: 10, y: 10 }, [])).toBeNull()
  })

  it('位于任一 workArea 内保留取整坐标', () => {
    expect(clampMiniPosition({ x: 10.6, y: 20.4 }, [{ x: 0, y: 0, width: 1920, height: 1080 }]))
      .toEqual({ x: 11, y: 20 })
  })

  it('非有限数返回 null', () => {
    expect(clampMiniPosition({ x: Number.NaN, y: 10 }, [{ x: 0, y: 0, width: 1920, height: 1080 }])).toBeNull()
  })
})
