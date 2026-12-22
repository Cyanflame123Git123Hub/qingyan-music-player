/**
 * governanceCore 合并单测（由 3 个同域测试文件机械合并，用例与断言保持不变）
 * 来源：governanceConfig, governanceVersioning, governanceAuditLog
 */
import { describe, it, expect, beforeEach } from 'vitest'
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
import { KeyedMutex, VersionConflictError, assertEntityVersion, entityVersion } from '@/services/governance/versioning'
import type { CleanupLogEntry } from '@/types/governance'
import {
  AuditLogService,
  MemoryAuditLogTable,
  buildCleanupLog,
  createCleanupLogId,
  createEmptySnapshot,
} from '@/services/governance/auditLog'

describe('governanceConfig.test.ts', () => {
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
})

describe('governanceVersioning.test.ts', () => {
  describe('versioning', () => {
    it('entityVersion：缺失 / 非法值按 v1 处理', () => {
      expect(entityVersion({ version: 3 })).toBe(3)
      expect(entityVersion({ version: 3.9 })).toBe(3)
      expect(entityVersion({})).toBe(1)
      expect(entityVersion({ version: 0 })).toBe(1)
      expect(entityVersion({ version: -2 })).toBe(1)
      expect(entityVersion({ version: Number.NaN })).toBe(1)
      expect(entityVersion(null)).toBe(1)
    })

    it('expected 为 undefined 时兼容旧调用，不做校验', () => {
      expect(() => assertEntityVersion('song', 's1', undefined, 7)).not.toThrow()
    })

    it('版本一致时通过，不一致抛 VersionConflictError（含期望/实际）', () => {
      expect(() => assertEntityVersion('playlist', 'p1', 3, 3)).not.toThrow()
      try {
        assertEntityVersion('playlist', 'p1', 3, 4)
        throw new Error('应当抛出版本冲突')
      } catch (error) {
        expect(error).toBeInstanceOf(VersionConflictError)
        const conflict = error as VersionConflictError
        expect(conflict.entity).toBe('playlist')
        expect(conflict.entityId).toBe('p1')
        expect(conflict.expected).toBe(3)
        expect(conflict.actual).toBe(4)
        expect(conflict.code).toBe('VERSION_CONFLICT')
        expect(conflict.message).toContain('v3')
        expect(conflict.message).toContain('v4')
      }
    })

    it('KeyedMutex 按 key 串行化：同一 key 不并发', async () => {
      const mutex = new KeyedMutex()
      const events: string[] = []
      let active = 0
      let maxActive = 0

      const task = (name: string) => async () => {
        active++
        maxActive = Math.max(maxActive, active)
        events.push(`start:${name}`)
        await new Promise((resolve) => setTimeout(resolve, 5))
        events.push(`end:${name}`)
        active--
      }

      await Promise.all([
        mutex.run('a', task('a1')),
        mutex.run('a', task('a2')),
        mutex.run('b', task('b1')),
      ])
      expect(maxActive).toBeLessThanOrEqual(2)
      expect(events.indexOf('end:a1')).toBeLessThan(events.indexOf('start:a2'))
      expect(events).toHaveLength(6)
    })

    it('KeyedMutex 中任务抛错不会阻塞后续同 key 任务', async () => {
      const mutex = new KeyedMutex()
      await expect(
        mutex.run('x', async () => {
          throw new Error('boom')
        }),
      ).rejects.toThrow('boom')
      await expect(mutex.run('x', async () => 'ok')).resolves.toBe('ok')
    })
  })
})

describe('governanceAuditLog.test.ts', () => {
  let clock = 1_700_000_000_000

  function makeLog(id: string, startedAt: number, removed = 0): CleanupLogEntry {
    return buildCleanupLog({
      id,
      trigger: 'manual',
      startedAt,
      finishedAt: startedAt + 10,
      status: 'success',
      rules: [{ id: 'missing_file', detected: removed, applied: removed }],
      counts: {
        removedSongs: removed,
        playlistsUpdated: 0,
        coversCleared: 0,
        playStatsPurged: 0,
        resumeCleared: 0,
        logsPruned: 0,
      },
      maxSliceMs: 12,
      overBudgetSlices: 0,
      snapshot: createEmptySnapshot(),
    })
  }

  describe('AuditLogService', () => {
    let table: MemoryAuditLogTable
    let service: AuditLogService

    beforeEach(() => {
      clock = 1_700_000_000_000
      table = new MemoryAuditLogTable()
      service = new AuditLogService(table, () => clock)
    })

    it('createCleanupLogId 生成唯一 id', () => {
      const ids = new Set(Array.from({ length: 50 }, () => createCleanupLogId(clock)))
      expect(ids.size).toBe(50)
      expect([...ids][0].startsWith('cl_')).toBe(true)
    })

    it('append / list 按开始时间倒序返回', async () => {
      await service.append(makeLog('a', 1000))
      await service.append(makeLog('b', 3000))
      await service.append(makeLog('c', 2000))
      const list = await service.list(10)
      expect(list.map((entry) => entry.id)).toEqual(['b', 'c', 'a'])
      expect(await service.count()).toBe(3)
    })

    it('list 支持限制条数', async () => {
      await service.append(makeLog('a', 1000))
      await service.append(makeLog('b', 3000))
      expect((await service.list(1)).map((entry) => entry.id)).toEqual(['b'])
    })

    it('prune 同时淘汰超过保留天数与超出条数上限的日志', async () => {
      const day = 24 * 60 * 60 * 1000
      clock = 100 * day
      // 最旧（超过 30 天）
      await service.append(makeLog('ancient', 10 * day))
      // 50 条新日志，超过默认上限 200 不会淘汰；这里用自定义小上限验证
      for (let i = 0; i < 5; i++) {
        await service.append(makeLog(`recent-${i}`, (90 + i) * day))
      }
      const retention = { ...DEFAULT_GOVERNANCE_CONFIG.retention, auditLogDays: 30, auditLogMaxEntries: 3 }
      const result = await service.prune(retention)
      // 保留最新 3 条（recent-4/3/2）；其余超出上限，ancient 则超过 30 天保留期
      expect(result.prunedIds).toEqual(['recent-1', 'recent-0', 'ancient'])
      const remaining = await service.list(10)
      expect(remaining.map((entry) => entry.id)).toEqual(['recent-4', 'recent-3', 'recent-2'])
    })

    it('applyRollback 调用恢复处理器并标记 rolled_back，重复调用幂等', async () => {
      await service.append(makeLog('log-1', 5000, 2))
      let restoreCalls = 0
      const received: CleanupLogEntry[] = []
      const first = await service.applyRollback('log-1', async (entry) => {
        restoreCalls++
        received.push(entry)
      })
      expect(restoreCalls).toBe(1)
      expect(received[0]?.counts.removedSongs).toBe(2)
      expect(first.status).toBe('rolled_back')
      expect(first.rolledBackAt).toBe(clock)

      const second = await service.applyRollback('log-1', async () => {
        restoreCalls++
      })
      expect(restoreCalls).toBe(1)
      expect(second.status).toBe('rolled_back')
    })

    it('applyRollback 对不存在的日志抛错', async () => {
      await expect(service.applyRollback('missing', async () => {})).rejects.toThrow('清理日志不存在')
    })

    it('clear 清空全部日志', async () => {
      await service.append(makeLog('a', 1000))
      await service.clear()
      expect(await service.count()).toBe(0)
    })
  })
})
