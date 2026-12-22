/**
 * 实时频谱支路（E0.3）
 *
 * mpv 无公开实时 FFT 输出，故按需启用独立解码支路：
 * ffmpeg 解码同一文件为低采样率 mono PCM → 主进程按 30fps 做 256 点 FFT，
 * 输出与 Web Audio `getByteFrequencyData()` / `getByteTimeDomainData()` 同契约的帧：
 * - frequency: 128 字节（0~255）
 * - waveform: 256 字节（中心 128）
 *
 * 与主 mpv 实例通过 time-pos 对齐：偏差超过阈值时重启支路 seek 到当前位置。
 * 可视化关闭时 stop() 终止子进程与定时器，零常驻开销。
 *
 * 设计约束：本模块自包含、零本地 TS 依赖，便于纯逻辑单测与真机 Spike 脚本直接加载。
 */

import { spawn as nodeSpawn, type ChildProcess } from 'child_process'
import { existsSync } from 'fs'
import { createRequire } from 'module'
import { join } from 'path'

/** 二进制路径解析的外部依赖（单测注入用；缺省读真实进程环境） */
export interface FfmpegResolveDeps {
  platform?: string
  cwd?: string
  resourcesPath?: string
  exists?: (filePath: string) => boolean
  env?: NodeJS.ProcessEnv
}

/**
 * 解析 ffmpeg 可执行文件：显式配置 > FFMPEG_BINARY > 项目 tools/ffmpeg / 随包 resources/ffmpeg > PATH。
 * 打包版由脚本把 @ffmpeg-installer 平台二进制复制到 resources/ffmpeg，避免依赖目标机预装。
 */
export function resolveFfmpegBinary(explicit?: string, deps: FfmpegResolveDeps = {}): string {
  if (explicit) return explicit
  const env = deps.env ?? process.env
  if (env.FFMPEG_BINARY) return env.FFMPEG_BINARY
  const platform = deps.platform ?? process.platform
  const exists = deps.exists ?? existsSync
  const name = platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
  const candidates = [
    join(deps.cwd ?? process.cwd(), 'tools', 'ffmpeg', name),
    join(deps.resourcesPath ?? process.resourcesPath ?? '', 'ffmpeg', name),
  ]
  for (const candidate of candidates) {
    if (candidate && exists(candidate)) return candidate
  }
  // 开发态（未打包）：项目 node_modules 已装 @ffmpeg-installer/ffmpeg 时直接取平台二进制，
  // 不依赖系统 PATH 上的 ffmpeg。仅在真实环境探测（未注入 exists）时尝试。
  if (!deps.exists) {
    try {
      const requireFromApp = createRequire(join(process.cwd(), 'package.json'))
      const installed = requireFromApp('@ffmpeg-installer/ffmpeg') as { path?: unknown }
      if (typeof installed?.path === 'string' && existsSync(installed.path)) return installed.path
    } catch {
      // 未安装或打包环境无 node_modules：回落到 PATH
    }
  }
  return 'ffmpeg'
}

export interface SpectrumFrame {
  readonly frequency: Uint8Array
  readonly waveform: Uint8Array
  /** 当前支路对齐到的播放位置（秒） */
  readonly time: number
  /** 本帧是否由有效 PCM 产生（false 表示缓冲不足/暂停） */
  readonly active: boolean
}

export interface SpectrumBridgeOptions {
  /** ffmpeg 可执行文件路径；缺省取 FFMPEG_BINARY 环境变量，再缺省用 PATH 上的 ffmpeg */
  ffmpegPath?: string
  /** PCM 采样率，默认 22050Hz（覆盖 0~11kHz，足够 128 频点可视化） */
  sampleRate?: number
  /** 目标帧率，默认 30fps */
  fps?: number
  /** FFT 点数，默认 256 → 128 频点 */
  fftSize?: number
  /** 主实例 time-pos 跳变超过该秒数视为 seek，重启支路重对齐，默认 0.5s */
  seekJumpSeconds?: number
  /** 注入进程创建（单测用） */
  spawn?: typeof nodeSpawn
  /** 注入单次延迟调度器（单测用；默认用自校正 setTimeout 逼近 30fps） */
  scheduleFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  cancelFn?: (id: ReturnType<typeof setTimeout>) => void
  /** 注入时钟（单测用） */
  now?: () => number
}

