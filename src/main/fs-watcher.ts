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
import { basename, parse, resolve, sep } from 'path'
import { existsSync } from 'fs'
import { BrowserWindow } from 'electron'
import { getWatchableRoots, isPathInAllowedRoot } from './path-auth'
import { isExcludedDirName } from '../shared/scanPolicy'
import { isAudioFile } from '../shared/audio-formats'
import { log, err, safeSend } from './runtime'
import { getRealtimeConfig } from './realtime-config'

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

/** 归一化根路径作为比较键（Windows 大小写不敏感，避免 E:\ 与 e:\ 被当成两个根） */
function rootKey(p: string): string {
  const resolved = resolve(p)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/** 当前 watcher 正在监控的根（key = rootKey，value = 原始路径） */
let watchedRoots = new Map<string, string>()

/** 待纳入监控的新根（等待其首轮扫描结束后再 watch，避免重复遍历大目录） */
const deferredRoots = new Map<string, { raw: string; timer: ReturnType<typeof setTimeout> }>()

/** 新根等待扫描回报的上限：超时兜底纳入，防止扫描未发生（如导入文件授权）时永不监控 */
const DEFER_ADD_TIMEOUT_MS = 20_000

function deferRoot(key: string, raw: string): void {
  // R4：unref —— 本定时器是「新根等首轮扫描收尾后提前纳入监控」的优化路径，
  // 非关键：它挂着会让 Node 事件循环在 app.quit() 时无法清空（Playwright app.close()
  // 60s 等不到进程退出的根因之一）。unref 后它照常 20s 触发，但不再阻止进程退出。
  const timer = setTimeout(() => applyDeferredRoot(key), DEFER_ADD_TIMEOUT_MS)
  timer.unref?.()
  deferredRoots.set(key, { raw, timer })
}

function applyDeferredRoot(key: string): void {
  const entry = deferredRoots.get(key)
  if (!entry) return
  clearTimeout(entry.timer)
  deferredRoots.delete(key)
  if (!watcher) return
  try {
    watcher.add(entry.raw)
    watchedRoots.set(key, entry.raw)
    log(`[FsWatcher] add root after scan: ${entry.raw}`)
  } catch (e) {
    err(`[FsWatcher] add root failed ${entry.raw}: ${e}`)
  }
}

/** 清空待纳入监控的根（停止 / 重建 watcher 时调用） */
function clearDeferredRoots(): void {
  for (const entry of deferredRoots.values()) clearTimeout(entry.timer)
  deferredRoots.clear()
}

/** 判断路径是否在监控白名单内（防止 chokidar 漏报事件越权） */
function isWatchable(filePath: string): boolean {
  return isPathInAllowedRoot(filePath)
}

/**
 * 启动期延后监控的定时器（unref，不阻止进程退出）
 */
let startupTimer: ReturnType<typeof setTimeout> | null = null

/** 取消尚未触发的延后启动（退出 / 手动停止时调用） */
export function cancelFsWatcherStart(): void {
  if (startupTimer) {
    clearTimeout(startupTimer)
    startupTimer = null
  }
}

/**
 * 首帧后空闲启动 chokidar：避免 IPC 注册阶段同步递归遍历大目录拖慢软件启动。
 * 若用户在延迟期内主动添加曲库，refreshFsWatcher 会立即启动监控，不受此延迟影响。
 */
export function scheduleFsWatcherStart(delayMs = 1000): void {
  cancelFsWatcherStart()
  startupTimer = setTimeout(() => {
    startupTimer = null
    startFsWatcher()
  }, Math.max(0, delayMs))
  startupTimer.unref?.()
}

/** 路径段级剪枝：避免 chokidar 递归进入系统卷 / 程序目录触发 EPERM / EBUSY */
const EXCLUDED_WATCH_PATH =
  /(^|[/\\])(system volume information|\$recycle\.bin|\$windows\.~bt|\$windows\.~ws|recovery|perflogs|msocache|config\.msi|node_modules|\.git)([/\\]|$)/i

/**
 * 监控根预检：剔除整盘、系统卷、隐藏目录及含排除目录段的路径。
 * 历史授权根目录可能残留 `F:\` 等整盘值，若直接交给 chokidar 会递归撞上
 * `F:\System Volume Information` 并持续刷 EPERM 日志、拖慢启动。
 */
export function isSafeWatchRoot(root: string): boolean {
  if (!root) return false
  const abs = resolve(root)
  // 整盘根（E:\ 或 /）不监控：递归遍历会撞上 System Volume Information 等系统目录
  if (parse(abs).root === abs) return false
  const name = basename(abs)
  if (name.startsWith('.') || name.startsWith('$')) return false
  // 根名本身属于排除目录时不监控；中间路径段由 ignored 正则剪枝
  return !isExcludedDirName(name)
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
  // 超出 maxBatch 的事件不丢弃：放回缓冲下一轮继续广播。
  // 旧实现 slice 后直接清空缓冲，一次性拷贝 / 解压大量音频时超出部分永不入库，
  // 只能手动重扫；放回后每轮至少消费 maxBatch 条，必然收敛。
  const overflow: Array<[string, FsChangeType]> = [
    ...payload.added.slice(config.maxBatch).map((p): [string, FsChangeType] => [p, 'add']),
    ...payload.removed.slice(config.maxBatch).map((p): [string, FsChangeType] => [p, 'unlink']),
    ...payload.changed.slice(config.maxBatch).map((p): [string, FsChangeType] => [p, 'change']),
  ]
  if (overflow.length > 0) {
    for (const [p, type] of overflow) {
      pendingEvents.set(p, new Set<FsChangeType>([type]))
      pendingFirstEventAt.set(p, payload.detectedAt)
    }
    scheduleFlush()
  }
  log(
    `[FsWatcher] flush: +${batch.added.length} ~${batch.changed.length} -${batch.removed.length}` +
    (overflow.length > 0 ? ` (剩余 ${overflow.length} 条下一轮继续)` : '')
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
    if (!isSafeWatchRoot(r)) return false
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
  watchedRoots = new Map(roots.map((r) => [rootKey(r), r]))
  clearDeferredRoots()
  try {
    watcher = watch(roots, {
      // 启动时不回放历史事件：库已在 IndexedDB 中，回放只会造成大量无谓增量
      ignoreInitial: true,
      // 写入完成判定：阈值来自可配置实时参数，与事件去抖共同受 90ms 采集预算约束
      awaitWriteFinish: {
        stabilityThreshold: config.stabilityThresholdMs,
        pollInterval: config.pollIntervalMs,
      },
      // 忽略系统隐藏文件、系统卷路径段与常见临时文件，减少噪音与 EPERM
      ignored: [
        EXCLUDED_WATCH_PATH,
        /^\./,
        /~$/,
        /\.tmp$/,
        /\.part$/,
        /(^|[/\\])\$/,
        // 系统 / 程序目录不监控（与扫描共用同一套排除规则）
        (p: string) => isExcludedDirName(basename(p)),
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
  cancelFsWatcherStart()
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  pendingEvents = new Map()
  pendingFirstEventAt = new Map()
  watchedRoots = new Map()
  clearDeferredRoots()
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
 * 授权目录变更后调用：增量同步监控根，不再整库重建。
 *
 * 旧实现是 stop + start（对所有授权根重新 watch），每次「添加文件夹」都要把整个
 * 曲库目录树重新走一遍——添加大目录的瞬间与会话扫描叠加，主进程 CPU/磁盘被占满，
 * 表现为「新添加目录后卡顿」。
 *
 * 现在：已移除的根 unmatch，新根暂缓到「该目录扫描结束」再纳入监控
 * （扫描本身会把文件全部入库，chokidar 同步走一遍纯属重复 I/O）。
 * 若扫描迟迟未开始/未回报，DEFER_ADD_TIMEOUT_MS 后兜底加入。
 * 在 ipc.ts 的 fs:authorize-directory 处理后触发。
 */
export function refreshFsWatcher(): void {
  if (!watcher) {
    startFsWatcher()
    return
  }
  const desired = getWatchableRoots().filter((r) => {
    if (!isSafeWatchRoot(r)) return false
    try {
      return existsSync(r)
    } catch {
      return false
    }
  })
  const desiredKeys = new Set(desired.map(rootKey))

  // 已撤销授权 / 目录已不存在的根：取消监控
  for (const [key, raw] of [...watchedRoots]) {
    if (desiredKeys.has(key)) continue
    try {
      void watcher.unwatch(raw)
    } catch {
      // unwatch 失败不影响其余根
    }
    watchedRoots.delete(key)
  }

  // 新增授权的根：先登记为待纳入，等扫描结束再真正 watch
  for (const raw of desired) {
    const key = rootKey(raw)
    if (watchedRoots.has(key) || deferredRoots.has(key)) continue
    deferRoot(key, raw)
  }
}

/** 配置项变化（enabled / 防抖阈值）后调用：选项无法热更新，必须整库重建 */
export function restartFsWatcher(): void {
  stopFsWatcher()
  startFsWatcher()
}

/**
 * 某目录的扫描已结束：把等待纳入监控的根立即挂上。
 * 由 fs:scan-audio-files 处理器在遍历收尾时调用。
 */
export function notifyScanFinished(root: string): void {
  if (deferredRoots.size === 0) return
  const key = rootKey(root)
  if (deferredRoots.has(key)) {
    applyDeferredRoot(key)
    return
  }
  // 扫描的是根的父目录 / 子目录时同样视为该根已完成首轮入库
  for (const k of [...deferredRoots.keys()]) {
    if (key.startsWith(k + sep) || k.startsWith(key + sep)) applyDeferredRoot(k)
  }
}

/** 当前 watcher 是否处于活跃状态 */
export function isFsWatcherActive(): boolean {
  return watcher !== null
}
