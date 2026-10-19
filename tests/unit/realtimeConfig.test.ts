/**
 * 主进程实时采集参数：默认值 / 信任边界夹紧 / 采集预算
 */

import { describe, it, expect, beforeEach } from 'vitest'
import {
  DEFAULT_REALTIME_CONFIG,
  getRealtimeConfig,
  resetRealtimeConfig,
  setRealtimeConfig,
} from '@main/realtime-config'

describe('主进程 realtime-config', () => {
  beforeEach(() => {
    resetRealtimeConfig()
  })

  it('默认采集预算 ≤90ms（为 IPC / 渲染预留 10ms）', () => {
    expect(
      DEFAULT_REALTIME_CONFIG.debounceMs + DEFAULT_REALTIME_CONFIG.stabilityThresholdMs,
    ).toBeLessThanOrEqual(90)
    expect(getRealtimeConfig()).toEqual(DEFAULT_REALTIME_CONFIG)
  })

  it('渲染侧传入越界值时主进程再次夹紧', () => {
    const applied = setRealtimeConfig({
      debounceMs: 999,
      stabilityThresholdMs: 999,
      pollIntervalMs: -5,
      maxBatch: 0,
    })
    expect(applied.debounceMs).toBe(80)
    expect(applied.debounceMs + applied.stabilityThresholdMs).toBeLessThanOrEqual(90)
    expect(applied.pollIntervalMs).toBe(10)
    expect(applied.maxBatch).toBe(1)
  })

  it('非法载荷不改动既有配置（回落 current）', () => {
    setRealtimeConfig({ debounceMs: 10, stabilityThresholdMs: 20 })
    const applied = setRealtimeConfig('not-an-object')
    expect(applied.debounceMs).toBe(10)
    expect(applied.stabilityThresholdMs).toBe(20)
  })

  it('getRealtimeConfig 返回副本，外部修改不污染内部状态', () => {
    const config = getRealtimeConfig()
    config.debounceMs = 0
    expect(getRealtimeConfig().debounceMs).toBe(DEFAULT_REALTIME_CONFIG.debounceMs)
  })
})
