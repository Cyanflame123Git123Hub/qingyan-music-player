/**
 * 数据治理（Data Governance）公共类型
 *
 * 覆盖三大核心模块（音乐库 / 歌单 / 播放队列）的：
 * - 实时同步 SLA 配置与指标
 * - 脏数据清理规则、周期 / 变更触发配置
 * - 版本号并发控制
 * - 清理审计日志与回滚
 *
 * 这些类型同时被主进程（chokidar 去抖参数）与渲染进程使用，
 * 主进程侧只做 type-only 引用，避免把渲染层运行时依赖打进主进程包。
 */

import type { Song } from './base'
import type { Playlist } from './playlist'

// ============================================================================
// 清理规则
// ============================================================================

export type CleanupRuleId =
  | 'missing_file'
  | 'duplicate_song'
  | 'playlist_missing_ref'
  | 'broken_cover'
  | 'expired_play_stats'
  | 'expired_resume'
  | 'expired_audit_log'

export interface CleanupRuleSetting {
  enabled: boolean
}

// ============================================================================
// 实时同步配置
// ============================================================================

/** chokidar 侧的实时参数（与 DataGovernanceConfig.realtime 的前三个字段同构） */
export interface RealtimeWatcherConfig {
  enabled: boolean
  /** 事件去抖窗口 ms（0-80） */
  debounceMs: number
  /** 写入稳定阈值 ms（awaitWriteFinish.stabilityThreshold，0-80） */
  stabilityThresholdMs: number
  /** 稳定检测轮询间隔 ms（10-100） */
  pollIntervalMs: number
  /** 单次广播每类事件上限 */
  maxBatch: number
}

export interface RealtimeSyncSetting extends RealtimeWatcherConfig {
  /** 端到端硬时限（ms），业务要求 100，允许 50-100 配置 */
  latencyBudgetMs: number
  /** 文件系统变更触发的自动清理（变更触发式校验） */
  onFsChangeCleanup: boolean
  /** 用户数据操作触发的自动清理 */
  onMutationCleanup: boolean
  /** 启动后执行一次清理 */
  onStartupCleanup: boolean
}

// ============================================================================
// 周期清理与保留期
// ============================================================================

export interface CleanupScheduleSetting {
  enabled: boolean
  /** 周期检测间隔 ms（60s - 24h） */
  intervalMs: number
  /** 启动后的首次清理延迟 ms（等待首帧渲染完成） */
  startupDelayMs: number
  /** 变更触发式清理的最小间隔（防止事件风暴） */
  changeCooldownMs: number
  /** 每次清理前的空闲等待 ms */
  idleDelayMs: number
}

export interface RetentionSetting {
  /** 播放统计（临时播放记录）保留天数 */
  playbackStatsDays: number
  /** 断点续播记录保留天数 */
  resumeRecordDays: number
  /** 清理审计日志保留天数 */
  auditLogDays: number
  /** 审计日志最大条数（超出后淘汰最旧） */
  auditLogMaxEntries: number
}

export interface PerformanceSetting {
  /** 单个清理切片预算 ms，硬上限 50 */
  taskBudgetMs: number
  /** 每批处理的条目数（用于在预算内主动让出主线程） */
  chunkSize: number
}

export interface DataGovernanceConfig {
  /** 配置结构版本，用于持久化数据的兼容迁移 */
  schemaVersion: 1
  realtime: RealtimeSyncSetting
  schedule: CleanupScheduleSetting
  rules: Record<CleanupRuleId, CleanupRuleSetting>
  retention: RetentionSetting
  performance: PerformanceSetting
}

// ============================================================================
// 实时同步指标
// ============================================================================

export type SyncDomain = 'library' | 'playlist' | 'queue'
export type SyncChangeKind = 'add' | 'remove' | 'update' | 'reorder' | 'replace' | 'enrich'
export type SyncSource = 'user' | 'fs' | 'cleanup' | 'startup' | 'conflict-retry'

export interface SyncLatencySample {
  domain: SyncDomain
  kind: SyncChangeKind
  source: SyncSource
  /** 采样时间（epoch ms） */
  at: number
  /** 从变更发生到内存状态 / 渲染数据源完成刷新的耗时 */
  latencyMs: number
  /** 是否在硬时限内 */
  withinBudget: boolean
  /** 本次变更影响的条目数（0 表示仅内部刷新） */
  affected: number
  /** 是否计入 SLA（后台元数据补全不计入） */
  countsTowardBudget: boolean
}

export interface SyncMetrics {
  budgetMs: number
  total: number
  violations: number
  lastLatencyMs: number
  p95LatencyMs: number
  maxLatencyMs: number
  /** 最近若干条采样（新→旧） */
  recent: SyncLatencySample[]
}

// ============================================================================
// 清理审计日志
// ============================================================================

export type CleanupTrigger =
  | 'startup'
  | 'scheduled'
  | 'fs-change'
  | 'mutation'
  | 'manual'

export type CleanupStatus = 'success' | 'partial' | 'failed' | 'rolled_back'

export interface PlaylistChangeSnapshot {
  id: string
  /** 清理前完整歌单（含 version） */
  before: Playlist
  /** 清理后完整歌单（含 version） */
  after: Playlist
  /** 本次被移除的歌曲 id（预计算，避免执行阶段重复 O(n²) 比较） */
  missingSongIds?: string[]
}

export interface CoverClearSnapshot {
  songId: string
  cover: string
  songVersion: number
}

/** 回滚所需的完整现场快照（仅当次实际发生变更的条目） */
export interface CleanupSnapshot {
  /** 被删除的歌曲完整对象 */
  songs: Song[]
  /** 被修改的歌单：清理前后的完整对象 */
  playlists: PlaylistChangeSnapshot[]
  /** 被清空封面的歌曲 */
  covers: CoverClearSnapshot[]
  /** 被清理的播放统计：键为歌曲 path，值为原始统计条目 */
  playStats: Array<{ path: string; entry: unknown }>
  /** 播放统计顶层的 lastPlayed（若被清理） */
  playStatsLastPlayed: unknown
  /** 被清理的断点续播记录（原始对象） */
  resume: unknown
  /** 被淘汰的历史审计日志 id（审计日志自身不可回滚，仅记录） */
  prunedLogIds: string[]
}

export interface CleanupRuleOutcome {
  id: CleanupRuleId
  detected: number
  applied: number
  /** 规则被跳过时的原因（如 stat 通道不可用、库为空） */
  skipped?: string
}

export interface CleanupCounts {
  removedSongs: number
  playlistsUpdated: number
  coversCleared: number
  playStatsPurged: number
  resumeCleared: number
  logsPruned: number
}

export interface CleanupLogEntry {
  id: string
  schemaVersion: 1
  trigger: CleanupTrigger
  startedAt: number
  finishedAt: number
  durationMs: number
  status: CleanupStatus
  rules: CleanupRuleOutcome[]
  counts: CleanupCounts
  /** 单切片最大耗时（ms），硬上限 50 */
  maxSliceMs: number
  /** 超过预算的切片数，正常应为 0 */
  overBudgetSlices: number
  snapshot: CleanupSnapshot
  rolledBackAt?: number
  error?: string
}

/** 对外暴露的精简清理报告（不含可能很大的快照） */
export type CleanupReport = Omit<CleanupLogEntry, 'snapshot'>

// ============================================================================
// 版本号
// ============================================================================

export type VersionedEntity = 'song' | 'playlist' | 'infringement'

export interface VersionStamp {
  version: number
  updatedAt: number
}
