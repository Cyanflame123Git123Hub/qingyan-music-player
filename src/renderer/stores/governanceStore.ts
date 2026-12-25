/**
 * 数据治理 Store
 *
 * 职责：
 * - 配置的读取 / 归一化 / 持久化（localStorage，跨会话生效）
 * - 周期检测调度（可配置间隔）与变更触发式校验（防抖冷却）
 * - 调用清理引擎，维护最近报告 / 审计日志 / 实时同步指标
 * - 回滚入口（委托 AuditLogService + 快照恢复）
 *
 * 与 UI 解耦：Settings 面板只读写本 store；清理逻辑全部在 services/governance。
 */

import { create } from 'zustand'
import type {
  CleanupLogEntry,
  CleanupReport,
  CleanupTrigger,
  DataGovernanceConfig,
  SyncMetrics,
} from '@/types/governance'
import {
  DEFAULT_GOVERNANCE_CONFIG,
  clamp,
  cloneDefaultConfig,
  mergeGovernanceConfig,
  normalizeGovernanceConfig,
} from '@/services/governance/config'
import { getAuditLogService } from '@/services/governance/auditLog'
import { runCleanup as executeCleanup } from '@/services/governance/cleanupEngine'
import { createGovernanceHost, restoreFromCleanupLog } from '@/services/governance/cleanupHost'
import { syncMonitor } from '@/services/governance/realtime'
import { setCleanupTriggerHandler } from '@/services/governance/triggers'
import { useLibraryStore } from '@/stores/libraryStore'

export const GOVERNANCE_CONFIG_STORAGE_KEY = 'qingyan-governance-config'

interface GovernanceStore {
  config: DataGovernanceConfig
  initialized: boolean
  isRunning: boolean
  lastReport: CleanupReport | null
  lastRunAt: number | null
  logs: CleanupReport[]
  metrics: SyncMetrics
  error: string | null

  init: () => Promise<void>
  updateConfig: (patch: unknown) => void
  resetConfig: () => void
  runCleanup: (trigger?: CleanupTrigger) => Promise<CleanupReport | null>
  startupCleanup: () => Promise<void>
  rollback: (logId: string) => Promise<boolean>
  refreshLogs: (limit?: number) => Promise<void>
  refreshMetrics: () => void
  handleTrigger: (trigger: CleanupTrigger) => void
}

// ============================================================================
// 持久化
// ============================================================================

function loadPersistedConfig(): DataGovernanceConfig {
  if (typeof localStorage === 'undefined') return cloneDefaultConfig()
  try {
    const raw = localStorage.getItem(GOVERNANCE_CONFIG_STORAGE_KEY)
    return raw ? normalizeGovernanceConfig(JSON.parse(raw)) : cloneDefaultConfig()
  } catch {
    return cloneDefaultConfig()
  }
}

function persistConfig(config: DataGovernanceConfig): void {
  try {
    localStorage.setItem(GOVERNANCE_CONFIG_STORAGE_KEY, JSON.stringify(config))
  } catch {
    // 配额不足 / 隐私模式：本次会话内仍生效
  }
}

// ============================================================================
// 周期调度（模块级，避免 store 重建导致重复定时器）
// ============================================================================

let periodicTimer: ReturnType<typeof setTimeout> | null = null
/** 上一次"变更触发"的时间：独立于清理完成时间，保证事件风暴在触发侧即被合并 */
let lastTriggeredAt = 0

function clearPeriodicTimer(): void {
  if (periodicTimer !== null) {
    clearTimeout(periodicTimer)
    periodicTimer = null
  }
}

function schedulePeriodicRun(): void {
  clearPeriodicTimer()
  const state = useGovernanceStore.getState()
  if (!state.initialized || !state.config.schedule.enabled) return
  periodicTimer = setTimeout(async () => {
    periodicTimer = null
    try {
      const lib = useLibraryStore.getState()
      if (!lib.isLoading && !lib.scanning) {
        await useGovernanceStore.getState().runCleanup('scheduled')
      }
    } finally {
      schedulePeriodicRun()
    }
  }, state.config.schedule.intervalMs)
  // Node / 测试环境下不阻塞进程退出
  ;(periodicTimer as unknown as { unref?: () => void }).unref?.()
}

// ============================================================================
// 指标订阅（100ms 采样不需要每个样本都触发 React 重渲染）
// ============================================================================

let metricsFlushTimer: ReturnType<typeof setTimeout> | null = null
let metricsSubscribed = false

function subscribeMetrics(): void {
  if (metricsSubscribed) return
  metricsSubscribed = true
  syncMonitor.subscribe(() => {
    if (metricsFlushTimer !== null) return
    metricsFlushTimer = setTimeout(() => {
      metricsFlushTimer = null
      useGovernanceStore.setState({ metrics: syncMonitor.getMetrics() })
    }, 100)
  })
}

// ============================================================================
// Store
// ============================================================================

function toReport(entry: CleanupLogEntry): CleanupReport {
  const { snapshot: _snapshot, ...report } = entry
  void _snapshot
  return report
}