export type PlaybackTimeReader = () => number

const DEFAULT_SAMPLE_RATE = 22050
const DEFAULT_FPS = 30
const DEFAULT_FFT_SIZE = 256
const DEFAULT_SEEK_JUMP_SECONDS = 0.5
/** time-pos 超过该毫秒数无变化视为暂停（容忍 mpv 约 100ms 的 observe_property 推送间隔） */
const PAUSE_DETECT_MS = 400
/** 缓冲持续饥饿超过该帧数视为解码器卡死，重启支路重对齐 */
const MAX_STARVE_FRAMES = 45
/** 最大缓冲 2 秒 PCM，超出时暂停 stdout 反压 ffmpeg，避免长曲内存增长 */
const MAX_BUFFER_SECONDS = 2
const MIN_DECIBELS = -100
const MAX_DECIBELS = -30

/** 原地 radix-2 FFT，data 为交错实部/虚部（长度 = 2 * size） */
function fftInPlace(data: Float32Array, size: number): void {
  for (let i = 1, j = 0; i < size; i++) {
    let bit = size >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      const ri = data[i * 2]
      const ii = data[i * 2 + 1]
      data[i * 2] = data[j * 2]
      data[i * 2 + 1] = data[j * 2 + 1]
      data[j * 2] = ri
      data[j * 2 + 1] = ii
    }
  }
  for (let len = 2; len <= size; len <<= 1) {
    const ang = (-2 * Math.PI) / len
    const wStepR = Math.cos(ang)
    const wStepI = Math.sin(ang)
    for (let start = 0; start < size; start += len) {
      let wr = 1
      let wi = 0
      for (let k = 0; k < len / 2; k++) {
        const a = (start + k) * 2
        const b = (start + k + len / 2) * 2
        const tr = data[b] * wr - data[b + 1] * wi
        const ti = data[b] * wi + data[b + 1] * wr
        data[b] = data[a] - tr
        data[b + 1] = data[a + 1] - ti
        data[a] += tr
        data[a + 1] += ti
        const nextR = wr * wStepR - wi * wStepI
        wi = wr * wStepI + wi * wStepR
        wr = nextR
      }
    }
  }
}

/** 从 PCM 样本生成一帧 128 频点 + 256 波形（近似 Web Audio 的 dB 映射） */
export function analyzePcmFrame(
  samples: Int16Array,
  fftSize: number,
): { frequency: Uint8Array; waveform: Uint8Array } {
  const bins = fftSize / 2
  const frequency = new Uint8Array(bins)
  const waveform = new Uint8Array(fftSize)
  const realImag = new Float32Array(fftSize * 2)

  // 波形：下采样到 fftSize 个点
  for (let i = 0; i < fftSize; i++) {
    const idx = Math.min(samples.length - 1, Math.floor((i * samples.length) / fftSize))
    const v = samples.length ? samples[idx] : 0
    waveform[i] = Math.max(0, Math.min(255, Math.round(128 + (v / 32768) * 127)))
  }

  // 频谱：取末尾 fftSize 个样本 + Hann 窗
  const offset = Math.max(0, samples.length - fftSize)
  const available = Math.min(fftSize, samples.length)
  for (let i = 0; i < available; i++) {
    const window = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (fftSize - 1)))
    realImag[i * 2] = (samples[offset + i] / 32768) * window
  }
  fftInPlace(realImag, fftSize)

  const scale = 1 / (fftSize / 2)
  for (let i = 0; i < bins; i++) {
    const mag = Math.hypot(realImag[i * 2], realImag[i * 2 + 1]) * scale
    const db = 20 * Math.log10(Math.max(mag, 1e-9))
    const byte = Math.round(((db - MIN_DECIBELS) / (MAX_DECIBELS - MIN_DECIBELS)) * 255)
    frequency[i] = Math.max(0, Math.min(255, byte))
  }
  return { frequency, waveform }
}

