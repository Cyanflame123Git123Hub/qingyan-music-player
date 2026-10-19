/**
 * 实时同步遥测：100ms 预算、P95、违规计数、后台 enrich 豁免
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { RealtimeSyncMonitor } from '@/services/governance/realtime'

describe('RealtimeSyncMonitor（100ms SLA）', () => {
  let clock = 1000
  const now = () => clock
  let monitor: RealtimeSyncMonitor

  beforeEach(() => {
    clock = 1000
    monitor = new RealtimeSyncMonitor(100, now)
  })

  it('在预算内完成采样标记 withinBudget', () => {
    const tx = monitor.begin('playlist', 'add', 'user', clock)
    clock += 8
    const sample = tx.commit(3)
    expect(sample.latencyMs).toBe(8)
    expect(sample.withinBudget).toBe(true)
    expect(sample.affected).toBe(3)
    const metrics = monitor.getMetrics()
    expect(metrics.total).toBe(1)
    expect(metrics.violations).toBe(0)
    expect(metrics.lastLatencyMs).toBe(8)
  })

  it('超过 100ms 记为违规并计入 max', () => {
    const tx = monitor.begin('library', 'remove', 'fs', clock)
    clock += 130
    const sample = tx.commit(1)
    expect(sample.withinBudget).toBe(false)
    const metrics = monitor.getMetrics()
    expect(metrics.violations).toBe(1)
    expect(metrics.maxLatencyMs).toBe(130)
  })

  it('同一事务重复 commit 只采样一次', () => {
    const tx = monitor.begin('library', 'update', 'user', clock)
    clock += 5
    tx.commit(1)
    clock += 5
    tx.commit(1)
    expect(monitor.getMetrics().total).toBe(1)
  })

  it('后台元数据补全（enrich）不计入 SLA', () => {
    const tx = monitor.begin('library', 'enrich', 'fs', clock)
    clock += 900
    tx.commit(2)
    const metrics = monitor.getMetrics()
    expect(metrics.total).toBe(0)
    expect(metrics.recent[0].latencyMs).toBe(900)
    expect(metrics.recent[0].countsTowardBudget).toBe(false)
  })

  it('P95 按已排序样本计算', () => {
    for (let i = 1; i <= 20; i++) {
      const tx = monitor.begin('playlist', 'update', 'user', clock)
      clock += i
      tx.commit(1)
    }
    const metrics = monitor.getMetrics()
    expect(metrics.total).toBe(20)
    // 延迟 1..20，P95 取第 19 个（升序）
    expect(metrics.p95LatencyMs).toBe(19)
    expect(metrics.maxLatencyMs).toBe(20)
    expect(metrics.recent).toHaveLength(20)
  })

  it('record 可直接记录已经完成的耗时', () => {
    const sample = monitor.record({
      domain: 'library',
      kind: 'replace',
      source: 'startup',
      occurredAt: 1000,
      committedAt: 1075,
      affected: 2,
      countsTowardBudget: true,
    })
    expect(sample.latencyMs).toBe(75)
    expect(sample.withinBudget).toBe(true)
  })

  it('setBudget 影响后续采样判定', () => {
    monitor.setBudget(50)
    const tx = monitor.begin('playlist', 'reorder', 'user', clock)
    clock += 60
    expect(tx.commit(1).withinBudget).toBe(false)
  })
})
