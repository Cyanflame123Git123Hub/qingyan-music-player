/**
 * 变更触发式清理的轻量事件桥
 *
 * 目的：播放列表 / 歌单 store 在完成写操作后请求一次"变更触发式校验"，
 * 但不直接依赖治理 store（避免 store ↔ service 循环依赖）。
 * App 启动时注册实际执行器，store 只负责发信号。
 */

import type { CleanupTrigger } from '@/types/governance'

type CleanupTriggerHandler = (trigger: CleanupTrigger) => void

let handler: CleanupTriggerHandler | null = null

export function setCleanupTriggerHandler(next: CleanupTriggerHandler | null): void {
  handler = next
}

/** 请求一次变更触发式清理；未注册执行器（如单测环境）时静默忽略 */
export function requestChangeCleanup(trigger: CleanupTrigger = 'mutation'): void {
  if (!handler) return
  try {
    handler(trigger)
  } catch {
    // 清理调度失败不影响主数据流程
  }
}