export class SpectrumBridge {
  private readonly ffmpegPath: string
  private readonly sampleRate: number
  private readonly fps: number
  private readonly fftSize: number
  private readonly seekJumpSeconds: number
  private readonly now: () => number
  private readonly spawnFn: typeof nodeSpawn
  private readonly scheduleFn: NonNullable<SpectrumBridgeOptions['scheduleFn']>
  private readonly cancelFn: NonNullable<SpectrumBridgeOptions['cancelFn']>

  private child: ChildProcess | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private nextFrameAt = 0
  private lastTickAt = 0
  private buffer = Buffer.alloc(0)
  private listeners = new Set<(frame: SpectrumFrame) => void>()
  private streamStart = 0
  private consumedSamples = 0
  private filePath: string | null = null
  private getTime: PlaybackTimeReader = () => 0
  private lastObservedTime = 0
  private lastTimeChangeAt = 0
  private starveFrames = 0
  private readonly maxBufferBytes: number

  constructor(options: SpectrumBridgeOptions = {}) {
    this.ffmpegPath = resolveFfmpegBinary(options.ffmpegPath)
    this.sampleRate = options.sampleRate ?? DEFAULT_SAMPLE_RATE
    this.fps = options.fps ?? DEFAULT_FPS
    this.fftSize = options.fftSize ?? DEFAULT_FFT_SIZE
    this.seekJumpSeconds = options.seekJumpSeconds ?? DEFAULT_SEEK_JUMP_SECONDS
    this.now = options.now ?? (() => Date.now())
    this.spawnFn = options.spawn ?? nodeSpawn
    this.scheduleFn = options.scheduleFn ?? ((fn, ms) => setTimeout(fn, ms))
    this.cancelFn = options.cancelFn ?? ((id) => clearTimeout(id))
    this.maxBufferBytes = Math.round(this.sampleRate * MAX_BUFFER_SECONDS * 2)
  }