export const useGovernanceStore = create<GovernanceStore>()((set, get) => ({
  config: cloneDefaultConfig(),
  initialized: false,
  isRunning: false,
  lastReport: null,
  lastRunAt: null,
  logs: [],
  metrics: syncMonitor.getMetrics(),
  error: null,

  init: async () => {
    // 可重复调用：React StrictMode 会执行 mount → cleanup → mount，
    // 第二次 init 必须重新注册触发处理器并恢复周期调度。
    const config = loadPersistedConfig()
    lastTriggeredAt = 0
    syncMonitor.setBudget(config.realtime.latencyBudgetMs)
    set({ config, initialized: true, metrics: syncMonitor.getMetrics() })
    subscribeMetrics()
    setCleanupTriggerHandler((trigger) => get().handleTrigger(trigger))

    // 将实时参数同步到主进程 chokidar（失败不阻断渲染侧功能）
    try {
      await window.electronAPI?.configureRealtimeSync?.(config.realtime)
    } catch {
      // 主进程通道不可用（如纯渲染测试环境）
    }

    schedulePeriodicRun()
    await get().refreshLogs()
  },

  updateConfig: (patch) => {
    const next = mergeGovernanceConfig(get().config, patch)
    set({ config: next })
    persistConfig(next)
    syncMonitor.setBudget(next.realtime.latencyBudgetMs)
    try {
      void window.electronAPI?.configureRealtimeSync?.(next.realtime)
    } catch {
      // ignore
    }
    schedulePeriodicRun()
  },

  resetConfig: () => {
    const next = cloneDefaultConfig()
    set({ config: next })
    persistConfig(next)
    syncMonitor.setBudget(next.realtime.latencyBudgetMs)
    try {
      void window.electronAPI?.configureRealtimeSync?.(next.realtime)
    } catch {
      // ignore
    }
    schedulePeriodicRun()
  },

  runCleanup: async (trigger = 'manual') => {
    if (get().isRunning) return null
    const libState = useLibraryStore.getState()
    // 加载 / 扫描期间不做清理：两者都在改歌曲集合，交叉执行会误删刚入库的条目
    if (libState.isLoading || libState.scanning) return null
    set({ isRunning: true, error: null })
    try {
      const result = await executeCleanup({
        config: get().config,
        trigger,
        host: createGovernanceHost(),
        audit: getAuditLogService(),
      })
      set({
        lastReport: result.report,
        lastRunAt: result.report.finishedAt,
        isRunning: false,
      })
      await get().refreshLogs()
      return result.report
    } catch (error) {
      set({
        isRunning: false,
        error: error instanceof Error ? error.message : '清理任务执行失败',
      })
      return null
    }
  },

  startupCleanup: async () => {
    const { config } = get()
    if (!config.realtime.onStartupCleanup) return
    const delay = clamp(config.schedule.startupDelayMs, 0, 60_000)
    await new Promise<void>((resolve) => setTimeout(resolve, delay))
    const startupLib = useLibraryStore.getState()
    if (startupLib.isLoading || startupLib.scanning) return
    // 等主线程空闲再跑全量清理，避免与用户首屏交互争抢
    await new Promise<void>((resolve) => {
      if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(() => resolve(), { timeout: 5000 })
      } else {
        setTimeout(resolve, 0)
      }
    })
    await get().runCleanup('startup')
  },

  rollback: async (logId) => {
    try {
      await getAuditLogService().applyRollback(logId, restoreFromCleanupLog)
      await get().refreshLogs()
      return true
    } catch (error) {
      set({ error: error instanceof Error ? error.message : '回滚失败' })
      return false
    }
  },

  refreshLogs: async (limit = 20) => {
    try {
      const entries = await getAuditLogService().list(limit)
      set({ logs: entries.map(toReport) })
    } catch {
      // 审计库不可用时保留旧日志，不阻断主流程
    }
  },

  refreshMetrics: () => set({ metrics: syncMonitor.getMetrics() }),

  handleTrigger: (trigger) => {
    const state = get()
    if (!state.initialized || state.isRunning) return
    if (trigger === 'fs-change' && !state.config.realtime.onFsChangeCleanup) return
    if (trigger === 'mutation' && !state.config.realtime.onMutationCleanup) return
    // 变更事件风暴保护：冷却期内合并（按触发时间计算，不受清理耗时影响）
    const now = Date.now()
    if (now - lastTriggeredAt < state.config.schedule.changeCooldownMs) return
    lastTriggeredAt = now
    void get().runCleanup(trigger)
  },
}))

/** 仅供测试：重置模块级调度状态 */
export function _resetGovernanceScheduler(): void {
  clearPeriodicTimer()
  lastTriggeredAt = 0
  if (metricsFlushTimer !== null) {
    clearTimeout(metricsFlushTimer)
    metricsFlushTimer = null
  }
  setCleanupTriggerHandler(null)
}

export { DEFAULT_GOVERNANCE_CONFIG }
