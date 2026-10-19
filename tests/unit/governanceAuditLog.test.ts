/**
 * 清理审计日志：写入 / 排序 / 保留期淘汰 / 回滚幂等
 */

import { describe, it, expect, beforeEach } from 'vitest'
import type { CleanupLogEntry } from '@/types/governance'
import {
  AuditLogService,
  MemoryAuditLogTable,
  buildCleanupLog,
  createCleanupLogId,
  createEmptySnapshot,
} from '@/services/governance/auditLog'
import { DEFAULT_GOVERNANCE_CONFIG } from '@/services/governance/config'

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
