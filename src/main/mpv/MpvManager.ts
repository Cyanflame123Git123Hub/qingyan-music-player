/**
 * MPV 播放管理器（E1）
 *
 * 主进程唯一持有 MpvController 与 SpectrumBridge，向所有渲染窗口广播
 * 状态 / 结束 / 错误 / 频谱帧。渲染侧只经 IPC 调用，不直接触碰音频链路。
 *
 * 安全：文件路径白名单由 MpvController.load 强制校验，本层不再放宽。
 * 频谱：默认开启以兼容尚未切换订阅帧的现有可视化；E2 接入后按订阅者按需启停。
 */

import { BrowserWindow } from 'electron'
import { MpvController, type MpvAudioDevice, type MpvAudioOutputOptions, type MpvStateSnapshot } from './MpvController'
import { SpectrumBridge, type SpectrumFrame } from './SpectrumBridge'

export interface MpvIpcState extends MpvStateSnapshot {
  readonly engine: 'mpv'
  readonly audioOutput: MpvAudioOutputOptions
  readonly spectrumEnabled: boolean
}

export type MpvBroadcast = (channel: string, data: unknown) => void

export interface MpvManagerOptions {
  controller?: MpvController
  bridge?: SpectrumBridge
  broadcast?: MpvBroadcast
  audioOutput?: MpvAudioOutputOptions
  spectrumEnabled?: boolean
}

const defaultBroadcast: MpvBroadcast = (channel, data) => {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send(channel, data)
    }
  }
}

export class MpvManager {
  private readonly controller: MpvController
  private readonly bridge: SpectrumBridge
  private readonly broadcast: MpvBroadcast
  private audioOutput: MpvAudioOutputOptions
  private spectrumEnabled: boolean
  private activePath: string | null = null

  constructor(options: MpvManagerOptions = {}) {
    this.audioOutput = options.audioOutput ?? {}
    this.spectrumEnabled = options.spectrumEnabled ?? true
    this.broadcast = options.broadcast ?? defaultBroadcast
    this.controller = options.controller ?? new MpvController({ audioOutput: this.audioOutput })
    // 频谱支路复用主实例解析到的 mpv 二进制（F4：不再随包 ffmpeg）
    this.bridge = options.bridge ?? new SpectrumBridge({ mpvPath: this.controller.getBinaryPath() })

    this.controller.onStateChange(() => this.broadcastState())
    this.controller.onEnded((path) => {
      this.bridge.stop()
      this.activePath = null
      this.broadcast('mpv:ended', { path })
    })
    this.controller.onError((message) => this.broadcast('mpv:error', message))
    // R2：加载失败终态事件（拒绝授权 / 命令失败 / 超时 / 解码错误），
    // 渲染层据此复位播放态，避免「UI 显示播放中但实际未加载」的幽灵态
    this.controller.onLoadFailed((path, reason) => {
      this.broadcast('mpv:load-failed', { path, reason })
    })
    this.bridge.onFrame((frame: SpectrumFrame) => {
      if (this.spectrumEnabled) this.broadcast('mpv:spectrum', frame)
    })
  }

  getState(): MpvIpcState {
    return {
      ...this.controller.getState(),
      engine: 'mpv',
      audioOutput: typeof this.controller.getAudioOutput === 'function'
        ? this.controller.getAudioOutput()
        : this.audioOutput,
      spectrumEnabled: this.spectrumEnabled,
    }
  }

  getController(): MpvController {
    return this.controller
  }

  private broadcastState(): void {
    this.broadcast('mpv:state', this.getState())
  }

  /** 频谱按需启停：关闭时立即停解码子进程与定时器，零开销 */
  setSpectrumEnabled(enabled: boolean): void {
    this.spectrumEnabled = Boolean(enabled)
    if (!this.spectrumEnabled) {
      this.bridge.stop()
    } else if (this.activePath) {
      this.bridge.start(this.activePath, () => this.controller.getState().currentTime)
    }
    this.broadcastState()
  }

  /** 探测可用 WASAPI 输出设备（设置页下拉） */
  getAudioDevices(): MpvAudioDevice[] {
    return this.controller.listAudioDevices()
  }

  /** 更新音频输出配置；mpv 进程已运行时按新参数重启并恢复原曲目与进度 */
  async setAudioOutput(options: MpvAudioOutputOptions): Promise<void> {
    this.audioOutput = { ...options }
    await this.controller.setAudioOutput(options)
    this.broadcastState()
  }

  async load(filePath: string): Promise<boolean> {
    const ok = await this.controller.load(filePath)
    if (!ok) return false
    this.activePath = filePath
    if (this.spectrumEnabled) {
      this.bridge.start(filePath, () => this.controller.getState().currentTime)
    }
    this.broadcastState()
    return true
  }

  async play(): Promise<boolean> {
    await this.controller.play()
    this.broadcastState()
    return true
  }

  async pause(): Promise<void> {
    await this.controller.pause()
    this.broadcastState()
  }

  async seek(time: number): Promise<number> {
    const target = await this.controller.seek(time)
    this.broadcastState()
    return target
  }

  async setVolume(volume: number): Promise<number> {
    const value = await this.controller.setVolume(volume)
    this.broadcastState()
    return value
  }

  async toggleMute(): Promise<boolean> {
    const muted = await this.controller.toggleMute()
    this.broadcastState()
    return muted
  }

  /**
   * 跨淡出音量包络（渲染层跨淡出驱动）：不广播状态——包络刻意不回写
   * 影子状态音量，广播反而会把抖动值推给 UI。
   */
  async setFadeVolume(factor: number): Promise<void> {
    await this.controller.setFadeVolume(factor)
  }

  /** 设置 EQ 滤镜图；传 null 清空 af 实现真旁路 */
  async setEq(graph: string | null): Promise<void> {
    await this.controller.setAudioFilter(graph)
  }

  async getAudioParams(): Promise<Record<string, unknown> | null> {
    return this.controller.getAudioParams()
  }

  async stop(): Promise<void> {
    this.bridge.stop()
    this.activePath = null
    await this.controller.stop()
  }

  /**
   * 重启频谱支路（R1：系统休眠/恢复后，频谱 mpv 编码子进程会随宿主进程一起失效，
   * 需重对齐解码）。仅当频谱开启且有活动曲目时重建；无活动曲目时仅停旧支路。
   * 与 controller 的设备/进程重启解耦：本方法不触碰主 mpv 实例，只重建解码支路。
   */
  restartSpectrumBridge(): void {
    if (!this.spectrumEnabled) {
      this.bridge.stop()
      return
    }
    if (this.activePath) {
      this.bridge.start(this.activePath, () => this.controller.getState().currentTime)
    } else {
      this.bridge.stop()
    }
  }
}

let instance: MpvManager | null = null

/** 获取主进程单例；首次调用时创建（mpv 进程按需拉起，不在 app ready 时立即占设备） */
export function getMpvManager(): MpvManager {
  if (!instance) instance = new MpvManager()
  return instance
}

/** 退出前优雅停止 mpv 与频谱支路 */
export async function shutdownMpvManager(): Promise<void> {
  const current = instance
  instance = null
  if (current) await current.stop()
}
