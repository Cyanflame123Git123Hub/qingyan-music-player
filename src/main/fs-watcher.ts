/**
 * 主进程文件系统监控（chokidar）
 *
 * 监控已授权的曲库目录与系统音乐目录，在音频文件发生新增/删除/变更时
 * 通过 `fs:changed` 通道广播到所有渲染窗口，驱动音乐库增量更新。
 *
 * 设计要点：
 * - 仅监控"持久授权目录 + 系统音乐目录"，避免监控用户未授权的目录
 * - `ignoreInitial: true`：启动时不回放历史事件（库已在 IndexedDB 中）
 * - `awaitWriteFinish`：写入防抖，避免捕获到中间态文件
 * - 事件去抖聚合：200ms 内的事件合并为一次广播，防止高频 IPC
 * - 授权目录变更时调用 refreshFsWatcher 重建 watcher
 */

import { watch } from 'chokidar'
import type { FSWatcher } from 'chokidar'
import { extname } from 'path'
import { existsSync } from 'fs'
import { BrowserWindow } from 'electron'
import { getWatchableRoots, isPathInAllowedRoot } from './path-auth'
import { log, err, safeSend } from './runtime'
import { getRealtimeConfig } from './realtime-config'

/** 音频文件扩展名白名单（与 fs:scan-audio-files 通道保持一致） */
const AUDIO_EXTS = new Set([
  '.mp3', '.flac', '.wav', '.ogg',
  '.m4a', '.aac', '.wma', '.opus',
])

/** 单次 fs:changed 事件载荷 */
export interface FsChangedPayload {
  /** 新增音频文件路径（已过滤扩展名） */
  added: string[]
  /** 删除的文件/目录路径 */
  removed: string[]
  /** 内容变更的文件路径（同文件 change 事件） */
  changed: string[]
  /** 最早事件被检测到的时间（epoch ms），用于渲染侧端到端 100ms 度量 */
  detectedAt: number
  /** 本次广播时间（epoch ms） */
  emittedAt: number
}

type FsChangeType = 'add' | 'addDir' | 'change' | 'unlink' | 'unlinkDir'

/** 当前活跃 watcher 实例（null = 未启用） */
let watcher: FSWatcher | null = null
/** 去抖定时器 */
let debounceTimer: ReturnType<typeof setTimeout> | null = null
/**
 * 聚合缓冲：key = 文件路径，value = 该文件在窗口内收到的事件类型集合。
 * 同一文件多次事件取"最终态"：unlink 优先于 change/add（原子写场景
 * unlink→add 会合并为"无变化"；unlink 单独则记为删除）。
 */
let pendingEvents: Map<string, Set<FsChangeType>> = new Map()
/** 每个路径最早事件时间，用于度量采集侧延迟 */
let pendingFirstEventAt = new Map<string, number>()

function isAudioFile(filePath: string): boolean {
  return AUDIO_EXTS.has(extname(filePath).toLowerCase())
}

/** 判断路径是否在监控白名单内（防止 chokidar 漏报事件越权） */
function isWatchable(filePath: string): boolean {
  return isPathInAllowedRoot(filePath)
}

/**
 * 处理单条 chokidar 事件，写入聚合缓冲。
 *
 * chokidar 同一文件可能连续触发 change + unlink + add（原子写场景），
 * 此处只记录"最终态"：
 * - unlink/unlinkDir → 标记删除
 * - change            → 标记变更
 * - add               → 标记新增
 * 同文件多次事件后以"最后收到的事件"为准：删除优先于变更/新增。
 */
function bufferEvent(type: FsChangeType, filePath: string): void {
  if (!isWatchable(filePath)) return
  // 仅关心音频文件（add/unlink）或目录变更（addDir/unlinkDir 影响文件可见性）
  if ((type === 'add' || type === 'unlink') && !isAudioFile(filePath)) return

  const set = pendingEvents.get(filePath)
  if (set) {
    set.add(type)
  } else {
    pendingEvents.set(filePath, new Set<FsChangeType>([type]))
    pendingFirstEventAt.set(filePath, Date.now())
  }
}

