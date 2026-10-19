/**
 * 数据治理配置：默认值、边界归一化、规则元数据
 *
 * 设计原则：
 * - 所有业务可调参数集中在此，无需改代码即可适配不同场景；
 * - 持久化数据可能被手改 / 旧版本残留，读取时一律经 normalizeGovernanceConfig 归一化；
 * - 实时参数受 100ms 端到端硬时限约束：stability + debounce 之和 ≤ 90ms，
 *   预留 ≥10ms 给 IPC 与渲染状态刷新。
 */

import type {
  CleanupRuleId,
  DataGovernanceConfig,
  RetentionSetting,
  RealtimeSyncSetting,
} from '@/types/governance'

/** 硬约束：端到端同步时限（业务要求 100ms，不允许配置得更大） */
export const SYNC_HARD_BUDGET_MS = 100
/** 硬约束：单次清理切片上限（业务要求 50ms） */
export const CLEANUP_SLICE_HARD_LIMIT_MS = 50
/** 实时参数最大占用预算：留 10ms 给 IPC / React 状态刷新 */
export const REALTIME_PIPELINE_BUDGET_MS = 90

export const CLEANUP_RULE_META: Record<CleanupRuleId, { label: string; description: string }> = {
  missing_file: {
    label: '失效文件条目',
    description: '歌曲路径在磁盘上已不存在（改名 / 删除 / 目录移除）',
  },
  duplicate_song: {
    label: '重复歌曲条目',
    description: '同名且时长相差 ≤1s 的重复记录，保留最早添加的一条',
  },
  playlist_missing_ref: {
    label: '歌单失效引用',
    description: '歌单引用了已下架 / 已删除 / 不存在的歌曲 id',
  },
  broken_cover: {
    label: '失效封面路径',
    description: '封面文件不存在，清空该字段但保留歌曲',
  },
  expired_play_stats: {
    label: '过期播放统计',
    description: '超过保留期的临时播放记录（plugin:stats）',
  },
  expired_resume: {
    label: '过期续播记录',
    description: '超过保留期的断点续播位置（plugin:resume）',
  },
  expired_audit_log: {
    label: '过期清理日志',
    description: '超过保留期或超出条数上限的历史清理审计日志',
  },
}

export const DEFAULT_GOVERNANCE_CONFIG: DataGovernanceConfig = {
  schemaVersion: 1,
  realtime: {
    enabled: true,
    // 40 + 40 = 80ms 采集侧预算，剩余 ≥20ms 给 IPC 与状态刷新
    debounceMs: 40,
    stabilityThresholdMs: 40,
    pollIntervalMs: 20,
    maxBatch: 200,
    latencyBudgetMs: SYNC_HARD_BUDGET_MS,
    onFsChangeCleanup: true,
    onMutationCleanup: true,
    onStartupCleanup: true,
  },
  schedule: {
    enabled: true,
    intervalMs: 30 * 60 * 1000,
    startupDelayMs: 3000,
    changeCooldownMs: 10_000,
    idleDelayMs: 200,
  },
  rules: {
    missing_file: { enabled: true },
    duplicate_song: { enabled: true },
    playlist_missing_ref: { enabled: true },
    broken_cover: { enabled: true },
    expired_play_stats: { enabled: true },
    expired_resume: { enabled: true },
    expired_audit_log: { enabled: true },
  },
  retention: {
    playbackStatsDays: 30,
    resumeRecordDays: 14,
    auditLogDays: 30,
    auditLogMaxEntries: 200,
  },
  performance: {
    taskBudgetMs: CLEANUP_SLICE_HARD_LIMIT_MS,
    chunkSize: 100,
  },
}

