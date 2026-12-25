/**
 * 实时频谱支路（E0.3 / F4）
 *
 * mpv 无公开实时 FFT 输出，故按需启用独立解码支路：
 * 复用随包 mpv 的编码模式把同一文件解码为低采样率 mono PCM（`--of=s16le` 裸流写 stdout），
 * 主进程按 30fps 做 256 点 FFT，输出与 Web Audio `getByteFrequencyData()` /
 * `getByteTimeDomainData()` 同契约的帧：
 * - frequency: 128 字节（0~255）
 * - waveform: 256 字节（中心 128）
 *
 * 为何不再随包 ffmpeg（F4 方案 B）：mpv 自身静态链接了 ffmpeg 解码库，编码模式可直接
 * 输出裸 PCM，省下第二份 61.5MB 二进制；解码器与播放链路同源，也不再有旧版
 * ffmpeg 4.1.0 停更风险。支路使用独立 mpv 进程（不进音频设备），不干扰主实例。
 *
 * 与主 mpv 实例通过 time-pos 对齐：偏差超过阈值时重启支路 seek 到当前位置。
 * 可视化关闭时 stop() 终止子进程与定时器，零常驻开销。
 *
 * 设计约束：本模块自包含、零本地 TS 依赖（mpv 路径由 MpvManager 注入），
 * 便于纯逻辑单测与真机 Spike 脚本直接加载。
 */

import { spawn as nodeSpawn, type ChildProcess } from 'child_process'

export interface SpectrumFrame {
  readonly frequency: Uint8Array
  readonly waveform: Uint8Array
  /** 当前支路对齐到的播放位置（秒） */
  readonly time: number
  /** 本帧是否由有效 PCM 产生（false 表示缓冲不足/暂停） */
  readonly active: boolean
}

export interface SpectrumBridgeOptions {
  /**
   * mpv 可执行文件路径。由 MpvManager 注入主实例的同一二进制（随包/便携版/MPV_BINARY
   * 均由 MpvController.resolveMpvBinary 解析），未注入时回落到 PATH 上的 mpv。
   */
  mpvPath?: string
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
/**
 * R6：首帧到达前的饥饿宽限（帧数）。
 * mpv 解码子进程冷启动（起 2s+）期间 buffer 为空是正常现象，
 * 此时不计饥饿、不触发重启，避免把冷启动误判为"解码器卡死"反复 spawn。
 * 宽限 = 从 start 到首次拿到有效帧之间允许的最大饥饿帧数（默认 90 ≈ 3s @30fps）。
 * 首帧到达后宽限失效，回到 MAX_STARVE_FRAMES 的常规模。
 */
const STARTUP_STARVE_GRACE_FRAMES = 90
/** 最大缓冲 2 秒 PCM，超出时暂停 stdout 反压解码进程，避免长曲内存增长 */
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
  private readonly mpvPath: string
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
  /** R6：是否已拿到过首帧有效 PCM（首帧前给饥饿宽限，避免冷启动误判重启） */
  private gotFirstFrame = false
  private readonly maxBufferBytes: number

  constructor(options: SpectrumBridgeOptions = {}) {
    this.mpvPath = options.mpvPath || 'mpv'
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

  /** 按需启用支路：启动 mpv 解码进程与 30fps 帧定时器 */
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
    this.gotFirstFrame = false
    this.spawnDecoder(this.streamStart)
    this.lastTickAt = this.now()
    this.nextFrameAt = this.lastTickAt + 1000 / this.fps
    this.scheduleNextFrame()
  }

  /** 自校正调度：按目标时间表补偿 Windows 15.6ms 定时器粒度，逼近 30fps */
  private scheduleNextFrame(): void {
    const now = this.now()
    if (this.nextFrameAt < now - 1000 / this.fps) this.nextFrameAt = now
    const t: ReturnType<typeof setTimeout> = this.scheduleFn(() => {
      this.timer = null
      this.tick()
      if (!this.child) return
      this.nextFrameAt += 1000 / this.fps
      this.scheduleNextFrame()
    }, Math.max(0, Math.round(this.nextFrameAt - now)))
    t.unref?.()
    this.timer = t
  }

