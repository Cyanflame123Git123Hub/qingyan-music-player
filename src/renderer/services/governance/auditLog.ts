/**
 * 清理审计日志服务
 *
 * 每一次清理都写入一条可追溯的日志：
 * - 触发来源（启动 / 定时 / 文件变更 / 用户操作 / 手动）
 * - 各规则检出与应用数量
 * - 完整回滚快照（被删歌曲、歌单前后状态、被清空封面、被清理的临时记录）
 * - 切片耗时指标（用于核验 ≤50ms）
 *
 * 存储使用独立 IndexedDB（QingyanGovernanceDB），避免与曲库 / 歌单事务耦合。
 * 表适配器允许测试注入内存实现，无需真实 IndexedDB。
 */

import Dexie, { type Table } from 'dexie'
import type {
  CleanupLogEntry,
  CleanupRuleId,
  CleanupSnapshot,
  RetentionSetting,
} from '@/types/governance'

// ============================================================================
// 表适配器
// ============================================================================

export interface AuditLogTable {
  put(entry: CleanupLogEntry): Promise<unknown>
  get(id: string): Promise<CleanupLogEntry | undefined>
  toArray(): Promise<CleanupLogEntry[]>
  delete(id: string): Promise<unknown>
  clear(): Promise<void>
}

/** 内存表（单元测试 / 降级环境） */
export class MemoryAuditLogTable implements AuditLogTable {
  private rows = new Map<string, CleanupLogEntry>()

  async put(entry: CleanupLogEntry): Promise<string> {
    this.rows.set(entry.id, entry)
    return entry.id
  }

  async get(id: string): Promise<CleanupLogEntry | undefined> {
    return this.rows.get(id)
  }

  async toArray(): Promise<CleanupLogEntry[]> {
    return [...this.rows.values()]
  }

  async delete(id: string): Promise<number> {
    return this.rows.delete(id) ? 1 : 0
  }

  async clear(): Promise<void> {
    this.rows.clear()
  }
}

// ============================================================================
// Dexie 适配器
// ============================================================================

class GovernanceDatabase extends Dexie {
  logs!: Table<CleanupLogEntry, string>

  constructor() {
    super('QingyanGovernanceDB')
    this.version(1).stores({
      logs: '&id, startedAt, status, trigger',
    })
  }
}

class DexieAuditLogTable implements AuditLogTable {
  private db = new GovernanceDatabase()
  private openPromise: Promise<unknown> | null = null

  private async ready(): Promise<void> {
    if (!this.openPromise) this.openPromise = this.db.open()
    await this.openPromise
  }

  async put(entry: CleanupLogEntry): Promise<unknown> {
    await this.ready()
    return this.db.logs.put(entry)
  }

  async get(id: string): Promise<CleanupLogEntry | undefined> {
    await this.ready()
    return this.db.logs.get(id)
  }

  async toArray(): Promise<CleanupLogEntry[]> {
    await this.ready()
    return this.db.logs.toArray()
  }

  async delete(id: string): Promise<unknown> {
    await this.ready()
    return this.db.logs.delete(id)
  }

  async clear(): Promise<void> {
    await this.ready()
    await this.db.logs.clear()
  }
}

// ============================================================================
// 服务
// ============================================================================

export function createEmptySnapshot(): CleanupSnapshot {
  return {
    songs: [],
    playlists: [],
    covers: [],
    playStats: [],
    playStatsLastPlayed: null,
    resume: null,
    prunedLogIds: [],
  }
}

export function createCleanupLogId(now: number = Date.now()): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10)
  return `cl_${now.toString(36)}_${rand}`
}

export interface AuditLogPruneResult {
  prunedIds: string[]
}

export class AuditLogService {
  private readonly table: AuditLogTable
  private readonly now: () => number

  constructor(table: AuditLogTable, now: () => number = () => Date.now()) {
    this.table = table
    this.now = now
  }

  async append(entry: CleanupLogEntry): Promise<void> {
    await this.table.put(entry)
  }

  /** 按时间倒序列出日志（新→旧） */
  async list(limit = 20): Promise<CleanupLogEntry[]> {
    const all = await this.table.toArray()
    all.sort((a, b) => b.startedAt - a.startedAt)
    return all.slice(0, Math.max(1, limit))
  }

  async get(id: string): Promise<CleanupLogEntry | undefined> {
    return this.table.get(id)
  }

  async count(): Promise<number> {
    return (await this.table.toArray()).length
  }

  /**
   * 淘汰过期日志：超过保留天数或超出条数上限的最旧记录。
   * 返回被删除的 id 列表（写入下一次清理日志，保证可追溯）。
   */
  async prune(retention: RetentionSetting): Promise<AuditLogPruneResult> {
    const all = await this.table.toArray()
    all.sort((a, b) => b.startedAt - a.startedAt)
    const cutoff = this.now() - retention.auditLogDays * 24 * 60 * 60 * 1000
    const prunedIds: string[] = []
    for (let i = 0; i < all.length; i++) {
      const entry = all[i]
      if (i >= retention.auditLogMaxEntries || entry.startedAt < cutoff) {
        prunedIds.push(entry.id)
      }
    }
    for (const id of prunedIds) await this.table.delete(id)
    return { prunedIds }
  }

  /**
   * 执行回滚：
   * 1. 读取日志；已回滚过则幂等返回；
   * 2. 交给调用方恢复数据（快照在 entry.snapshot）；
   * 3. 标记 status=rolled_back 并记录时间。
   */
  async applyRollback(
    id: string,
    restore: (entry: CleanupLogEntry) => Promise<void>,
  ): Promise<CleanupLogEntry> {
    const entry = await this.table.get(id)
    if (!entry) throw new Error(`清理日志不存在：${id}`)
    if (entry.status === 'rolled_back') return entry
    await restore(entry)
    const updated: CleanupLogEntry = {
      ...entry,
      status: 'rolled_back',
      rolledBackAt: this.now(),
    }
    await this.table.put(updated)
    return updated
  }

  async clear(): Promise<void> {
    await this.table.clear()
  }
}

/** 生产单例（Dexie 存储） */
let auditService: AuditLogService | null = null

export function getAuditLogService(): AuditLogService {
  if (!auditService) auditService = new AuditLogService(new DexieAuditLogTable())
  return auditService
}

/** 仅供测试：替换单例 */
export function _setAuditLogService(service: AuditLogService | null): void {
  auditService = service
}

// ============================================================================
// 日志构造辅助
// ============================================================================

export interface BuildCleanupLogInput {
  id: string
  trigger: CleanupLogEntry['trigger']
  startedAt: number
  finishedAt: number
  status: CleanupLogEntry['status']
  rules: Array<{ id: CleanupRuleId; detected: number; applied: number; skipped?: string }>
  counts: CleanupLogEntry['counts']
  maxSliceMs: number
  overBudgetSlices: number
  snapshot: CleanupSnapshot
  error?: string
}

export function buildCleanupLog(input: BuildCleanupLogInput): CleanupLogEntry {
  return {
    id: input.id,
    schemaVersion: 1,
    trigger: input.trigger,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    durationMs: Math.max(0, input.finishedAt - input.startedAt),
    status: input.status,
    rules: input.rules,
    counts: input.counts,
    maxSliceMs: input.maxSliceMs,
    overBudgetSlices: input.overBudgetSlices,
    snapshot: input.snapshot,
    ...(input.error ? { error: input.error } : {}),
  }
}