  /** 订阅频谱帧，返回取消订阅函数 */
  onFrame(listener: (frame: SpectrumFrame) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  get isRunning(): boolean {
    return this.child !== null || this.timer !== null
  }

  /** 按需启用支路：启动 ffmpeg 解码器与 30fps 帧定时器 */
  start(filePath: string, getTime: PlaybackTimeReader = () => 0): void {
    if (this.isRunning) {
      // 曲目变化或已运行：重建支路以对齐新文件/位置
      this.stop()
    }
    this.filePath = filePath
    this.getTime = getTime
    this.streamStart = Math.max(0, getTime())
    this.lastObservedTime = this.streamStart
    this.lastTimeChangeAt = this.now()
    this.starveFrames = 0
    this.spawnDecoder(this.streamStart)
    this.lastTickAt = this.now()
    this.nextFrameAt = this.lastTickAt + 1000 / this.fps
    this.scheduleNextFrame()
  }

  /** 自校正调度：按目标时间表补偿 Windows 15.6ms 定时器粒度，逼近 30fps */
  private scheduleNextFrame(): void {
    const now = this.now()
    if (this.nextFrameAt < now - 1000 / this.fps) this.nextFrameAt = now
    this.timer = this.scheduleFn(() => {
      this.timer = null
      this.tick()
      if (!this.child) return
      this.nextFrameAt += 1000 / this.fps
      this.scheduleNextFrame()
    }, Math.max(0, Math.round(this.nextFrameAt - now)))
  }

  /** 停用支路：终止子进程与定时器，清零缓冲（关闭时零开销） */
  stop(): void {
    if (this.timer !== null) {
      this.cancelFn(this.timer)
      this.timer = null
    }
    const child = this.child
    this.child = null
    this.buffer = Buffer.alloc(0)
    this.consumedSamples = 0
    this.filePath = null
    if (child) {
      const stdout = child.stdout
      if (stdout) stdout.removeAllListeners('data')
      child.removeAllListeners('error')
      child.removeAllListeners('exit')
      try {
        child.kill()
      } catch {
        // 进程已退出，忽略
      }
    }
  }

  private spawnDecoder(startSec: number): void {
    if (!this.filePath) return
    // 重对齐/切轨前先清理旧解码器，防止子进程泄漏
    const prev = this.child
    if (prev) {
      if (prev.stdout) prev.stdout.removeAllListeners('data')
      prev.removeAllListeners('error')
      prev.removeAllListeners('exit')
      try {
        prev.kill()
      } catch {
        // 进程已退出，忽略
      }
    }
    const child = this.spawnFn(
      this.ffmpegPath,
      [
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-ss',
        String(startSec.toFixed(3)),
        '-i',
        this.filePath,
        '-vn',
        '-ac',
        '1',
        '-ar',
        String(this.sampleRate),
        '-f',
        's16le',
        '-acodec',
        'pcm_s16le',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    )
    this.child = child
    this.streamStart = startSec
    this.consumedSamples = 0
    this.buffer = Buffer.alloc(0)
    if (child.stdout) {
      child.stdout.on('data', (chunk: Buffer) => {
        this.buffer = Buffer.concat([this.buffer, chunk])
        if (this.buffer.length > this.maxBufferBytes && child.stdout) child.stdout.pause()
      })
    }
    child.on('error', () => {
      // 仅处理当前解码器的异常，避免旧实例延迟触发误停新支路
      if (this.child !== child) return
      this.stop()
    })
  }

  /** 与 mpv 主实例 time-pos 核对；仅在 seek 跳变时重启支路，返回是否处于暂停态 */
  private sync(): boolean {
    const actual = Math.max(0, this.getTime())
    const delta = actual - this.lastObservedTime
    const now = this.now()
    if (Math.abs(delta) >= 0.01) this.lastTimeChangeAt = now
    this.lastObservedTime = actual
    // 启动延迟与缓冲抖动不重启；只有主实例 seek（时间跳变）才重对齐
    if (delta > this.seekJumpSeconds || delta < -0.15) {
      this.spawnDecoder(actual)
    }
    return now - this.lastTimeChangeAt > PAUSE_DETECT_MS
  }

  private tick(): void {
    if (!this.child) return
    const paused = this.sync()
    if (!this.child) return
    const now = this.now()
    // 按实际经过时间消费 PCM，避免 Windows 定时器粒度抖动导致频谱落后于播放时钟
    const elapsedMs = Math.max(1, Math.min(100, now - this.lastTickAt))
    this.lastTickAt = now
    const needBytes = Math.max(2, Math.round((elapsedMs / 1000) * this.sampleRate) * 2)
    const actual = Math.max(0, this.getTime())
    const idle = () =>
      this.emitFrame(new Uint8Array(this.fftSize / 2), new Uint8Array(this.fftSize).fill(128), actual, false)
    if (paused) {
      this.starveFrames = 0
      idle()
      return
    }
    if (this.buffer.length < needBytes) {
      // 缓冲持续饥饿视为解码器卡死，重启支路重对齐
      if (++this.starveFrames >= MAX_STARVE_FRAMES) {
        this.starveFrames = 0
        this.spawnDecoder(actual)
      }
      idle()
      return
    }
    this.starveFrames = 0
    const slice = this.buffer.subarray(0, needBytes)
    this.buffer = this.buffer.subarray(needBytes)
    if (this.buffer.length <= this.maxBufferBytes / 2 && this.child?.stdout?.isPaused()) {
      this.child.stdout.resume()
    }
    const sampleCount = Math.floor(slice.length / 2)
    const samples = new Int16Array(sampleCount)
    for (let i = 0; i < sampleCount; i++) samples[i] = slice.readInt16LE(i * 2)
    this.consumedSamples += sampleCount
    const { frequency, waveform } = analyzePcmFrame(samples, this.fftSize)
    this.emitFrame(frequency, waveform, actual, true)
  }

  private emitFrame(
    frequency: Uint8Array,
    waveform: Uint8Array,
    time: number,
    active: boolean,
  ): void {
    const frame: SpectrumFrame = { frequency, waveform, time, active }
    for (const listener of this.listeners) {
      try {
        listener(frame)
      } catch {
        // 订阅者异常隔离，不阻断频谱推送
      }
    }
  }
}
