/**
 * 主进程实时采集参数
 *
 * 渲染侧设置面板保存后经 `data:configure-realtime` 同步到这里，
 * chokidar 的 awaitWriteFinish / 事件去抖 / 单批上限随之调整。
 *
 * 约束（与渲染侧 config.ts 同口径）：
 *   stabilityThresholdMs + debounceMs ≤ 90ms，剩余 ≥10ms 留给 IPC 与状态刷新，
 *   保证端到端 100ms 硬时限。
 */

import type { RealtimeWatcherConfig } from '../renderer/types/governance'

export const DEFAULT_REALTIME_CONFIG: RealtimeWatcherConfig = {
  enabled: true,
  debounceMs: 40,
  stabilityThresholdMs: 40,
  pollIntervalMs: 20,
  maxBatch: 200,
}

/** 采集侧预算：stability + debounce 上限 */
const PIPELINE_BUDGET_MS = 90

let current: RealtimeWatcherConfig = { ...DEFAULT_REALTIME_CONFIG }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function num(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/** 读取当前实时参数（返回副本，防止调用方误改） */
export function getRealtimeConfig(): RealtimeWatcherConfig {
  return { ...current }
}

/**
 * 归一化并应用实时参数。
 * 渲染进程传入的载荷不可信，主进程侧必须再次夹紧。
 */
export function setRealtimeConfig(patch: unknown): RealtimeWatcherConfig {
  const src = isRecord(patch) ? patch : {}
  const enabled = typeof src.enabled === 'boolean' ? src.enabled : current.enabled
  const debounceMs = clamp(Math.round(num(src.debounceMs, current.debounceMs)), 0, 80)
  const stabilityThresholdMs = clamp(
    Math.round(num(src.stabilityThresholdMs, current.stabilityThresholdMs)),
    0,
    Math.min(80, PIPELINE_BUDGET_MS - debounceMs),
  )
  current = {
    enabled,
    debounceMs,
    stabilityThresholdMs,
    pollIntervalMs: clamp(Math.round(num(src.pollIntervalMs, current.pollIntervalMs)), 10, 100),
    maxBatch: clamp(Math.round(num(src.maxBatch, current.maxBatch)), 1, 2000),
  }
  return getRealtimeConfig()
}

/** 仅供测试：恢复默认 */
export function resetRealtimeConfig(): void {
  current = { ...DEFAULT_REALTIME_CONFIG }
}