/** 将聚合缓冲转为 FsChangedPayload 并广播 */
function flushPendingEvents(): void {
  if (pendingEvents.size === 0) return

  const payload: FsChangedPayload = {
    added: [],
    removed: [],
    changed: [],
    detectedAt: 0,
    emittedAt: 0,
  }
  for (const [filePath, types] of pendingEvents) {
    if (!isWatchable(filePath)) continue
    // 删除优先：窗口内出现过 unlink/unlinkDir 即视为"已删除"
    if (types.has('unlink') || types.has('unlinkDir')) {
      payload.removed.push(filePath)
    } else if (types.has('change')) {
      payload.changed.push(filePath)
    } else if (types.has('add')) {
      // addDir 单独出现表示新目录（含音频文件），按"新增目录"处理
      payload.added.push(filePath)
    }
  }
  const emittedAt = Date.now()
  let detectedAt = emittedAt
  for (const firstAt of pendingFirstEventAt.values()) {
    if (firstAt > 0 && firstAt < detectedAt) detectedAt = firstAt
  }
  payload.detectedAt = detectedAt
  payload.emittedAt = emittedAt
  pendingEvents = new Map()
  pendingFirstEventAt = new Map()

  // 全空载荷不广播（避免无意义 IPC）
  if (
    payload.added.length === 0 &&
    payload.removed.length === 0 &&
    payload.changed.length === 0
  ) return

  const config = getRealtimeConfig()
  const batch: FsChangedPayload = {
    added: payload.added.slice(0, config.maxBatch),
    removed: payload.removed.slice(0, config.maxBatch),
    changed: payload.changed.slice(0, config.maxBatch),
    detectedAt: payload.detectedAt,
    emittedAt: payload.emittedAt,
  }
  log(
    `[FsWatcher] flush: +${batch.added.length} ~${batch.changed.length} -${batch.removed.length}`
  )
  for (const win of BrowserWindow.getAllWindows()) {
    safeSend(win.webContents, 'fs:changed', batch)
  }
}

/** 启动去抖定时器（幂等）：窗口长度来自可配置实时参数 */
function scheduleFlush(): void {
  if (debounceTimer) return
  const { debounceMs } = getRealtimeConfig()
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    flushPendingEvents()
  }, Math.max(0, debounceMs))
}

/**
 * 启动 chokidar 监控。幂等：重复调用会先关闭旧 watcher 再启动。
 * 监控目标由 getWatchableRoots() 决定（持久授权目录 + 系统音乐目录）。
 */
export function startFsWatcher(): void {
  stopFsWatcher()
  const config = getRealtimeConfig()
  if (!config.enabled) {
    log('[FsWatcher] disabled by realtime config')
    return
  }
  const roots = getWatchableRoots().filter((r) => {
    if (!r) return false
    try {
      return existsSync(r)
    } catch {
      return false
    }
  })
  if (roots.length === 0) {
    log('[FsWatcher] no watchable roots, skip')
    return
  }

  log(`[FsWatcher] watching ${roots.length} root(s): ${roots.join(', ')}`)
  try {
    watcher = watch(roots, {
      // 启动时不回放历史事件：库已在 IndexedDB 中，回放只会造成大量无谓增量
      ignoreInitial: true,
      // 写入完成判定：阈值来自可配置实时参数，与事件去抖共同受 90ms 采集预算约束
      awaitWriteFinish: {
        stabilityThreshold: config.stabilityThresholdMs,
        pollInterval: config.pollIntervalMs,
      },
      // 忽略系统隐藏文件与常见临时文件，减少噪音
      ignored: [
        /^\./,
        /~$/,
        /\.tmp$/,
        /\.part$/,
        /(^|[/\\])\$/,
      ],
    })

    watcher.on('add', (p) => {
      bufferEvent('add', p)
      scheduleFlush()
    })
    watcher.on('unlink', (p) => {
      bufferEvent('unlink', p)
      scheduleFlush()
    })
    watcher.on('addDir', (p) => {
      bufferEvent('addDir', p)
      scheduleFlush()
    })
    watcher.on('unlinkDir', (p) => {
      bufferEvent('unlinkDir', p)
      scheduleFlush()
    })
    watcher.on('change', (p) => {
      bufferEvent('change', p)
      scheduleFlush()
    })
    watcher.on('error', (error) => {
      err(`[FsWatcher] error: ${error instanceof Error ? error.message : String(error)}`)
    })
    watcher.on('ready', () => {
      log('[FsWatcher] ready')
    })
  } catch (e) {
    err(`[FsWatcher] failed to start: ${e}`)
    watcher = null
  }
}

/** 停止 chokidar 监控（幂等，重复调用安全） */
export function stopFsWatcher(): void {
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  pendingEvents = new Map()
  pendingFirstEventAt = new Map()
  if (watcher) {
    try {
      void watcher.close()
    } catch {
      // 忽略 close 异常
    }
    watcher = null
  }
}

/**
 * 授权目录变更后调用：重建 watcher 以纳入新授权的目录。
 * 在 ipc.ts 的 fs:authorize-directory 处理后触发。
 */
export function refreshFsWatcher(): void {
  if (!watcher) {
    startFsWatcher()
    return
  }
  stopFsWatcher()
  startFsWatcher()
}

/** 当前 watcher 是否处于活跃状态 */
export function isFsWatcherActive(): boolean {
  return watcher !== null
}
