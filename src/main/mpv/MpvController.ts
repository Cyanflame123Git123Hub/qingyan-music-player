/**
 * MPV Helper Process 控制器（E0.1 骨架）
 *
 * 以独立进程方式托管官方 mpv 二进制（解码 / 音频输出 / 状态上报），
 * 通过 --input-ipc-server JSON IPC 通信。渲染进程与 UI 不直接触碰音频链路，
 * 音质上限由 mpv 决定（E0.2 再验证 WASAPI 独占与真旁路）。
 *
 * 安全边界：任何交给 mpv 的本地文件路径必须先经 path-auth 白名单校验。
 * 健壮性：mpv 非预期退出时按退避策略自动重启并尝试恢复上次曲目与进度。
 */

import { spawn as nodeSpawn, spawnSync, type ChildProcess } from 'child_process'
import { existsSync } from 'fs'
import { join } from 'path'
import { isPathInAllowedRoot } from '../path-auth'
import { createIpcEndpoint, MpvIpcClient, type IpcTransport, type MpvIpcEvent } from './MpvIpcClient'

/** 二进制路径解析的外部依赖（单测注入用；缺省读真实进程环境） */
export interface ResolveBinaryDeps {
  platform?: string
  cwd?: string
  resourcesPath?: string
  exists?: (filePath: string) => boolean
  env?: NodeJS.ProcessEnv
}

/**
 * 解析 mpv 可执行文件：显式配置 > MPV_BINARY > 项目便携版/随包资源 > PATH。
 * 三平台同名规则：Windows 为 mpv.exe，macOS / Linux 为 mpv。
 */
export function resolveMpvBinary(explicit?: string, deps: ResolveBinaryDeps = {}): string {
  if (explicit) return explicit
  const env = deps.env ?? process.env
  if (env.MPV_BINARY) return env.MPV_BINARY
  const platform = deps.platform ?? process.platform
  const exists = deps.exists ?? existsSync
  const name = platform === 'win32' ? 'mpv.exe' : 'mpv'
  // macOS 官方构建为 mpv.app（主程序 + Frameworks 动态库，需整包随包）；
  // 兼容旧的单文件 tools/mpv/mpv 布局
  const darwinBundleCandidates =
    platform === 'darwin'
      ? [
          join(deps.cwd ?? process.cwd(), 'tools', 'mpv', 'mpv.app', 'Contents', 'MacOS', 'mpv'),
          join(deps.resourcesPath ?? process.resourcesPath ?? '', 'mpv', 'mpv.app', 'Contents', 'MacOS', 'mpv'),
        ]
      : []
  const candidates = [
    ...darwinBundleCandidates,
    join(deps.cwd ?? process.cwd(), 'tools', 'mpv', name),
    join(deps.resourcesPath ?? process.resourcesPath ?? '', 'mpv', name),
  ]
  for (const candidate of candidates) {
    if (candidate && exists(candidate)) return candidate
  }
  return 'mpv'
}

/** mpv 影子状态：供主进程与渲染侧同步读取（避免每次都跨 IPC 查询） */
export interface MpvStateSnapshot {
  readonly path: string | null
  readonly isPlaying: boolean
  readonly currentTime: number
  readonly duration: number
  readonly volume: number
  readonly isMuted: boolean
  readonly buffering: boolean
  readonly connected: boolean
  /**
   * mpv 进程内是否真正加载了可播放的媒体：
   * file-loaded 后为 true，end-file / stop / 进程异常退出后为 false。
   * 播放控制据此判断「是否可以直接 play / seek」，避免空闲 mpv 被 set_property pause=false
   * 误报为播放中（UI 播放态翻转但实际无声、按钮全部失效）。
   */
  readonly mediaLoaded: boolean
}

/** 音频输出配置（E0.2 实测：EQ 关闭即 af 清空真旁路；独占与跨淡出互斥） */
export interface MpvAudioOutputOptions {
  /** 音频输出驱动，如 wasapi / pcm / null；缺省由 mpv 自动选择 */
  ao?: string
  /** WASAPI 独占模式（开启时设备不可共享，须禁用跨淡出） */
  exclusive?: boolean
  /** 指定输出设备（--audio-device） */
  device?: string
  /** 输出采样格式（--audio-format） */
  format?: string
  /** 输出采样率 Hz（0 或省略表示跟随源，不重采样） */
  samplerate?: number
}

/** mpv 探测到的音频输出设备（E2 设置页下拉用） */
export interface MpvAudioDevice {
  id: string
  name: string
}

/** 解析 `mpv --ao=wasapi --audio-device=help` 输出，每形如 `'id' (name)` 一行 */
export function parseAudioDeviceList(output: string): MpvAudioDevice[] {
  const devices: MpvAudioDevice[] = []
  const seen = new Set<string>()
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s+'([^']+)'\s+\((.+)\)\s*$/.exec(line)
    if (!match) continue
    const [, id, name] = match
    if (seen.has(id)) continue
    seen.add(id)
    devices.push({ id, name })
  }
  return devices
}

