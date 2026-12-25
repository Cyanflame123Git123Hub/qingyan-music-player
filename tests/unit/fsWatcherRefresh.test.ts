/**
 * chokidar 监控根增量同步测试
 *
 * 守护两个「添加大目录不再卡顿」的关键行为：
 * 1) 新增授权目录不整库重建 watcher（旧实现 stop+start 会把整个曲库重新 walk 一遍）；
 * 2) 新根先延后，等该目录首轮扫描结束（或 20s 兜底）再纳入监控，
 *    避免 chokidar 与扫描同时遍历同一个大目录。
 *
 * 根目录用真实临时目录（模块内用真实 fs.existsSync 过滤），
 * 仅 chokidar / path-auth / runtime / realtime-config / electron 做替身。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/** chokidar 替身：记录 watch / add / unwatch / close 调用 */
const watcherMock = vi.hoisted(() => {
  const instance = {
    on: vi.fn(),
    add: vi.fn(),
    unwatch: vi.fn(() => Promise.resolve()),
    close: vi.fn(() => Promise.resolve()),
  }
  instance.on.mockImplementation(() => instance)
  return {
    instance,
    watch: vi.fn((_paths: string[], _options?: Record<string, unknown>) => instance),
  }
})

/** 可变的授权根列表（供 getWatchableRoots 替身返回） */
const rootsState = vi.hoisted(() => ({ roots: [] as string[] }))

vi.mock('chokidar', () => ({ watch: watcherMock.watch }))
vi.mock('@main/path-auth', () => ({
  getWatchableRoots: () => rootsState.roots,
  isPathInAllowedRoot: () => true,
}))
vi.mock('@main/runtime', () => ({ log: vi.fn(), err: vi.fn(), safeSend: vi.fn() }))
vi.mock('@main/realtime-config', () => ({
  getRealtimeConfig: () => ({
    enabled: true,
    stabilityThresholdMs: 100,
    pollIntervalMs: 20,
    debounceMs: 50,
  }),
}))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

import {
  startFsWatcher,
  refreshFsWatcher,
  restartFsWatcher,
  notifyScanFinished,
  stopFsWatcher,
  isSafeWatchRoot,
  scheduleFsWatcherStart,
  cancelFsWatcherStart,
} from '@main/fs-watcher'

/** 本次测试创建的真实临时目录（作为可存在的监控根） */
let tempDir = ''
/** 根 A / 根 B（均为真实存在的目录） */
let rootA = ''
let rootB = ''

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'fswatch-'))
  rootA = join(tempDir, 'a')
  rootB = join(tempDir, 'b')
  mkdirSync(rootA)
  mkdirSync(rootB)

  watcherMock.watch.mockClear()
  watcherMock.instance.on.mockClear()
  watcherMock.instance.add.mockClear()
  watcherMock.instance.unwatch.mockClear()
  watcherMock.instance.close.mockClear()
  rootsState.roots = []
  stopFsWatcher()
})

afterEach(() => {
  stopFsWatcher()
  vi.useRealTimers()
  rmSync(tempDir, { recursive: true, force: true })
})

