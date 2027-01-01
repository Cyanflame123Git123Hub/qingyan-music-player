/**
 * 目录音频扫描（主进程侧纯遍历实现）
 *
 * 从 IPC 处理器中提取出来，便于压力 / 稳定性测试直接驱动真实文件系统：
 * - 迭代式遍历（显式栈）：深层目录 / 网络盘不会触发调用栈溢出；
 * - 每 N 个音频文件让出一次事件循环：长扫描不阻塞主进程消息泵；
 * - 节流推送心跳：深层 / 多级目录遍历期间界面也能看到「已访问目录 / 已发现音频 / 当前目录」；
 * - 单目录读取失败（权限不足、被删除、网络盘断连）只跳过该目录，不中断整次扫描。
 */

import { promises as fsPromises } from 'fs'
import { join } from 'path'
import type { Dirent } from 'fs'
import { isExcludedDirName } from '../shared/scanPolicy'
import { AUDIO_EXT_SET, isAudioFile, isCueFile } from '../shared/audio-formats'

/** 音频扩展名白名单（复用单一真源的只读集合，不再维护第二份副本） */
export const AUDIO_EXTS: ReadonlySet<string> = AUDIO_EXT_SET

/** 默认心跳间隔：过密会灌爆 IPC，过疏界面看起来像卡住 */
const DEFAULT_PROGRESS_INTERVAL_MS = 200

/** 默认让出事件循环的文件粒度 */
const DEFAULT_YIELD_EVERY = 200

/** 遍历心跳负载（与 preload 的 fs:scan-audio-progress 通道同形） */
export interface ScanProgressPayload {
  files: number
  dirs: number
  /** 命中系统 / 程序目录排除规则而未遍历的目录数 */
  skippedDirs: number
  /** 读取失败（权限 / 断连 / 已删除）被跳过的目录数 */
  failedDirs: number
  /** 已忽略的非音频文件数（封面 / 歌词 / 文档等） */
  skippedFiles: number
  currentDir: string
}

/** 取消信号（渲染层「取消扫描」经 IPC 置位，遍历在每个让出点检查） */
export interface ScanCancelSignal {
  cancelled: boolean
}

export interface ScanAudioOptions {
  /** 心跳回调（已按 progressIntervalMs 节流；收尾一定会强制回调一次） */
  onProgress?: (payload: ScanProgressPayload) => void
  /** 取消信号：置 cancelled=true 后遍历在下一个检查点收尾返回（已发现的结果保留） */
  signal?: ScanCancelSignal
  /** 心跳节流间隔（毫秒） */
  progressIntervalMs?: number
  /** 每发现多少个音频文件让出一次事件循环 */
  yieldEvery?: number
  /** 依赖注入（测试用）：目录读取 */
  readdir?: (dir: string) => Promise<Dirent[]>
  /** 依赖注入（测试用）：根目录归一化 */
  realpath?: (dir: string) => Promise<string>
  /** 依赖注入（测试用）：时钟 */
  now?: () => number
  /** 依赖注入（测试用）：让出事件循环 */
  yieldToEventLoop?: () => Promise<void>
}

/** 单次扫描最多保留的错误详情条数：网络盘断连可能涉及上万目录，避免 IPC 载荷爆掉 */
const MAX_SCAN_ERRORS = 50

/** 目录读取失败详情：给出「哪一层目录」+「系统错误码」，便于用户定位少扫的原因 */
export interface ScanDirError {
  /** 读取失败的目录绝对路径 */
  path: string
  /** 系统错误码（ENOENT / EACCES / EPERM / ENOTCONN / UNKNOWN） */
  code: string
  /** 原始错误信息（诊断用，不直接展示给用户） */
  message: string
}

export interface ScanAudioResult {
  /** 发现的音频文件绝对路径（顺序为遍历顺序，调用方不应依赖排序） */
  files: string[]
  /** 发现的 CUE 分轨索引文件绝对路径（由渲染层展开为虚拟曲目） */
  cues?: string[]
  /** 实际访问的目录数（含读取失败的目录） */
  dirs: number
  /** 读取失败被跳过的目录数（权限 / 已删除 / 断连） */
  failedDirs: number
  /** 命中系统 / 程序目录排除规则而未被遍历的目录数 */
  skippedDirs: number
  /** 已忽略的非音频文件数（封面 / 歌词 / 文档等，说明「只收音频」生效） */
  skippedFiles: number
  /** 读取失败的目录详情（最多 MAX_SCAN_ERRORS 条，按发现顺序） */
  errors: ScanDirError[]
  /** 错误详情是否被截断（errors 已达上限，failedDirs 仍是全量计数） */
  errorsTruncated: boolean
  /**
   * 结果是否完整：未取消且没有任何目录读取失败。
   * false 表示「结果可用但可能有遗漏」，调用方应提示用户而不是当作全量结果。
   */
  complete: boolean
  /** 是否因用户取消而提前结束（此时 files 为已发现的部分结果） */
  cancelled: boolean
  /** 遍历耗时（毫秒），用于压力测试与日志 */
  durationMs: number
}