/** 深拷贝默认配置，避免调用方修改默认常量 */
export function cloneDefaultConfig(): DataGovernanceConfig {
  return JSON.parse(JSON.stringify(DEFAULT_GOVERNANCE_CONFIG)) as DataGovernanceConfig
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function num(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function normalizeRealtime(input: unknown, base: RealtimeSyncSetting): RealtimeSyncSetting {
  const src = isRecord(input) ? input : {}
  const debounceMs = clamp(Math.round(num(src.debounceMs, base.debounceMs)), 0, 80)
  // 写入稳定阈值 + 去抖窗口共同决定采集侧延迟，总和硬性限制在 90ms 内
  const maxStability = Math.max(0, REALTIME_PIPELINE_BUDGET_MS - debounceMs)
  const stabilityThresholdMs = clamp(
    Math.round(num(src.stabilityThresholdMs, base.stabilityThresholdMs)),
    0,
    Math.min(80, maxStability),
  )
  return {
    enabled: bool(src.enabled, base.enabled),
    debounceMs,
    stabilityThresholdMs,
    pollIntervalMs: clamp(Math.round(num(src.pollIntervalMs, base.pollIntervalMs)), 10, 100),
    maxBatch: clamp(Math.round(num(src.maxBatch, base.maxBatch)), 1, 2000),
    latencyBudgetMs: clamp(
      Math.round(num(src.latencyBudgetMs, base.latencyBudgetMs)),
      CLEANUP_SLICE_HARD_LIMIT_MS,
      SYNC_HARD_BUDGET_MS,
    ),
    onFsChangeCleanup: bool(src.onFsChangeCleanup, base.onFsChangeCleanup),
    onMutationCleanup: bool(src.onMutationCleanup, base.onMutationCleanup),
    onStartupCleanup: bool(src.onStartupCleanup, base.onStartupCleanup),
  }
}

function normalizeRetention(input: unknown, base: RetentionSetting): RetentionSetting {
  const src = isRecord(input) ? input : {}
  return {
    playbackStatsDays: clamp(Math.round(num(src.playbackStatsDays, base.playbackStatsDays)), 1, 3650),
    resumeRecordDays: clamp(Math.round(num(src.resumeRecordDays, base.resumeRecordDays)), 1, 3650),
    auditLogDays: clamp(Math.round(num(src.auditLogDays, base.auditLogDays)), 1, 3650),
    auditLogMaxEntries: clamp(
      Math.round(num(src.auditLogMaxEntries, base.auditLogMaxEntries)),
      20,
      2000,
    ),
  }
}

/**
 * 将任意（可能被手改 / 版本漂移的）输入归一化为合法配置。
 * 缺失字段回落默认值，数值越界被夹紧，未知字段丢弃。
 */
export function normalizeGovernanceConfig(input: unknown): DataGovernanceConfig {
  const base = cloneDefaultConfig()
  const src = isRecord(input) ? input : {}

  const realtime = normalizeRealtime(src.realtime, base.realtime)

  const scheduleSrc = isRecord(src.schedule) ? src.schedule : {}
  const schedule = {
    enabled: bool(scheduleSrc.enabled, base.schedule.enabled),
    intervalMs: clamp(
      Math.round(num(scheduleSrc.intervalMs, base.schedule.intervalMs)),
      60_000,
      24 * 60 * 60 * 1000,
    ),
    startupDelayMs: clamp(
      Math.round(num(scheduleSrc.startupDelayMs, base.schedule.startupDelayMs)),
      0,
      60_000,
    ),
    changeCooldownMs: clamp(
      Math.round(num(scheduleSrc.changeCooldownMs, base.schedule.changeCooldownMs)),
      1000,
      10 * 60 * 1000,
    ),
    idleDelayMs: clamp(
      Math.round(num(scheduleSrc.idleDelayMs, base.schedule.idleDelayMs)),
      0,
      5000,
    ),
  }

  const rulesSrc = isRecord(src.rules) ? src.rules : {}
  const rules = {} as DataGovernanceConfig['rules']
  for (const id of Object.keys(base.rules) as CleanupRuleId[]) {
    const ruleSrc = isRecord(rulesSrc[id]) ? (rulesSrc[id] as Record<string, unknown>) : {}
    rules[id] = { enabled: bool(ruleSrc.enabled, base.rules[id].enabled) }
  }

  const retention = normalizeRetention(src.retention, base.retention)

  const perfSrc = isRecord(src.performance) ? src.performance : {}
  const performance = {
    taskBudgetMs: clamp(
      Math.round(num(perfSrc.taskBudgetMs, base.performance.taskBudgetMs)),
      1,
      CLEANUP_SLICE_HARD_LIMIT_MS,
    ),
    chunkSize: clamp(Math.round(num(perfSrc.chunkSize, base.performance.chunkSize)), 1, 1000),
  }

  return {
    schemaVersion: 1,
    realtime,
    schedule,
    rules,
    retention,
    performance,
  }
}

/** 合并局部更新（用于设置面板逐项修改） */
export function mergeGovernanceConfig(
  current: DataGovernanceConfig,
  patch: unknown,
): DataGovernanceConfig {
  if (!isRecord(patch)) return normalizeGovernanceConfig(current)
  const merged: Record<string, unknown> = { ...current }
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'schemaVersion') continue
    if (isRecord(value) && isRecord(merged[key])) {
      merged[key] = { ...(merged[key] as Record<string, unknown>), ...value }
    } else {
      merged[key] = value
    }
  }
  return normalizeGovernanceConfig(merged)
}

/** 计算保留期截止时间 */
export function retentionCutoff(now: number, days: number): number {
  return now - days * 24 * 60 * 60 * 1000
}
