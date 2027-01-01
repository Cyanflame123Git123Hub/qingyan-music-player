/**
 * mpv 时长探测（主进程）
 *
 * 兜底链路：曲库补时长时先走 <audio>（Chromium 解码器）与纯头部估算，
 * 仍取不到时长的格式（WMA / APE / DSF / DFF / MKA / ALAC 等 Chromium 无法解的容器）
 * 交给随包 mpv 实际解复用读取 duration。
 *
 * 实现：对每个文件启动一次短命 mpv（`--length=0.001` 播放约 1ms 后退出），
 * 由 `--term-playing-msg` 打印 `${=duration}` 原始秒数，正则取标记行。
 * 不走常驻播放实例：探测与播放互不干扰，坏文件超时直接 kill。
 */

import { spawn as nodeSpawn } from 'child_process'
import type { ChildProcess } from 'child_process'
import { existsSync } from 'fs'
import { resolveMpvBinary } from './MpvController'
import type { MpvDurationCache } from './duration-cache'

/** 时长输出标记前缀（避免与 mpv 普通日志混淆） */
export const MPV_DURATION_MARK = '__MUSICPLAYER_DURATION__='

/** 探测参数：无配置、无视频、空输出，只让 mpv 解复用并打印 duration 后立刻退出 */
const BASE_ARGS = [
  '--no-config',
  '--no-video',
  '--vo=null',
  '--ao=null',
  '--length=0.001',
  '--audio-file-auto=no',
  '--sub-auto=no',
  '--ytdl=no',
  '--load-scripts=no',
]

export interface MpvDurationProbeOptions {
  /** 指定 mpv 二进制路径（默认 resolveMpvBinary()） */
  binaryPath?: string
  /** 并发进程数（1–8，默认 4） */
  concurrency?: number
  /** 单文件超时（毫秒，默认 6000） */
  timeoutMs?: number
  /**
   * 时长缓存（path + mtime 键控）：命中直接返回，未命中的文件才启动 mpv，
   * 探测成功后写回并持久化。跨扫描 / 跨重启避免重复 spawn。
   */
  cache?: MpvDurationCache
}

/** 依赖注入（单测替换 spawn / exists） */
export interface MpvDurationProbeDeps {
  spawn?: typeof nodeSpawn
  exists?: (filePath: string) => boolean
}

/** 从 mpv 标准输出里解析时长标记行；无标记或非正数返回 null */
export function parseMpvDurationOutput(output: string): number | null {
  const line = output.split(/\r?\n/).find((l) => l.startsWith(MPV_DURATION_MARK))
  if (!line) return null
  const value = Number(line.slice(MPV_DURATION_MARK.length).trim())
  return Number.isFinite(value) && value > 0 ? value : null
}

/** 探测单个文件时长；失败 / 超时返回 null，不抛异常 */
function probeOne(
  binary: string,
  filePath: string,
  spawnFn: typeof nodeSpawn,
  timeoutMs: number,
): Promise<number | null> {
  return new Promise((resolve) => {
    let child: ChildProcess
    try {
      child = spawnFn(
        binary,
        [...BASE_ARGS, `--term-playing-msg=${MPV_DURATION_MARK}\${=duration}`, '--', filePath],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
      )
    } catch {
      resolve(null)
      return
    }

    let output = ''
    let settled = false
    const finish = (value: number | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        // 进程已退出：忽略
      }
      finish(null)
    }, timeoutMs)

    child.stdout?.on('data', (chunk: Buffer | string) => {
      if (output.length < 64 * 1024) output += String(chunk)
    })
    child.on('error', () => finish(null))
    child.on('close', () => finish(parseMpvDurationOutput(output)))
  })
}

/**
 * 批量用 mpv 读取时长。提供 cache 时先查缓存（path+mtime 键控），
 * 只为未命中文件启动短命 mpv，成功结果写回缓存并持久化。
 * @returns Record<原路径, 秒>；读不到的路径不收录
 */
export async function probeDurationsWithMpv(
  paths: string[],
  options: MpvDurationProbeOptions = {},
  deps: MpvDurationProbeDeps = {},
): Promise<Record<string, number>> {
  const result: Record<string, number> = {}
  if (paths.length === 0) return result

  // 缓存查询：命中直接并入结果，只为未命中文件启动 mpv
  let pending = paths
  const missMtimes = new Map<string, number | null>()
  if (options.cache) {
    try {
      const lookup = await options.cache.lookup(paths)
      Object.assign(result, lookup.hits)
      pending = lookup.misses.map((m) => m.path)
      for (const m of lookup.misses) missMtimes.set(m.path, m.mtimeMs)
    } catch {
      // 缓存查询失败不影响探测主链路：全部视为未命中
      pending = paths
      missMtimes.clear()
    }
  }
  if (pending.length === 0) return result

  const binary = options.binaryPath ?? resolveMpvBinary()
  const exists = deps.exists ?? existsSync
  // 二进制缺失（未随包 / 未安装）时整体放弃，避免每个文件触发一次 spawn 错误
  if (!exists(binary)) return result

  const spawnFn = deps.spawn ?? nodeSpawn
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 4, 8))
  const timeoutMs = options.timeoutMs ?? 6000

  let head = 0
  const worker = async (): Promise<void> => {
    while (head < pending.length) {
      const path = pending[head++]
      const duration = await probeOne(binary, path, spawnFn, timeoutMs)
      if (duration !== null) {
        result[path] = duration
        options.cache?.store(path, missMtimes.get(path) ?? null, duration)
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, pending.length) }, () => worker()),
  )
  if (options.cache) await options.cache.flush().catch(() => {})
  return result
}
