/**
 * 迷你播放器进度外插 —— 单元测试
 *
 * 覆盖的缺陷：旧实现按「每次 tick 固定 +0.25s」推进进度。窗口转入后台被节流时
 * 定时器实际触发次数骤减，推进量与实际经过时间脱钩，进度稳定落后于真实播放位置。
 * 现改为「锚点 + 墙钟经过时间」推算，本测试锁定该性质，防止回退。
 */

import { describe, it, expect } from 'vitest'
import { projectProgress, STALE_AFTER_MS } from '@/hooks/useMiniAudioSync'

describe('projectProgress', () => {
  it('推进量由墙钟经过时间决定，与定时器触发次数解耦', () => {
    // 锚点在 30s，墙钟已过去 1.2s：应推进 1.2s
    // （旧实现即便只触发 1 次 tick 也只会推进 0.25s，正是漂移根源）
    expect(projectProgress({ time: 30, at: 1000 }, 2200, 180)).toBeCloseTo(31.2, 3)
  })

  it('同一锚点下多次推算线性且不累积误差', () => {
    const anchor = { time: 0, at: 0 }
    expect(projectProgress(anchor, 500, 180)).toBeCloseTo(0.5, 3)
    expect(projectProgress(anchor, 1000, 180)).toBeCloseTo(1, 3)
    expect(projectProgress(anchor, 1500, 180)).toBeCloseTo(1.5, 3)
  })

  it('外插结果被钳制在歌曲时长以内', () => {
    expect(projectProgress({ time: 179, at: 0 }, 5000, 180)).toBe(180)
  })

  it('时长未知（0）时不裁剪上限，交由调用方决定展示', () => {
    expect(projectProgress({ time: 5, at: 0 }, 1000, 0)).toBeCloseTo(6, 3)
  })

  it('锚点即当前时刻时不推进', () => {
    expect(projectProgress({ time: 12.5, at: 9999 }, 9999, 180)).toBe(12.5)
  })

  it('停摆阈值保持收紧，防止回落为过宽阈值造成可见同步滞后', () => {
    expect(STALE_AFTER_MS).toBeLessThanOrEqual(1500)
  })
})
