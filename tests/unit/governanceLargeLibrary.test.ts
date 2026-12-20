/**
 * 大库清理基准（真实计时）
 *
 * 与 `governanceScheduler.test.ts` 的假时钟测试互补：
 * 这里用 1 万首合成曲库 + `performance.now()` 真实计时，验证分片器在
 * 真实事件循环中仍能把主线程切片压在 50ms 附近，并记录实测峰值。
 *
 * 注意：Host 为内存替身，故不覆盖 IndexedDB IO 耗时；它验证的是
 * “检测 / 快照 / 规则编排”这些同步计算的切片纪律。
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { FileStatEntry, Song } from '@/types'
import { AuditLogService, MemoryAuditLogTable } from '@/services/governance/auditLog'
import { cloneDefaultConfig } from '@/services/governance/config'
import { runCleanup, type CleanupHost } from '@/services/governance/cleanupEngine'

const LIBRARY_SIZE = 10_000

/**
 * happy-dom 没有 Chromium 的 scheduler.yield，默认回落 setTimeout(0)，
 * 在测试进程里每次让出约 15ms；100 个切片会把 10 万级库的基准放大成数秒。
 * Electron 44 的 Chromium 支持 scheduler.yield，这里用 setImmediate 模拟其语义，
 * 使基准度量的是“检测/快照逻辑”，而不是测试宿主的定时器粒度。
 */
const originalScheduler = (globalThis as { scheduler?: unknown }).scheduler

beforeAll(() => {
  ;(globalThis as { scheduler?: unknown }).scheduler = {
    yield: () => new Promise<void>((resolve) => setImmediate(resolve)),
  }
})

afterAll(() => {
  ;(globalThis as { scheduler?: unknown }).scheduler = originalScheduler
})

function makeSongs(count: number): Song[] {
  const songs: Song[] = []
  const base = 1_700_000_000_000
  for (let i = 0; i < count; i++) {
    const id = `s${i}`
    songs.push({
      id,
      path: `/music/album-${i % 100}/track-${i}.mp3`,
      title: `Track ${i}`,
      artist: `Artist ${i % 50}`,
      album: `Album ${i % 100}`,
      duration: 120 + (i % 60),
      addedAt: base + i,
      updatedAt: base + i,
      version: 1,
    })
  }
  return songs
}

function createHost(
  songs: Song[],
  options: { missingEvery?: number } = {},
): { host: CleanupHost; removed: string[] } {
  const removed: string[] = []
  const missingEvery = options.missingEvery ?? 0
  const host: CleanupHost = {
    isLibraryReady: () => true,
    listSongs: async () => songs,
    listPlaylists: async () => [],
    statFiles: async (paths) => {
      const result = new Map<string, FileStatEntry>()
      for (const path of paths) {
        const match = /track-(\d+)\.mp3$/.exec(path)
        const index = match ? Number(match[1]) : -1
        const exists = !(missingEvery > 0 && index >= 0 && index % missingEvery === 0)
        result.set(path, { exists, mtimeMs: 1, size: 2, missing: !exists })
      }
      return result
    },
    removeSongs: async (ids) => {
      removed.push(...ids)
    },
    removePlaylistSongIds: async () => undefined,
    clearSongCovers: async () => {},
    readPlayStats: () => null,
    purgePlayStats: async () => {},
    readResume: () => null,
    clearResume: async () => {},
  }
  return { host, removed }
}

describe('大库清理基准（1 万首）', () => {
  it('全量检测无脏数据时，切片峰值接近 50ms 且无超预算切片', async () => {
    const songs = makeSongs(LIBRARY_SIZE)
    const { host } = createHost(songs)
    const audit = new AuditLogService(new MemoryAuditLogTable())
    const config = cloneDefaultConfig()

    const started = performance.now()
    const { report } = await runCleanup({
      config,
      trigger: 'scheduled',
      host,
      audit,
    })
    const elapsed = performance.now() - started

    expect(report.status).toBe('success')
    expect(report.counts.removedSongs).toBe(0)
    expect(report.overBudgetSlices).toBe(0)
    // 记录实测值，便于回归对比
    console.log(
      `[perf] 1 万首清理：duration=${elapsed.toFixed(1)}ms maxSlice=${report.maxSliceMs.toFixed(2)}ms overBudget=${report.overBudgetSlices}`,
    )
    // 允许 2ms 时钟/最后一条任务的粒度误差；超预算计数必须为 0
    expect(report.maxSliceMs).toBeLessThanOrEqual(52)
    expect(elapsed).toBeLessThan(5000)
  }, 30_000)

  it('1 万首中 1000 首失效：检出并批量删除，切片仍受控', async () => {
    const songs = makeSongs(LIBRARY_SIZE)
    const { host, removed } = createHost(songs, { missingEvery: 10 })
    const audit = new AuditLogService(new MemoryAuditLogTable())

    const { report } = await runCleanup({
      config: cloneDefaultConfig(),
      trigger: 'manual',
      host,
      audit,
    })

    expect(report.counts.removedSongs).toBe(1000)
    expect(removed).toHaveLength(1000)
    expect(report.maxSliceMs).toBeLessThanOrEqual(52)
    expect(report.overBudgetSlices).toBe(0)
  }, 30_000)
})
