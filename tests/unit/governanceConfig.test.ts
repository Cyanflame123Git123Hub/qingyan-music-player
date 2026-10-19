/**
 * 数据治理配置：默认值 / 边界归一化 / 合并 / 保留期
 */

import { describe, it, expect } from 'vitest'
import {
  CLEANUP_SLICE_HARD_LIMIT_MS,
  DEFAULT_GOVERNANCE_CONFIG,
  REALTIME_PIPELINE_BUDGET_MS,
  SYNC_HARD_BUDGET_MS,
  cloneDefaultConfig,
  mergeGovernanceConfig,
  normalizeGovernanceConfig,
  retentionCutoff,
} from '@/services/governance/config'

describe('数据治理配置', () => {
  it('默认配置满足硬性指标：同步 100ms、清理切片 50ms', () => {
    expect(DEFAULT_GOVERNANCE_CONFIG.realtime.latencyBudgetMs).toBe(SYNC_HARD_BUDGET_MS)
    expect(DEFAULT_GOVERNANCE_CONFIG.performance.taskBudgetMs).toBe(CLEANUP_SLICE_HARD_LIMIT_MS)
    expect(
      DEFAULT_GOVERNANCE_CONFIG.realtime.debounceMs +
        DEFAULT_GOVERNANCE_CONFIG.realtime.stabilityThresholdMs,
    ).toBeLessThanOrEqual(REALTIME_PIPELINE_BUDGET_MS)
  })

  it('cloneDefaultConfig 返回深拷贝，修改不影响默认值', () => {
    const clone = cloneDefaultConfig()
    clone.realtime.debounceMs = 0
    clone.rules.missing_file.enabled = false
    expect(DEFAULT_GOVERNANCE_CONFIG.realtime.debounceMs).toBe(40)
    expect(DEFAULT_GOVERNANCE_CONFIG.rules.missing_file.enabled).toBe(true)
  })

  it('实时参数越界被夹紧，且 stability + debounce 不超过采集预算', () => {
    const config = normalizeGovernanceConfig({
      realtime: {
        debounceMs: 500,
        stabilityThresholdMs: 500,
        pollIntervalMs: 1,
        maxBatch: 999999,
        latencyBudgetMs: 5000,
      },
      performance: { taskBudgetMs: 9999, chunkSize: 0 },
      schedule: { intervalMs: 1 },
      retention: { playbackStatsDays: 0, auditLogMaxEntries: 99999 },
    })
    expect(config.realtime.debounceMs).toBe(80)
    expect(
      config.realtime.debounceMs + config.realtime.stabilityThresholdMs,
    ).toBeLessThanOrEqual(REALTIME_PIPELINE_BUDGET_MS)
    expect(config.realtime.pollIntervalMs).toBe(10)
    expect(config.realtime.maxBatch).toBe(2000)
    expect(config.realtime.latencyBudgetMs).toBe(SYNC_HARD_BUDGET_MS)
    expect(config.performance.taskBudgetMs).toBe(CLEANUP_SLICE_HARD_LIMIT_MS)
    expect(config.performance.chunkSize).toBe(1)
    expect(config.schedule.intervalMs).toBe(60_000)
    expect(config.retention.playbackStatsDays).toBe(1)
    expect(config.retention.auditLogMaxEntries).toBe(2000)
  })

  it('缺失字段回落默认值，未知字段丢弃，规则按已知键补齐', () => {
    const config = normalizeGovernanceConfig({
      realtime: { debounceMs: 10 },
      rules: { missing_file: { enabled: false }, unknown_rule: { enabled: true } },
      bogus: 123,
    })
    expect(config.realtime.debounceMs).toBe(10)
    expect(config.realtime.stabilityThresholdMs).toBe(40)
    expect(config.rules.missing_file.enabled).toBe(false)
    expect(config.rules.duplicate_song.enabled).toBe(true)
    expect(Object.keys(config.rules)).toHaveLength(7)
    expect((config as unknown as Record<string, unknown>).bogus).toBeUndefined()
  })

  it('mergeGovernanceConfig 支持嵌套局部更新，并经归一化夹紧', () => {
    const base = cloneDefaultConfig()
    const merged = mergeGovernanceConfig(base, {
      realtime: { debounceMs: 70, stabilityThresholdMs: 70 },
      retention: { auditLogDays: 7 },
    })
    expect(merged.retention.auditLogDays).toBe(7)
    expect(merged.realtime.debounceMs).toBe(70)
    // 70 + 70 超过 90，stability 被压到 20
    expect(merged.realtime.debounceMs + merged.realtime.stabilityThresholdMs).toBeLessThanOrEqual(90)
    // 未涉及的字段保持不变
    expect(merged.schedule.intervalMs).toBe(base.schedule.intervalMs)
  })

  it('retentionCutoff 按天数换算并允许注入当前时间', () => {
    const now = 10 * 24 * 60 * 60 * 1000
    expect(retentionCutoff(now, 3)).toBe(7 * 24 * 60 * 60 * 1000)
  })
})