describe('chokidar 监控根增量同步', () => {
  it('启动时监控全部授权根', () => {
    rootsState.roots = [rootA, rootB]
    startFsWatcher()
    expect(watcherMock.watch).toHaveBeenCalledTimes(1)
    expect(watcherMock.watch.mock.calls[0][0]).toEqual([rootA, rootB])
  })

  it('新增授权根不整库重建，且先延后（等扫描结束再纳入）', () => {
    rootsState.roots = [rootA]
    startFsWatcher()
    watcherMock.watch.mockClear()

    rootsState.roots = [rootA, rootB]
    refreshFsWatcher()

    // 不重建：watch 未再调用、旧 watcher 未关闭
    expect(watcherMock.watch).not.toHaveBeenCalled()
    expect(watcherMock.instance.close).not.toHaveBeenCalled()
    // 延后：暂不 add，避免与扫描重复遍历新目录
    expect(watcherMock.instance.add).not.toHaveBeenCalled()
  })

  it('该目录扫描结束后立即纳入监控', () => {
    rootsState.roots = [rootA]
    startFsWatcher()
    rootsState.roots = [rootA, rootB]
    refreshFsWatcher()

    notifyScanFinished(rootB)
    expect(watcherMock.instance.add).toHaveBeenCalledTimes(1)
    expect(watcherMock.instance.add).toHaveBeenCalledWith(rootB)

    // 已纳入后再通知不会重复 add
    notifyScanFinished(rootB)
    expect(watcherMock.instance.add).toHaveBeenCalledTimes(1)
  })

  it('扫描的是新根的子目录时同样视为已完成首轮入库', () => {
    rootsState.roots = [rootA]
    startFsWatcher()
    rootsState.roots = [rootA, rootB]
    refreshFsWatcher()

    notifyScanFinished(join(rootB, 'album-1'))
    expect(watcherMock.instance.add).toHaveBeenCalledWith(rootB)
  })

  it('扫描迟迟未回报时 20s 兜底纳入监控', () => {
    vi.useFakeTimers()
    rootsState.roots = [rootA]
    startFsWatcher()
    rootsState.roots = [rootA, rootB]
    refreshFsWatcher()
    expect(watcherMock.instance.add).not.toHaveBeenCalled()

    vi.advanceTimersByTime(20_000)
    expect(watcherMock.instance.add).toHaveBeenCalledWith(rootB)
  })

  it('撤销授权根时取消监控，不重建 watcher', () => {
    rootsState.roots = [rootA, rootB]
    startFsWatcher()
    watcherMock.watch.mockClear()

    rootsState.roots = [rootA]
    refreshFsWatcher()

    expect(watcherMock.instance.unwatch).toHaveBeenCalledWith(rootB)
    expect(watcherMock.watch).not.toHaveBeenCalled()
  })

  it('配置变更仍整库重建（选项无法热更新）', () => {
    rootsState.roots = [rootA]
    startFsWatcher()
    watcherMock.watch.mockClear()

    restartFsWatcher()
    expect(watcherMock.instance.close).toHaveBeenCalled()
    expect(watcherMock.watch).toHaveBeenCalledTimes(1)
  })
})

describe('启动期延后监控与根预检', () => {
  it('延后启动在首帧后空闲触发一次，stopFsWatcher 可取消未触发的定时器', () => {
    vi.useFakeTimers()
    rootsState.roots = [rootA]
    scheduleFsWatcherStart(1000)
    expect(watcherMock.watch).not.toHaveBeenCalled()

    vi.advanceTimersByTime(999)
    expect(watcherMock.watch).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(watcherMock.watch).toHaveBeenCalledTimes(1)
    expect(watcherMock.watch.mock.calls[0][0]).toEqual([rootA])

    // 停止并取消后再推进时钟不重复启动
    stopFsWatcher()
    cancelFsWatcherStart()
    watcherMock.watch.mockClear()
    scheduleFsWatcherStart(1000)
    stopFsWatcher()
    vi.advanceTimersByTime(2000)
    expect(watcherMock.watch).not.toHaveBeenCalled()
  })

  it('整盘 / 系统卷 / 隐藏根目录被剔除，普通音乐目录放行', () => {
    const driveRoot = process.platform === 'win32' ? 'E:\\' : '/'
    expect(isSafeWatchRoot(driveRoot)).toBe(false)
    expect(isSafeWatchRoot(join(driveRoot, 'System Volume Information'))).toBe(false)
    expect(isSafeWatchRoot(join(tempDir, '$RECYCLE.BIN'))).toBe(false)
    expect(isSafeWatchRoot(join(tempDir, '.hidden'))).toBe(false)
    expect(isSafeWatchRoot(rootA)).toBe(true)
  })

  it('startFsWatcher 跳过不安全根，仅监控有效目录', () => {
    const driveRoot = process.platform === 'win32' ? 'E:\\' : '/'
    rootsState.roots = [driveRoot, join(driveRoot, 'System Volume Information'), rootA, rootB]
    startFsWatcher()
    expect(watcherMock.watch).toHaveBeenCalledTimes(1)
    expect(watcherMock.watch.mock.calls[0][0]).toEqual([rootA, rootB])
  })
})