/**
 * 平台 → 设备探测优先的音频输出驱动（mpv `--ao` 名称）。
 *
 * `--audio-device=help` 只列出「当前 AO 能看到的设备」：Windows 是 WASAPI、macOS 是
 * CoreAudio、Linux 现代发行版是 PipeWire（老系统回落到 ALSA）。此前硬编码 `--ao=wasapi`
 * 在 macOS / Linux 上会直接探测失败，设备下拉永远是空的。
 */
export function audioOutputDrivers(platform: string = process.platform): string[] {
  switch (platform) {
    case 'win32': return ['wasapi']
    case 'darwin': return ['coreaudio']
    case 'linux': return ['pipewire', 'alsa']
    default: return ['auto']
  }
}

export interface MpvControllerOptions {
  /** mpv 可执行文件路径；缺省依次取 MPV_BINARY、项目便携版/随包资源、PATH 上的 mpv */
  binaryPath?: string
  /** 音频输出参数，启动时透传给 mpv */
  audioOutput?: MpvAudioOutputOptions
  /** 注入设备探测（单测用）：给定 `--ao` 驱动返回 `--audio-device=help` 原始输出 */
  listDevices?: (driver: string) => string
  /** 设备探测依次尝试的驱动；缺省按当前平台取 audioOutputDrivers() */
  probeDrivers?: string[]
  /** 注入进程创建（单测用） */
  spawn?: typeof nodeSpawn
  /** 注入 IPC 传输（单测用） */
  ipcFactory?: (endpoint: string) => IpcTransport
  /** 注入路径白名单校验（单测用） */
  isPathAllowed?: (filePath: string) => boolean
  /** 非预期退出时的最大自动重启次数 */
  maxRestarts?: number
  /** 重启基础退避毫秒 */
  restartDelayMs?: number
  /** 状态变更订阅 */
  onStateChange?: (state: MpvStateSnapshot) => void
}

/** 需要 observe_property 的属性 → 影子状态字段映射 */
const OBSERVED_PROPERTIES: Record<string, keyof MpvStateSnapshot> = {
  'time-pos': 'currentTime',
  duration: 'duration',
  pause: 'isPlaying',
  volume: 'volume',
  mute: 'isMuted',
  path: 'path',
  'core-idle': 'buffering',
}

const DEFAULT_STATE: MpvStateSnapshot = Object.freeze({
  path: null,
  isPlaying: false,
  currentTime: 0,
  duration: 0,
  volume: 0.8,
  isMuted: false,
  buffering: false,
  connected: false,
  mediaLoaded: false,
})

/** 退出后强制 kill 的等待上限 */
const QUIT_GRACE_MS = 1000

/** 等待 mpv `file-loaded` 的上限：超时判定加载失败，避免渲染层 Promise 永久悬挂 */
const LOAD_TIMEOUT_MS = 8000

/** R12：observeProperties 总超时，避免 mpv 无响应时逐条命令累加拖死首启 */
const OBSERVE_PROPERTIES_TIMEOUT_MS = 3000

interface LoadWaiter {
  filePath: string
  promise: Promise<boolean>
  resolve: (ok: boolean) => void
  timer: ReturnType<typeof setTimeout> | null
  settled: boolean
}

/** 加载失败原因：渲染层据此复位播放态（避免幽灵播放） */
export type LoadFailReason =
  | 'unauthorized'
  | 'command_failed'
  | 'timeout'
  | 'decode_error'

export class MpvController {
  private child: ChildProcess | null = null
  private ipc: MpvIpcClient
  private endpoint = ''
  private state: MpvStateSnapshot = DEFAULT_STATE
  private listeners = new Set<(state: MpvStateSnapshot) => void>()
  private endedListeners = new Set<(path: string | null) => void>()
  private errorListeners = new Set<(message: string) => void>()
  private loadFailedListeners = new Set<(path: string, reason: LoadFailReason) => void>()
  private intentionalStop = false
  private restartCount = 0
  private restartTimer: ReturnType<typeof setTimeout> | null = null
  private quitTimer: ReturnType<typeof setTimeout> | null = null
  private lastPath: string | null = null
  private lastTime = 0
  private stderrTail = ''
  private exclusiveFallbackPending = false
  /** 进行中的启动 Promise：并发 load/play 共用同一次 start，避免在 IPC 未连接时抢跑命令 */
  private startPromise: Promise<void> | null = null
  /** observe_property 初次回放/观察同步窗口：忽略初始属性事件，防止 mpv 默认值覆盖影子状态 */
  private syncingProps = false
  /** R12：总超时标志，置位后中止后续同步，防止晚到的初始属性覆盖期望值 */
  private observeExpired = false
  /** observeProperties 代际号：新一次启动同步后，旧同步任务收尾不得释放新任务的 syncingProps 守卫 */
  private observeGeneration = 0
  /** 期望音量/静音（与 mpv 实际属性解耦）：未连接时的设置不丢，首次 start / 崩溃重启后按期望值重放 */
  private desiredVolume = DEFAULT_STATE.volume
  private desiredMuted = DEFAULT_STATE.isMuted
  /**
   * 期望暂停态：mpv 进程尚未连接（启动中）时用户点暂停不会丢——
   * 先记录意图，file-loaded 之后补发 pause=true，并抑制乐观的 isPlaying=true。
   */
  private desiredPaused = false
  /** 跨淡出包络进行中：抑制 mpv volume 属性广播，避免 UI 音量条跟随淡入淡出抖动 */
  private fadeVolumeActive = false
  /** 当前等待 file-loaded / end-file 的加载请求（新 load 会顶替旧请求） */
  private loadWaiter: LoadWaiter | null = null

