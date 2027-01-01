/**
 * mpv 音频片段导出（主进程）
 *
 * 用途：歌词金句短视频需要原声片段。原先走 `fs:read-audio-file` + 渲染层
 * `decodeAudioData`，受限于 Chromium 解码器（WMA / APE / DSD / DFF / MKA 等
 * 直接无声）且要整文件读入内存（长 FLAC 512MB 上限）。
 *
 * 改为由随包 mpv 直接解码「起点之后 duration 秒」并重采样为 48kHz 立体声
 * 16bit PCM WAV 写入临时文件，读回字节后即删临时文件。调用方（渲染层）
 * 用 parsePcmWav 解析后构造 AudioBuffer，不再依赖 decodeAudioData。
 *
 * 参数要点：
 * - `--untimed`：不按实时速度播放，导出 10 秒音频只需几十到几百毫秒
 * - `--hr-seek=yes`：精确定位到金句起点
 * - `--start` / `--length`：只解码所需片段，长文件内存与耗时与原曲长度无关
 * - `--audio-samplerate=48000 --audio-format=s16 --audio-channels=stereo`：
 *   统一输出规格（DSD 352.8kHz 等高采样率也压到 48k，避免大内存）
 */

import { spawn as nodeSpawn } from 'child_process'
import type { ChildProcess } from 'child_process'
import { existsSync } from 'fs'
import { readFile, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { randomBytes } from 'crypto'
import { resolveMpvBinary } from './MpvController'

/** 输出固定规格 */
export const EXTRACT_SAMPLE_RATE = 48_000
export const EXTRACT_CHANNELS = 2
/** 片段时长上限（秒）：防止调用方传入超大值把内存撑爆 */
export const EXTRACT_MAX_DURATION_SEC = 30
/** 输出 WAV 字节上限：30s * 48kHz * 2ch * 2byte ≈ 5.8MB，留出余量 */
export const EXTRACT_MAX_OUTPUT_BYTES = 16 * 1024 * 1024

export interface MpvAudioExtractOptions {
  /** 起始秒（0 起） */
  startSec: number
  /** 时长秒（>0，上限 EXTRACT_MAX_DURATION_SEC） */
  durationSec: number
  /** 指定 mpv 二进制路径（默认 resolveMpvBinary()） */
  binaryPath?: string
  /** 超时毫秒（默认 20000） */
  timeoutMs?: number
  /** 临时文件目录（默认 os.tmpdir()；单测注入） */
  tmpDir?: string
}

export interface MpvAudioExtractDeps {
  spawn?: typeof nodeSpawn
  exists?: (filePath: string) => boolean
}

/** 构造 mpv 参数（纯函数，单测直接断言） */
export function buildMpvExtractArgs(
  filePath: string,
  outFile: string,
  startSec: number,
  durationSec: number,
): string[] {
  return [
    '--no-config',
    '--no-video',
    '--vo=null',
    '--ao=pcm',
    `--ao-pcm-file=${outFile}`,
    '--ao-pcm-waveheader=yes',
    '--untimed',
    '--hr-seek=yes',
    '--audio-display=no',
    '--audio-file-auto=no',
    '--sub-auto=no',
    '--ytdl=no',
    '--load-scripts=no',
    `--start=${startSec}`,
    `--length=${durationSec}`,
    `--audio-samplerate=${EXTRACT_SAMPLE_RATE}`,
    '--audio-format=s16',
    `--audio-channels=${EXTRACT_CHANNELS === 2 ? 'stereo' : String(EXTRACT_CHANNELS)}`,
    '--',
    filePath,
  ]
}

/** 规范化入参：非法返回 null */
export function normalizeExtractRange(
  startSec: number,
  durationSec: number,
): { startSec: number; durationSec: number } | null {
  if (!Number.isFinite(startSec) || !Number.isFinite(durationSec)) return null
  if (startSec < 0 || durationSec <= 0) return null
  const dur = Math.min(durationSec, EXTRACT_MAX_DURATION_SEC)
  return { startSec: Math.round(startSec * 1000) / 1000, durationSec: Math.round(dur * 1000) / 1000 }
}

/** 临时输出文件名（不可预测，避免并发导出互相覆盖） */
function tempOutPath(dir: string): string {
  return join(dir, `musicplayer-lyric-${process.pid}-${randomBytes(6).toString('hex')}.wav`)
}

/** 等待子进程退出并清理定时器 */
function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (ok: boolean): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(ok)
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        // 进程已退出：忽略
      }
      finish(false)
    }, timeoutMs)
    child.on('error', () => finish(false))
    child.on('close', (code) => finish(code === 0))
  })
}

/**
 * 用 mpv 导出音频片段为 PCM WAV 字节。
 * 失败（mpv 缺失 / 参数非法 / 超时 / 无输出 / 超过大小上限）一律返回 null，不抛异常。
 */
export async function extractAudioSegmentWithMpv(
  filePath: string,
  options: MpvAudioExtractOptions,
  deps: MpvAudioExtractDeps = {},
): Promise<ArrayBuffer | null> {
  if (typeof filePath !== 'string' || filePath === '') return null
  const range = normalizeExtractRange(options.startSec, options.durationSec)
  if (!range) return null

  const binary = options.binaryPath ?? resolveMpvBinary()
  const exists = deps.exists ?? existsSync
  if (!exists(binary)) return null

  const spawnFn = deps.spawn ?? nodeSpawn
  const outFile = tempOutPath(options.tmpDir ?? tmpdir())
  const args = buildMpvExtractArgs(filePath, outFile, range.startSec, range.durationSec)
  const timeoutMs = options.timeoutMs ?? 20_000

  try {
    let child: ChildProcess
    try {
      child = spawnFn(binary, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'] })
    } catch {
      return null
    }
    const ok = await waitForExit(child, timeoutMs)
    if (!ok) return null
    let buf: Buffer
    try {
      buf = await readFile(outFile)
    } catch {
      return null
    }
    if (buf.length < 44 || buf.length > EXTRACT_MAX_OUTPUT_BYTES) return null
    // 复制出独立 ArrayBuffer（buf.buffer 可能是更大池化内存的子视图）
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
  } finally {
    await rm(outFile, { force: true }).catch(() => {})
  }
}