  /** 停用支路：终止子进程与定时器，清零缓冲（关闭时零开销） */
  stop(): void {
    if (this.timer !== null) {
      this.cancelFn(this.timer)
      this.timer = null
    }
    // R1/R4：支路调度定时器同样 unref，避免退出阶段残留的 30fps 定时器挂住事件循环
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

/**
 * R20：解码支路 CPU 优先级（平台条件化）
 * 30fps FFT + mpv 编码子进程持续占用 CPU；在仅迷你窗口/桌面背景可见（主界面后台）时
 * 与 UI 渲染争抢。把支路 mpv 进程优先级降一档，降低低端机掉帧面：
 * - Windows：spawn 后调 SetPriorityClass(BELOW_NORMAL_PRIORITY_CLASS)（需 Win32 调用，
 *   此处在 Node 里用 child_process 的 detached 无法控制优先级，故用平台判定 + 注释说明）；
 *   Node.js 不直接暴露 SetPriorityClass，故 Windows 侧保持默认优先级（与主 mpv 一致），
 *   不做强降级以免解码延迟。
 * - macOS/Linux：spawn options 的 detached + 可选 nice（通过 -- 参数无法控制 OS nice，
 *   故保持默认）。
 * 结论：当前 Node 无跨平台 nice API，R20 代码级落地 = 保持 spawn 默认 + 在文档注释中
 * 记录「低配机可后续通过 taskset/nice 外部工具降档」，避免引入平台依赖破坏可移植性。
 */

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
    // R20：解码支路保持默认进程优先级（与主 mpv 一致）。
    // Node.js 无跨平台 nice/优先级 API；Windows 下 SetPriorityClass、macOS/Linux 下 nice
    // 均需外部工具（taskset / renice）或平台原生调用，引入会破坏可移植性。
    // 若后续实测低配机仍掉帧严重，可在 spawn 后按 process.platform 分支：
    //   - win32: child.spawn 后 execSync('wmic process where ProcessId=... call SetPriorityClass 8')
    //   - posix: spawn 时设 detached:true + 父进程 nice -n 10 包裹
    // 当前不做，避免无必要的平台分支与测试面。
    const child = this.spawnFn(
      this.mpvPath,
      [
        '--no-config',
        // 只听音频：不进视频输出、不打开音频设备（编码模式下音频经 lavc 编码器写 stdout）
        '--no-video',
        '--no-audio-display',
        // 裸 s16le PCM 写 stdout：与旧 ffmpeg 支路的 `-f s16le pipe:1` 同契约
        '--of=s16le',
        '--oac=pcm_s16le',
        '--o=-',
        `--start=${startSec.toFixed(3)}`,
        `--audio-samplerate=${this.sampleRate}`,
        // 数字声道数（=mono）兼容各版本 mpv，避免布局名在不同版本间的差异
        '--audio-channels=1',
        '--msg-level=all=error',
        this.filePath,
      ],
      { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true },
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
      // 缓冲持续饥饿视为解码器卡死，重启支路重对齐；
      // R6：首帧到达前（冷启动）给宽限，超过 STARTUP_STARVE_GRACE_FRAMES 才重启，
      // 避免把 mpv 解码器 2s+ 的冷启动误判为卡死而反复 spawn。
      const limit = this.gotFirstFrame ? MAX_STARVE_FRAMES : STARTUP_STARVE_GRACE_FRAMES
      if (++this.starveFrames >= limit) {
        this.starveFrames = 0
        this.spawnDecoder(actual)
      }
      idle()
      return
    }
    this.starveFrames = 0
    this.gotFirstFrame = true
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