  private readonly binaryPath: string
  private audioOutput: MpvAudioOutputOptions
  private readonly probeDrivers: string[]
  private readonly listDevicesFn: (driver: string) => string
  private readonly spawnFn: typeof nodeSpawn
  private readonly ipcFactory?: (endpoint: string) => IpcTransport
  private readonly isPathAllowed: (filePath: string) => boolean
  private readonly maxRestarts: number
  private readonly restartDelayMs: number

  constructor(options: MpvControllerOptions = {}) {
    this.binaryPath = resolveMpvBinary(options.binaryPath)
    this.audioOutput = { ...(options.audioOutput ?? {}) }
    // 设备探测按平台选 AO：Windows=WASAPI、macOS=CoreAudio、Linux=PipeWire→ALSA
    this.probeDrivers = options.probeDrivers ?? audioOutputDrivers()
    this.listDevicesFn = options.listDevices ?? ((driver: string) => {
      const res = spawnSync(this.binaryPath, ['--no-config', `--ao=${driver}`, '--audio-device=help'], {
        encoding: 'utf8',
        timeout: 5000,
      })
      return res.stdout || ''
    })
    this.spawnFn = options.spawn ?? nodeSpawn
    this.ipcFactory = options.ipcFactory
    this.isPathAllowed = options.isPathAllowed ?? isPathInAllowedRoot
    this.maxRestarts = options.maxRestarts ?? 3
    this.restartDelayMs = options.restartDelayMs ?? 500
    this.ipc = this.createIpc()
    if (options.onStateChange) this.listeners.add(options.onStateChange)
  }

  private createIpc(): MpvIpcClient {
    return this.ipcFactory ? new MpvIpcClient(this.ipcFactory) : new MpvIpcClient()
  }

  getState(): MpvStateSnapshot {
    return this.state
  }

