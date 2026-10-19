/**
 * 数据治理 Store：配置持久化 / 周期调度注册 / 变更触发冷却 / 清理与回滚委托
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { CleanupLogEntry, CleanupReport } from '@/types/governance'
import { createEmptySnapshot } from '@/services/governance/auditLog'
import { cloneDefaultConfig } from '@/services/governance/config'

const engineMock = vi.hoisted(() => ({
  runCleanup: vi.fn(),
}))

const hostMock = vi.hoisted(() => ({
  createGovernanceHost: vi.fn(() => ({ fake: true })),
  restoreFromCleanupLog: vi.fn(async () => {}),
}))

const auditMock = vi.hoisted(() => ({
  list: vi.fn(async (): Promise<CleanupLogEntry[]> => []),
  applyRollback: vi.fn(async (_id: string, restore: (entry: CleanupLogEntry) => Promise<void>) => {
    await restore({ id: 'log-1' } as CleanupLogEntry)
    return { id: 'log-1', status: 'rolled_back' } as CleanupLogEntry
  }),
}))

vi.mock('@/services/governance/cleanupEngine', () => ({
  runCleanup: engineMock.runCleanup,
}))

vi.mock('@/services/governance/cleanupHost', () => ({
  createGovernanceHost: hostMock.createGovernanceHost,
  restoreFromCleanupLog: hostMock.restoreFromCleanupLog,
}))

vi.mock('@/services/governance/auditLog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/governance/auditLog')>()
  return {
    ...actual,
    getAuditLogService: () => auditMock,
  }
})

import {
  GOVERNANCE_CONFIG_STORAGE_KEY,
  _resetGovernanceScheduler,
  useGovernanceStore,
} from '@/stores/governanceStore'
import { syncMonitor } from '@/services/governance/realtime'

function makeEntry(): CleanupLogEntry {
  return {
    id: 'log-1',
    schemaVersion: 1,
    trigger: 'manual',
    startedAt: 1000,
    finishedAt: 1010,
    durationMs: 10,
    status: 'success',
    rules: [],
    counts: {
      removedSongs: 2,
      playlistsUpdated: 1,
      coversCleared: 0,
      playStatsPurged: 0,
      resumeCleared: 0,
      logsPruned: 0,
    },
    maxSliceMs: 12,
    overBudgetSlices: 0,
    snapshot: createEmptySnapshot(),
  }
}

function reportFrom(entry: CleanupLogEntry): CleanupReport {
  const { snapshot: _snapshot, ...report } = entry
  void _snapshot
  return report
}

describe('governanceStore', () => {
  let configureMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    localStorage.clear()
    _resetGovernanceScheduler()
    syncMonitor.reset()
    engineMock.runCleanup.mockReset()
    auditMock.list.mockReset()
    auditMock.list.mockResolvedValue([])
    configureMock = vi.fn(async (config: unknown) => config)
    Object.assign(window, {
      electronAPI: { configureRealtimeSync: configureMock },
    })
    useGovernanceStore.setState({
      config: cloneDefaultConfig(),
      initialized: false,
      isRunning: false,
      lastReport: null,
      lastRunAt: null,
      logs: [],
      metrics: syncMonitor.getMetrics(),
      error: null,
    })
  })

  afterEach(() => {
    _resetGovernanceScheduler()
    vi.restoreAllMocks()
  })

  it('init 读取并归一化持久化配置，同时下发给主进程', async () => {
    localStorage.setItem(
      GOVERNANCE_CONFIG_STORAGE_KEY,
      JSON.stringify({ realtime: { debounceMs: 10, stabilityThresholdMs: 999 }, schedule: { intervalMs: 1 } }),
    )
    await useGovernanceStore.getState().init()
    const config = useGovernanceStore.getState().config
    expect(config.realtime.debounceMs).toBe(10)
    expect(config.realtime.stabilityThresholdMs).toBe(80)
    expect(config.schedule.intervalMs).toBe(60_000)
    expect(configureMock).toHaveBeenCalledWith(config.realtime)
    expect(useGovernanceStore.getState().initialized).toBe(true)
  })

  it('updateConfig 持久化归一化结果并同步 SLA 预算 / 主进程参数', async () => {
    await useGovernanceStore.getState().init()
    useGovernanceStore.getState().updateConfig({
      realtime: { latencyBudgetMs: 50, debounceMs: 5 },
      retention: { auditLogDays: 3 },
    })
    const config = useGovernanceStore.getState().config
    expect(config.realtime.latencyBudgetMs).toBe(50)
    expect(config.retention.auditLogDays).toBe(3)
    expect(syncMonitor.getBudget()).toBe(50)
    const raw = JSON.parse(localStorage.getItem(GOVERNANCE_CONFIG_STORAGE_KEY) as string)
    expect(raw.retention.auditLogDays).toBe(3)
  })

  it('runCleanup 委托引擎并刷新日志', async () => {
    const entry = makeEntry()
    engineMock.runCleanup.mockResolvedValue({ report: reportFrom(entry), entry })
    await useGovernanceStore.getState().init()
    const report = await useGovernanceStore.getState().runCleanup('manual')
    expect(report?.counts.removedSongs).toBe(2)
    expect(engineMock.runCleanup).toHaveBeenCalledTimes(1)
    expect(useGovernanceStore.getState().lastReport?.id).toBe('log-1')
    expect(auditMock.list).toHaveBeenCalled()
  })

  it('清理运行中重入直接返回 null（避免并发写）', async () => {
    const resolvers: Array<(value: unknown) => void> = []
    engineMock.runCleanup.mockImplementation(
      () => new Promise((resolve) => { resolvers.push(resolve) }),
    )
    await useGovernanceStore.getState().init()
    const first = useGovernanceStore.getState().runCleanup('manual')
    const second = useGovernanceStore.getState().runCleanup('manual')
    await expect(second).resolves.toBeNull()
    const entry = makeEntry()
    resolvers[0]?.({ report: reportFrom(entry), entry })
    await first
  })

  it('变更触发：配置关闭时不执行；冷却窗口内合并', async () => {
    const entry = makeEntry()
    engineMock.runCleanup.mockResolvedValue({ report: reportFrom(entry), entry })
    await useGovernanceStore.getState().init()

    useGovernanceStore.getState().updateConfig({ realtime: { onFsChangeCleanup: false } })
    useGovernanceStore.getState().handleTrigger('fs-change')
    await Promise.resolve()
    expect(engineMock.runCleanup).not.toHaveBeenCalled()

    useGovernanceStore.getState().updateConfig({
      realtime: { onFsChangeCleanup: true },
      schedule: { changeCooldownMs: 60_000 },
    })
    useGovernanceStore.getState().handleTrigger('fs-change')
    await Promise.resolve()
    expect(engineMock.runCleanup).toHaveBeenCalledTimes(1)
    // 刚执行过，冷却窗口内再次触发被合并
    useGovernanceStore.getState().handleTrigger('mutation')
    await Promise.resolve()
    expect(engineMock.runCleanup).toHaveBeenCalledTimes(1)
  })

  it('rollback 委托审计服务并传入快照恢复函数', async () => {
    await useGovernanceStore.getState().init()
    const ok = await useGovernanceStore.getState().rollback('log-1')
    expect(ok).toBe(true)
    expect(auditMock.applyRollback).toHaveBeenCalledTimes(1)
    expect(hostMock.restoreFromCleanupLog).toHaveBeenCalled()
  })
})
