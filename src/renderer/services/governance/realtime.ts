/**
 * 实时同步遥测
 *
 * 度量口径（与业务要求一致）：
 *   latency = 渲染数据源（Zustand）完成内存刷新的时刻 − 变更发生时刻
 *
 * - IndexedDB 落库为异步旁路，不阻塞可见性；本指标只对"用户可见 / 可交互"的
 *   状态刷新负责。极端大事务的落库耗时需单独观测（见报告 §7.1）。
 *
 * - 用户操作：从调用 store action 开始计时，到 store 的渲染数据源（Zustand state）
 *   完成写入为止；乐观更新使该值稳定在亚毫秒级。
 * - 文件系统事件：主进程在广播载荷中携带 detectedAt（最早事件时间）与 emittedAt
 *   （广播时间），渲染侧据此计算"采集 + 去抖 + IPC + 状态刷新"的端到端延迟，
 *   对 100ms 硬时限做真实校验。
 * - 后台元数据补全（ID3 解析）通过 countsTowardBudget=false 标记，不计入硬时限，
 *   因为其不改变列表结构可见性，且明确采用异步非阻塞链路。
 */

import type {
  SyncChangeKind,
  SyncDomain,
  SyncLatencySample,
  SyncMetrics,
  SyncSource,
} from '@/types/governance'
import { SYNC_HARD_BUDGET_MS } from './config'

const MAX_SAMPLES = 200

export interface SyncSampleInput {
  domain: SyncDomain
  kind: SyncChangeKind
  source: SyncSource
  occurredAt: number
  committedAt: number
  affected: number
  countsTowardBudget: boolean
}

export interface SyncTransaction {
  /** 标记状态源已完成刷新，返回本次采样 */
  commit: (affected?: number) => SyncLatencySample
  /** 当前已耗时（ms），用于诊断 */
  elapsed: () => number
}

export class RealtimeSyncMonitor {
  private samples: SyncLatencySample[] = []
  private listeners = new Set<(sample: SyncLatencySample) => void>()
  private budgetMs: number
  private readonly now: () => number

  constructor(budgetMs: number = SYNC_HARD_BUDGET_MS, now: () => number = () => Date.now()) {
    this.budgetMs = Math.min(200, Math.max(10, Math.round(budgetMs)))
    this.now = now
  }

  setBudget(budgetMs: number): void {
    this.budgetMs = Math.min(200, Math.max(10, Math.round(budgetMs)))
  }

  getBudget(): number {
    return this.budgetMs
  }

  /**
   * 开始一次变更计时。
   * @param occurredAt 变更真实发生时间（epoch ms）；文件系统事件取主进程 detectedAt
   */
  begin(
    domain: SyncDomain,
    kind: SyncChangeKind,
    source: SyncSource,
    occurredAt: number = this.now(),
    countsTowardBudget = kind !== 'enrich',
  ): SyncTransaction {
    let committed = false
    const start = this.now()
    return {
      elapsed: () => this.now() - start,
      commit: (affected = 0) => {
        const committedAt = this.now()
        const sample: SyncLatencySample = {
          domain,
          kind,
          source,
          at: committedAt,
          latencyMs: Math.max(0, committedAt - occurredAt),
          withinBudget: committedAt - occurredAt <= this.budgetMs,
          affected,
          countsTowardBudget,
        }
        if (!committed) {
          committed = true
          this.push(sample)
        }
        return sample
      },
    }
  }

  /** 记录一次已经完成的同步（如外部传入的耗时） */
  record(input: SyncSampleInput): SyncLatencySample {
    const sample: SyncLatencySample = {
      domain: input.domain,
      kind: input.kind,
      source: input.source,
      at: input.committedAt,
      latencyMs: Math.max(0, input.committedAt - input.occurredAt),
      withinBudget: input.committedAt - input.occurredAt <= this.budgetMs,
      affected: input.affected,
      countsTowardBudget: input.countsTowardBudget,
    }
    this.push(sample)
    return sample
  }

  subscribe(listener: (sample: SyncLatencySample) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getMetrics(): SyncMetrics {
    const counted = this.samples.filter((s) => s.countsTowardBudget)
    const sorted = counted.map((s) => s.latencyMs).sort((a, b) => a - b)
    const p95Index = sorted.length === 0 ? -1 : Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)
    return {
      budgetMs: this.budgetMs,
      total: counted.length,
      violations: counted.filter((s) => !s.withinBudget).length,
      lastLatencyMs: counted.length > 0 ? counted[0].latencyMs : 0,
      p95LatencyMs: p95Index >= 0 ? sorted[p95Index] : 0,
      maxLatencyMs: sorted.length > 0 ? sorted[sorted.length - 1] : 0,
      recent: this.samples.slice(0, 20),
    }
  }

  reset(): void {
    this.samples = []
  }

  private push(sample: SyncLatencySample): void {
    this.samples.unshift(sample)
    if (this.samples.length > MAX_SAMPLES) this.samples.length = MAX_SAMPLES
    for (const listener of this.listeners) {
      try {
        listener(sample)
      } catch {
        // 遥测订阅者异常不影响主流程
      }
    }
  }
}

/** 全局单例：所有 store 共享同一份 SLA 指标 */
export const syncMonitor = new RealtimeSyncMonitor()