/**
 * 遍历 root 下所有音频文件。
 *
 * 根目录先经 realpath 归一（与 path-auth / chokidar 监控根同源），
 * 保证「扫描入库」与「watcher 新增」得到同一条路径、同一个歌曲 id。
 */
export async function scanAudioFiles(
  root: string,
  options: ScanAudioOptions = {},
): Promise<ScanAudioResult> {
  const startedAt = Date.now()
  const progressIntervalMs = options.progressIntervalMs ?? DEFAULT_PROGRESS_INTERVAL_MS
  const yieldEvery = Math.max(1, options.yieldEvery ?? DEFAULT_YIELD_EVERY)
  const readdir = options.readdir
    ?? ((dir: string) => fsPromises.readdir(dir, { withFileTypes: true }))
  const realpath = options.realpath ?? ((dir: string) => fsPromises.realpath(dir))
  const now = options.now ?? (() => Date.now())
  const yieldToEventLoop = options.yieldToEventLoop
    ?? (() => new Promise<void>((resolve) => setImmediate(resolve)))

  const files: string[] = []
  const cues: string[] = []
  const errors: ScanDirError[] = []
  let errorsTruncated = false
  let dirs = 0
  let failedDirs = 0
  let skippedDirs = 0
  let skippedFiles = 0
  let sinceYield = 0
  let lastProgressAt = 0
  const isCancelled = (): boolean => options.signal?.cancelled === true

  const emitProgress = (dir: string, force = false): void => {
    if (!options.onProgress) return
    const at = now()
    if (!force && at - lastProgressAt < progressIntervalMs) return
    lastProgressAt = at
    options.onProgress({ files: files.length, dirs, skippedDirs, failedDirs, skippedFiles, currentDir: dir })
  }

  const canonicalRoot = await realpath(root).catch(() => root)

  // 显式栈替代递归：目录嵌套很深或存在链接环时不占用调用栈
  const dirStack: string[] = [canonicalRoot]
  while (dirStack.length > 0) {
    // 取消检查点：每个目录边界检查一次，大目录树也能在毫秒级响应取消
    if (isCancelled()) break
    const dir = dirStack.pop()!
    dirs++
    let entries: Dirent[]
    try {
      entries = await readdir(dir)
    } catch (e) {
      // 单个目录不可读（权限 / 断连 / 已被删除）不应毁掉整次扫描，
      // 但必须记下「哪一层、什么错误」：否则用户只看到「少扫了几首」却无从下手
      failedDirs++
      if (errors.length < MAX_SCAN_ERRORS) {
        const nodeErr = e as NodeJS.ErrnoException
        errors.push({
          path: dir,
          code: typeof nodeErr?.code === 'string' && nodeErr.code !== '' ? nodeErr.code : 'UNKNOWN',
          message: typeof nodeErr?.message === 'string' ? nodeErr.message : String(e),
        })
      } else {
        errorsTruncated = true
      }
      continue
    }
    // 目录级心跳：空目录树上也能看到遍历在推进
    emitProgress(dir)
    for (const entry of entries) {
      const fullPath = join(dir, entry.name)
      if (entry.isDirectory()) {
        // 系统 / 程序 / 回收站等目录直接跳过：误加整个磁盘时也不至于遍历全盘
        if (isExcludedDirName(entry.name)) skippedDirs++
        else dirStack.push(fullPath)
      } else if (entry.isFile()) {
        if (isAudioFile(fullPath)) files.push(fullPath)
        // CUE 分轨索引单独收集（不当作音频，避免跳过计数把用户期望的 cue 当无用文件）
        else if (isCueFile(fullPath)) cues.push(fullPath)
        // 只有白名单音频格式进入结果；封面 / 歌词 / 文档等一律忽略并计数
        else skippedFiles++
      }
      // 所有目录项（含非音频文件 / 目录）都计入让出粒度：
      // 海量封面、歌词或空目录同样需要让出事件循环，否则主进程消息泵被占满，
      // 心跳与取消信号都来不及处理（用户表现为「扫描卡住」）。
      sinceYield++
      if (sinceYield >= yieldEvery) {
        sinceYield = 0
        await yieldToEventLoop()
        // 让出后立刻检查取消：大目录里每 yieldEvery 个目录项就有一次响应机会
        if (isCancelled()) break
      }
    }
  }

  const cancelled = isCancelled()
  // 收尾必报：保证渲染层拿到最终「发现 N 首」再结束遍历态
  emitProgress(canonicalRoot, true)

  return {
    files,
    cues,
    dirs,
    failedDirs,
    skippedDirs,
    skippedFiles,
    errors,
    errorsTruncated,
    complete: !cancelled && failedDirs === 0,
    cancelled,
    durationMs: Date.now() - startedAt,
  }
}