  onStateChange(listener: (state: MpvStateSnapshot) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  onEnded(listener: (path: string | null) => void): () => void {
    this.endedListeners.add(listener)
    return () => this.endedListeners.delete(listener)
  }

  /**
   * R2：加载失败监听。四类终态失败（拒绝授权 / loadfile 抛错 / 超时 / 解码错误）
   * 统一经此派发；被新 load 顶替的旧请求不派发（与 settleLoadWaiter 同守卫）。
   */
  onLoadFailed(listener: (path: string, reason: LoadFailReason) => void): () => void {
    this.loadFailedListeners.add(listener)
    return () => this.loadFailedListeners.delete(listener)
  }

  /** 派发 load-failed：仅当 waiter 仍指向目标文件（未被顶替）时广播 */
  private emitLoadFailed(path: string, reason: LoadFailReason): void {
    if (!path) return
    for (const listener of this.loadFailedListeners) {
      try {
        listener(path, reason)
      } catch {
        // 订阅者异常隔离，不阻断其余分发
      }
    }
  }

  onError(listener: (message: string) => void): () => void {
    this.errorListeners.add(listener)
    return () => this.errorListeners.delete(listener)
  }

  private patchState(patch: Partial<MpvStateSnapshot>): void {
    const next: MpvStateSnapshot = Object.freeze({ ...this.state, ...patch })
    this.state = next
    for (const listener of this.listeners) {
      try {
        listener(next)
      } catch {
        // 订阅者异常隔离，不阻断状态同步
      }
    }
  }

  private emitError(message: string): void {
    for (const listener of this.errorListeners) {
      try {
        listener(message)
      } catch {
        // 同上
      }
    }
  }

  /** 解析到的 mpv 可执行文件路径：频谱支路复用同一二进制，避免二次解析出不同版本 */
  getBinaryPath(): string {
    return this.binaryPath
  }

  /**
   * 探测当前平台可用的音频输出设备（不占用播放设备）。
   *
   * 依次尝试平台对应驱动的 `--audio-device=help`（Linux 先 PipeWire 再 ALSA），
   * 某个驱动不可用时换下一个；全部失败返回空列表，由设置页给出明确文案。
   */
  listAudioDevices(): MpvAudioDevice[] {
    for (const driver of this.probeDrivers) {
      try {
        const devices = parseAudioDeviceList(this.listDevicesFn(driver))
        if (devices.length > 0) return devices
      } catch {
        // 该驱动在当前平台不可用：继续尝试下一个
      }
    }
    return []
  }

  /** 获取当前输出配置副本 */
  getAudioOutput(): MpvAudioOutputOptions {
    return { ...this.audioOutput }
  }

  /**
   * 更新输出配置；已连接时必须重启进程（--ao / 设备 / 采样率都是启动参数）。
   *
   * 重启后按新参数恢复原曲目与进度：旧实现只 stop() 不恢复，渲染层仍显示
   * 「正在播放」而 mpv 已退出——表现为切换输出设备后播放卡停、且点播放无反应。
   */
  async setAudioOutput(options: MpvAudioOutputOptions): Promise<void> {
    this.audioOutput = { ...options }
    if (!this.state.connected) return
    // stop() 会清空影子状态的 connected/path，但不会改 lastPath/lastTime
    const wasPlaying = this.state.isPlaying
    const resumePath = this.lastPath
    const resumeTime = this.lastTime
    await this.stop()
    if (!resumePath || !this.isPathAllowed(resumePath)) return
    try {
      await this.start()
      const loaded = await this.load(resumePath, { preservePaused: true })
      if (!loaded) return
      if (resumeTime > 0) await this.seek(resumeTime)
      if (!wasPlaying) await this.pause()
    } catch (err) {
      this.emitError(`切换音频输出失败: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  /** 独占模式被设备拒绝时自动回退共享模式并保留播放进度 */
  private handleExclusiveFallback(chunk: Buffer | string): void {
    if (!this.audioOutput.exclusive || this.exclusiveFallbackPending) return
    this.stderrTail = (this.stderrTail + chunk.toString()).slice(-8192)
    if (!/AUDCLNT_E_UNSUPPORTED_FORMAT|Failed to initialize audio device/i.test(this.stderrTail)) return
    this.exclusiveFallbackPending = true
    this.audioOutput = { ...this.audioOutput, exclusive: false }
    const wasPlaying = this.state.isPlaying
    const resumePath = this.lastPath
    const resumeTime = this.state.currentTime
    this.emitError(
      'WASAPI 独占模式初始化失败（当前设备不支持源采样率/位深，DSD 解码后的 352.8kHz 等超高采样率最常见），'
      + '已自动回退共享模式并保留播放进度。如需保持独占，可在 设置 → 音质与输出 的「输出采样率」固定为设备支持的值（如 48000 Hz）后重试',
    )
    void (async () => {
      try {
        await this.stop()
        await this.start()
        if (resumePath && this.isPathAllowed(resumePath)) {
          await this.load(resumePath)
          if (resumeTime > 0) await this.seek(resumeTime)
          if (!wasPlaying) await this.pause()
        }
      } catch (err) {
        this.emitError(`WASAPI 回退共享模式失败: ${err instanceof Error ? err.message : String(err)}`)
      } finally {
        this.exclusiveFallbackPending = false
      }
    })()
  }

  private buildAudioOutputArgs(): string[] {
    const { ao, exclusive, device, format, samplerate } = this.audioOutput
    const args: string[] = []
    if (ao) args.push(`--ao=${ao}`)
    if (exclusive) args.push('--audio-exclusive=yes')
    if (device) args.push(`--audio-device=${device}`)
    if (format) args.push(`--audio-format=${format}`)
    if (samplerate && samplerate > 0) args.push(`--audio-samplerate=${samplerate}`)
    return args
  }

  /** 启动 mpv 进程并建立 IPC 连接；重复/并发调用安全（共用同一次启动） */
  async start(): Promise<void> {
    if (this.child) return
    if (this.startPromise) return this.startPromise
    const task = this.doStart()
    this.startPromise = task
    try {
      await task
    } finally {
      if (this.startPromise === task) this.startPromise = null
    }
  }

  private async doStart(): Promise<void> {
    this.intentionalStop = false
    try {
      this.endpoint = createIpcEndpoint()
      const args = [
        '--no-config',
        '--idle=yes',
        '--force-window=no',
        '--no-video',
        // 播放连续性：weak 为 mpv 默认值，显式声明以防非默认构建/配置差异；
        // 当前切歌由渲染层 loadfile replace 驱动（跨淡出包络补足听感连续），
        // 此参数为未来播放列表自动续播（真 gapless）预留语义
        '--gapless-audio=weak',
        `--input-ipc-server=${this.endpoint}`,
        '--msg-level=all=warn',
        ...this.buildAudioOutputArgs(),
        // E2E 宿主无音频设备：后置 --ao=null 覆盖任何用户输出配置，
        // 避免 file-loaded 后 25ms 即 end-file error（播放态窗口过短导致用例 flaky）
        ...(process.env.QYMP_E2E_AO_NULL === '1' ? ['--ao=null'] : []),
      ]
      this.stderrTail = ''
      const child = this.spawnFn(this.binaryPath, args, { stdio: ['ignore', 'ignore', 'pipe'] })
      this.child = child
      this.ipc = this.createIpc()
      this.ipc.onEvent((event) => this.handleEvent(event))
      this.ipc.onClose(() => this.handleUnexpectedExit('mpv IPC 断开'))
      child.stderr?.on('data', (chunk: Buffer | string) => this.handleExclusiveFallback(chunk))

      child.once('error', (err) => {
        if (this.intentionalStop) return
        this.emitError(`mpv 进程启动失败: ${err.message}`)
        this.handleUnexpectedExit(err.message)
      })
      child.once('exit', (code, signal) => {
        if (this.intentionalStop) return
        this.handleUnexpectedExit(`mpv 退出: code=${code} signal=${signal}`)
      })

      await this.ipc.connect(this.endpoint)
      this.patchState({ connected: true, mediaLoaded: false })
      this.restartCount = 0
      await this.observeProperties()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.emitError(message)
      this.patchState({ connected: false, mediaLoaded: false })
      this.handleUnexpectedExit(message)
      throw err
    }
  }

  /**
   * R12：带 3s 总超时的属性订阅同步。
   * 超时后中止后续同步并以默认影子状态继续启动，不让 mpv 的 IPC 停顿卡死首启。
   */
  private async observeProperties(): Promise<void> {
    this.syncingProps = true
    this.observeExpired = false
    const generation = ++this.observeGeneration
    const syncTask = this.syncObservedProperties()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          this.observeExpired = true
          console.warn('[MpvController] observeProperties 超时，使用默认状态继续启动')
          resolve()
        }, OBSERVE_PROPERTIES_TIMEOUT_MS)
      })
      await Promise.race([syncTask, timeout])
      if (this.observeExpired) {
        this.patchState({
          path: null,
          mediaLoaded: false,
          isPlaying: false,
          currentTime: 0,
          duration: 0,
          buffering: false,
          volume: this.desiredVolume,
          isMuted: this.desiredMuted,
        })
      }
    } finally {
      if (timer) clearTimeout(timer)
      // 超时后 syncObservedProperties 可能仍在等待在途 IPC：保持 syncingProps 直到它真正结束，
      // 避免晚到的初始属性回放事件穿过守卫覆盖影子状态；结束后补一次期望音量/静音重放。
      void syncTask.catch(() => {}).finally(async () => {
        if (generation !== this.observeGeneration) return
        this.syncingProps = false
      })
    }
  }

  /** 以期望值重放音量/静音：首次播放与崩溃重启都不能回落到 mpv 默认 100% / 未静音 */
  private async replayDesiredVolumeMute(): Promise<void> {
    try {
      await this.ipc.command(['set_property', 'volume', Math.round(this.desiredVolume * 100)])
      await this.ipc.command(['set_property', 'mute', this.desiredMuted])
    } catch {
      // 音量同步失败不阻断启动（后续 setVolume / 属性变更仍会纠正）
    }
  }

  private async syncObservedProperties(): Promise<void> {
    // 订阅瞬间 mpv 会回放当前属性（默认 volume=100 / mute=false / pause=false）；
    // 同步期间忽略这些初始事件，防止它们覆盖持久化的期望音量/静音与暂停意图。
    for (const name of Object.keys(OBSERVED_PROPERTIES)) {
      if (this.observeExpired) break
      try {
        await this.ipc.command(['observe_property', 1, name])
      } catch {
        // 单个属性不支持时不阻断其余订阅（不同 mpv 版本属性集略有差异）
      }
    }
    if (this.observeExpired) {
      // 超时后不再拉取 mpv 当前值（避免 patchState 覆盖 observeProperties 的默认状态），
      // 但必须把期望音量/静音重放到 mpv，让晚到的初始属性回放无值可覆盖。
      await this.replayDesiredVolumeMute()
      return
    }
    // 拉一次当前值，补齐连接前的状态
    const [pause, timePos, duration, path] = await Promise.all([
      this.getProperty('pause', false),
      this.getProperty('time-pos', 0),
      this.getProperty('duration', 0),
      this.getProperty('path', null),
    ])
    const hasMedia = typeof path === 'string' && path.length > 0
    // 空闲态（无文件）不得视为播放中；暂停意图在 file-loaded 前也要生效
    const playing = hasMedia && !pause && !this.desiredPaused
    this.patchState({
      path: hasMedia ? (path as string) : null,
      mediaLoaded: hasMedia,
      isPlaying: playing,
      currentTime: Number(timePos) || 0,
      duration: Number(duration) || 0,
      buffering: false,
      volume: this.desiredVolume,
      isMuted: this.desiredMuted,
    })
    // 以期望值重放音量/静音：首次播放与崩溃重启都不能回落到 mpv 默认 100% / 未静音
    // 超时后 observeExpired 为 true 时也要重放——超时分支已在 observeProperties 里 patch 了默认状态，
    // 这里补发 set_property 让 mpv 侧也同步到期望值，避免晚到的初始属性回放再次覆盖。
    await this.replayDesiredVolumeMute()
  }

  private async getProperty(name: string, fallback: unknown): Promise<unknown> {
    try {
      return await this.ipc.command(['get_property', name])
    } catch {
      return fallback
    }
  }

  /** 终止当前加载等待：新 load 顶替旧请求时以 false 收尾，旧调用方据此判定已过期 */
  private settleLoadWaiter(ok: boolean, failReason?: LoadFailReason): void {
    const waiter = this.loadWaiter
    if (!waiter || waiter.settled) return
    waiter.settled = true
    if (waiter.timer) clearTimeout(waiter.timer)
    waiter.timer = null
    this.loadWaiter = null
    // R2：仅失败且带原因时广播（成功或「被顶替」不派发，避免误报旧曲目失败）
    if (!ok && failReason) this.emitLoadFailed(waiter.filePath, failReason)
    waiter.resolve(ok)
  }

  /** 注册新的加载等待（file-loaded → true；end-file error / 超时 → false） */
  private armLoadWaiter(filePath: string): LoadWaiter {
    let resolveFn: (ok: boolean) => void = () => {}
    const promise = new Promise<boolean>((resolve) => {
      resolveFn = resolve
    })
    const waiter: LoadWaiter = { filePath, promise, resolve: resolveFn, timer: null, settled: false }
    waiter.timer = setTimeout(() => {
      if (this.loadWaiter !== waiter || waiter.settled) return
      waiter.settled = true
      waiter.timer = null
      this.loadWaiter = null
      this.emitError(`mpv 加载超时: ${filePath}`)
      this.emitLoadFailed(filePath, 'timeout')
      waiter.resolve(false)
    }, LOAD_TIMEOUT_MS)
    this.loadWaiter = waiter
    return waiter
  }

  private handleEvent(event: MpvIpcEvent): void {
    if (event.event === 'property-change' && event.name) {
      // 启动同步窗口内 mpv 回放的初始属性不代表用户意图（见 observeProperties）
      if (this.syncingProps) return
      const field = OBSERVED_PROPERTIES[event.name]
      if (!field) return
      switch (event.name) {
        case 'pause': {
          const paused = Boolean(event.data)
          this.desiredPaused = paused
          this.patchState({ isPlaying: this.state.mediaLoaded && !paused })
          break
        }
        case 'volume':
          // 跨淡出包络期间 mpv volume 属性随淡入淡出变化：不回写影子状态，
          // UI 音量条保持用户期望值不抖动；包络结束（factor=1）后恢复回写
          if (this.fadeVolumeActive) break
          this.patchState({ [field]: (Number(event.data) || 0) / 100 })
          break
        case 'mute':
          this.patchState({ [field]: Boolean(event.data) })
          break
        case 'core-idle':
          this.patchState({ [field]: Boolean(event.data) && this.state.isPlaying })
          break
        case 'time-pos':
          this.lastTime = Number(event.data) || 0
          this.patchState({ [field]: this.lastTime })
          break
        case 'duration':
          this.patchState({ [field]: Number(event.data) || 0 })
          break
        case 'path':
          this.patchState({ [field]: typeof event.data === 'string' ? event.data : null })
          break
      }
      return
    }
    if (event.event === 'file-loaded') {
      // 加载前（启动窗口内）已点暂停：补发 pause=true，且不闪回 isPlaying=true
      const paused = this.desiredPaused
      this.patchState({ buffering: false, mediaLoaded: true, isPlaying: !paused })
      if (paused) {
        void this.ipc.command(['set_property', 'pause', true]).catch(() => {
          // 补发失败时以随后属性变更事件为准
        })
      }
      this.settleLoadWaiter(true)
      return
    }
    if (event.event === 'playback-restart') {
      this.patchState({ buffering: false })
      return
    }
    if (event.event === 'end-file') {
      // 仅自然播完（eof）作为「播放结束」派发；切歌 replace / stop / error 等
      // 同样会产生 end-file，若一并派发会误触发 store.onEnded 自动续播下一首。
      const isEof = event.reason === 'eof'
      const isError = event.reason === 'error'
      const endedPath = this.state.path
      this.patchState({ isPlaying: false, currentTime: 0, mediaLoaded: false })
      if (isError) {
        // 损坏/无法解码文件：上报错误并结束当前加载等待，避免静默停播与幽灵播放态
        const target = this.loadWaiter?.filePath ?? endedPath ?? '音频文件'
        const detail = typeof event.error === 'string' && event.error ? `（${event.error}）` : ''
        this.emitError(`无法加载 ${target}${detail}`)
        if (this.loadWaiter?.filePath === target) this.emitLoadFailed(target, 'decode_error')
        this.settleLoadWaiter(false)
        return
      }
      if (!isEof) return
      // 失败/过期等待由错误分支与顶替逻辑收口；eof 不结算正在等待的新 load
      for (const listener of this.endedListeners) {
        try {
          listener(endedPath)
        } catch {
          // 异常隔离
        }
      }
    }
  }

  /**
   * 加载本地文件：path-auth 白名单校验 → loadfile → 等待 file-loaded / 失败事件。
   * 返回 true 表示 mpv 已真正加载该文件；解码失败 / 超时 / 被后续加载顶替均返回 false。
   * preservePaused：崩溃自愈/回退恢复时保留原暂停意图；普通切歌加载默认清空暂停态（新曲应播放）。
   */
  async load(filePath: string, options: { preservePaused?: boolean } = {}): Promise<boolean> {
    if (!this.isPathAllowed(filePath)) {
      this.emitError(`拒绝加载未授权路径: ${filePath}`)
      this.emitLoadFailed(filePath, 'unauthorized')
      return false
    }
    if (!options.preservePaused) this.desiredPaused = false
    if (!this.state.connected) await this.start()
    // 新请求顶替旧请求：旧 load() 立即以 false 收尾（调用方据此忽略过期结果）
    this.settleLoadWaiter(false)
    const waiter = this.armLoadWaiter(filePath)
    // 先写入加载中状态再发命令：file-loaded 事件可能先于命令 await 续体到达，
    // 不能在 await 之后再回写 mediaLoaded=false 把成功状态覆盖掉。
    this.lastPath = filePath
    this.lastTime = 0
    this.patchState({ path: filePath, currentTime: 0, mediaLoaded: false })
    try {
      await this.ipc.command(['loadfile', filePath, 'replace'])
    } catch (err) {
      if (this.loadWaiter === waiter) {
        this.settleLoadWaiter(false)
        this.emitLoadFailed(filePath, 'command_failed')
      }
      this.emitError(err instanceof Error ? err.message : String(err))
      return false
    }
    return waiter.promise
  }

  async play(): Promise<void> {
    this.desiredPaused = false
    if (!this.state.connected) await this.start()
    if (!this.state.mediaLoaded) {
      // 空闲/停止/异常退出后的 mpv 没有已加载媒体：直接 set pause=false 只会产生
      // 「UI 显示播放中但实际无声」的幽灵态；这里自动按上次曲目重载后再播放。
      const resumePath = this.lastPath ?? this.state.path
      if (!resumePath || !this.isPathAllowed(resumePath)) {
        throw new Error('当前没有已加载的音频，无法播放')
      }
      const ok = await this.load(resumePath, { preservePaused: true })
      if (!ok) throw new Error(`无法恢复播放：${resumePath}`)
    }
    const prev = this.state.isPlaying
    this.patchState({ isPlaying: true })
    try {
      await this.ipc.command(['set_property', 'pause', false])
    } catch (err) {
      this.desiredPaused = !prev
      this.patchState({ isPlaying: prev })
      throw err
    }
  }

  async pause(): Promise<void> {
    // 即使 mpv 尚未连接（启动窗口内）也要记录暂停意图，避免暂停被静默丢弃
    this.desiredPaused = true
    const prev = this.state.isPlaying
    this.patchState({ isPlaying: false })
    if (!this.state.connected) return
    try {
      await this.ipc.command(['set_property', 'pause', true])
    } catch (err) {
      this.desiredPaused = !prev
      this.patchState({ isPlaying: prev })
      throw err
    }
  }

  /** 绝对定位（秒），返回夹紧后的目标时间 */
  async seek(time: number): Promise<number> {
    if (!this.state.connected || !this.state.mediaLoaded) return 0
    const target = Math.max(0, Math.min(this.state.duration > 0 ? this.state.duration : time, time))
    await this.ipc.command(['seek', target, 'absolute+exact'])
    this.patchState({ currentTime: target })
    return target
  }

  /**
   * 设置音量（0~1）。与旧 AudioService 同口径：音量归零即静音；从静音态调大音量会解除静音，
   * 避免「界面已取消静音但 mpv 的 mute 属性仍为 true」导致拖动音量条依旧无声。
   */
  async setVolume(volume: number): Promise<number> {
    const clamped = Math.max(0, Math.min(1, volume))
    const prevVolume = this.state.volume
    const prevMuted = this.state.isMuted
    const prevDesiredVolume = this.desiredVolume
    const prevDesiredMuted = this.desiredMuted
    const nextMuted = clamped === 0
    this.desiredVolume = clamped
    this.desiredMuted = nextMuted
    this.patchState({ volume: clamped, isMuted: nextMuted })
    if (this.state.connected) {
      try {
        await this.ipc.command(['set_property', 'volume', clamped * 100])
        if (nextMuted !== prevDesiredMuted) {
          await this.ipc.command(['set_property', 'mute', nextMuted])
        }
      } catch (err) {
        this.desiredVolume = prevDesiredVolume
        this.desiredMuted = prevDesiredMuted
        this.patchState({ volume: prevVolume, isMuted: prevMuted })
        throw err
      }
    }
    return clamped
  }

  async toggleMute(): Promise<boolean> {
    const muted = !this.desiredMuted
    const prev = this.desiredMuted
    const prevState = this.state.isMuted
    this.desiredMuted = muted
    this.patchState({ isMuted: muted })
    if (this.state.connected) {
      try {
        await this.ipc.command(['set_property', 'mute', muted])
      } catch (err) {
        this.desiredMuted = prev
        this.patchState({ isMuted: prevState })
        throw err
      }
    }
    return muted
  }

  /**
   * 跨淡出音量包络（渲染层 MpvAudioService 驱动）：按系数缩放期望音量直接写
   * mpv volume 属性，实现曲尾淡出 / 曲头淡入。
   *
   * 与 setVolume 的关键差异：不修改 desiredVolume / 影子状态 volume——
   * 包络只是临时收放软音量，崩溃重启重放的仍是用户期望音量；
   * 包络进行中（factor < 1）抑制 volume 属性广播，UI 音量条不跟随抖动。
   * factor = 1 表示包络结束，恢复满音量并解除抑制。
   */
  async setFadeVolume(factor: number): Promise<void> {
    const f = Math.max(0, Math.min(1, factor))
    if (!this.state.connected) return
    this.fadeVolumeActive = f < 1
    try {
      await this.ipc.command(['set_property', 'volume', Math.round(this.desiredVolume * 100 * f)])
    } catch {
      // 包络写入失败不影响播放：下一次时间轴广播会继续驱动
    }
  }

  /**
   * 设置音频滤镜图（lavfi）；传 null 清空 af，实现 EQ 关闭档真旁路。
   * mpv 未启动时直接忽略：EQ 状态由加载流程在 start 之后统一 applyEq 下发，不在启动期抢跑拉起进程。
   */
  async setAudioFilter(graph: string | null): Promise<void> {
    if (!this.state.connected) return
    await this.ipc.command(['set_property', 'af', graph ? `lavfi=[${graph}]` : []])
  }

  /** 读取当前输出音频参数（采样率/位深/声道），用于诊断是否重采样 */
  async getAudioParams(): Promise<Record<string, unknown> | null> {
    if (!this.state.connected) return null
    try {
      return (await this.ipc.command(['get_property', 'audio-params'])) as Record<string, unknown>
    } catch {
      return null
    }
  }

  /**
   * 调度 mpv 崩溃自愈的退避重启（handleUnexpectedExit 用）。
   * 定时器 unref，避免「待重启定时器」在应用退出阶段把 Node 事件循环挂住，
   * 导致 Playwright app.close() 60s 内等不到进程退出（E2E 收尾超时的根因）。
   * stop() 仍会 clearTimeout 该定时器，正常退出语义不变。
   */
  private scheduleRestart(delayMs: number, task: () => Promise<void>): void {
    const t: ReturnType<typeof setTimeout> = setTimeout(() => {
      this.restartTimer = null
      void task()
    }, delayMs)
    t.unref?.()
    this.restartTimer = t
  }

  /** 非预期退出：清理 IPC 并按退避策略重启、恢复上次曲目 */
  private handleUnexpectedExit(reason: string): void {
    // child 已置空说明同一次退出的 error/exit/IPC 关闭事件已处理过，防重入
    if (this.intentionalStop || !this.child) return
    this.ipc.close()
    try {
      this.child.kill()
    } catch {
      // 进程已退出，忽略
    }
    this.child = null
    this.patchState({ connected: false, isPlaying: false, mediaLoaded: false, path: null })
    this.settleLoadWaiter(false)
    if (this.restartCount >= this.maxRestarts) {
      this.emitError(`mpv 重启已达上限（${this.maxRestarts}）: ${reason}`)
      return
    }
    if (this.restartTimer) clearTimeout(this.restartTimer)
    const delay = this.restartDelayMs * (this.restartCount + 1)
    this.restartCount++
    this.scheduleRestart(delay, () =>
      this.start()
        .then(async () => {
          if (this.lastPath && this.isPathAllowed(this.lastPath)) {
            // 恢复曲目与进度：load 会把 lastTime 归零，先捕获再 seek；保留崩溃前的暂停意图
            const resumeTime = this.lastTime
            await this.load(this.lastPath, { preservePaused: true })
            if (resumeTime > 0) await this.seek(resumeTime)
          }
        })
        .catch(() => {
          // start() 内部已上报错误并再次触发自愈
        }),
    )
  }

  /** 优雅停止：先发 quit，超时后强杀；不触发自愈 */
  async stop(): Promise<void> {
    this.intentionalStop = true
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    if (this.quitTimer) {
      clearTimeout(this.quitTimer)
      this.quitTimer = null
    }
    const child = this.child
    this.child = null
    this.settleLoadWaiter(false)
    this.patchState({ connected: false, isPlaying: false, mediaLoaded: false, path: null })
    if (!child) return
    if (child.exitCode !== null || child.killed) {
      this.ipc.close()
      return
    }
    try {
      // 先发 quit 再关 IPC，否则命令会因连接已关闭直接失败
      await this.ipc.command(['quit'])
    } catch {
      // 进程可能已退出，忽略
    }
    this.ipc.close()
    await new Promise<void>((resolve) => {
      // unref：强杀兜底定时器不挂住事件循环。will-quit 路径下 shutdownMpvManager
      // 是 fire-and-forget（R4 不 preventDefault 拦截），主进程可在 1s 兜底跑完前
      // 正常退出；mpv 子进程随父进程退出被 OS 回收（Windows Job Object / 句柄继承）。
      // E2E 场景 child 通常已随 quit 命令退出（exit 事件先触发 clearTimeout），
      // 不会真的用到 1s 强杀，更不影响收尾速度。
      const t: ReturnType<typeof setTimeout> = setTimeout(() => {
        if (child.exitCode === null) child.kill()
        this.quitTimer = null
        resolve()
      }, QUIT_GRACE_MS)
      t.unref?.()
      this.quitTimer = t
      child.once('exit', () => {
        if (this.quitTimer) clearTimeout(this.quitTimer)
        this.quitTimer = null
        resolve()
      })
    })
  }
}
