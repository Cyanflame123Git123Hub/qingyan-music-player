/**
 * ResumePlugin - 断点续播插件（v2.0）
 */

import { BasePlugin } from './PluginBase'
import { useSettingsStore } from '@/stores/settingsStore'

interface ResumeData {
  songPath: string | null
  position: number
  savedAt: number
}

export class ResumePlugin extends BasePlugin {
  private data: ResumeData = { songPath: null, position: 0, savedAt: 0 }
  private timerId: number | null = null
  /** P2-6：记录上次存档的 position；仅当变化超过 SAVE_INTERVAL 对应秒数才写盘，
   *  避免每秒同步 localStorage I/O（Electron 下走 leveldb） */
  private lastSavedPosition = 0
  /** 存档间隔（秒）：10s 内重复写盘无意义，进度条刷新不影响精度 */
  private static readonly SAVE_INTERVAL_SEC = 10

  constructor() {
    super({
      id: 'resume',
      name: '断点续播',
      version: '2.0.0',
      description: '记住播放位置，支持自动恢复',
      author: 'Music Player Team',
      icon: '⏯️',
      permissions: ['read:audio', 'control:audio'],
      capabilities: ['settings.panel'],
      configSchema: {
        enabled: { type: 'boolean', default: true, label: '启用续播' },
        thresholdSeconds: { type: 'number', default: 5, label: '恢复阈值（秒）' },
        autoResume: { type: 'boolean', default: true, label: '自动恢复' },
      },
    })
  }

  async onLoad(): Promise<void> {
    const saved = this.sandbox.storage.get<ResumeData>('resume')
    if (saved) this.data = saved
  }

  async onEnable(): Promise<void> {
    if (!this.getConfig<boolean>('enabled', true)) return
    // P2-6：节流存档——仍每秒采样进度（保证 UI 精度），但仅当 position 与上次存档差值
    // 超过 SAVE_INTERVAL_SEC 时才真正写 localStorage，避免持续播放时每秒一次同步磁盘 I/O。
    this.timerId = this.sandbox.timers.setInterval(() => this._savePosition(), 1000)
  }

  async onDisable(): Promise<void> {
    if (this.timerId !== null) {
      this.sandbox.timers.clearInterval(this.timerId)
      this.timerId = null
    }
    this._save()
  }

  async onUninstall(): Promise<void> {
    await this.onDisable()
    this.sandbox.storage.clear()
  }

  /** 检查是否可以恢复 */
  checkResume(currentSongPath: string): { canResume: boolean; position: number } {
    if (!this.getConfig<boolean>('enabled', true)) return { canResume: false, position: 0 }
    const threshold = this.getConfig<number>('thresholdSeconds', 5)
    const canResume = this.data.songPath === currentSongPath && this.data.position > threshold
    return { canResume, position: canResume ? this.data.position : 0 }
  }

  clearPosition(): void {
    this.data = { songPath: null, position: 0, savedAt: 0 }
    this.lastSavedPosition = 0
    this._save()
  }

  private _savePosition(): void {
    const snap = this._app?.audio.getSnapshot()
    const song = snap?.song ?? null
    const currentTime = snap?.currentTime
    if (!song?.path || currentTime === undefined) return
    this.data = { songPath: song.path, position: currentTime, savedAt: Date.now() }
    // P2-6：仅在 position 与上次存档差值超过 SAVE_INTERVAL_SEC 时写盘，
    // 持续播放时降低 localStorage 同步 I/O 频率
    if (Math.abs(currentTime - this.lastSavedPosition) < ResumePlugin.SAVE_INTERVAL_SEC) return
    this.lastSavedPosition = currentTime
    this._save()
  }

  private _save(): void {
    this.sandbox.storage.set('resume', this.data)
  }

  /**
   * 自动恢复到上次播放位置。
   * 仅在启用 autoResume 时直接 seek；否则返回 false，由 UI 层自行决定是否提示用户。
   * 注意：之前因注释与代码逻辑矛盾被误判为失效；实际 bug 是该方法从未被调用。
   * 现在由 audioStore 的 songLoadedHook 在每次 load 完成后触发本方法。
   */
  async resumePlayback(): Promise<boolean> {
    // P0-B: 尊重用户的"记住最后播放位置"开关 —— 关闭时不自动续播
    if (!useSettingsStore.getState().rememberLastPosition) return false
    if (!this.data.songPath) return false
    const autoResume = this.getConfig<boolean>('autoResume', true)
    if (!autoResume) {
      // 用户未启用自动恢复，交由 UI 层处理（如需弹确认框可在此触发事件）
      return false
    }
    // 通过 _app.resumeFromPosition 在主播放器中执行 seek
    if (this._app?.resumeFromPosition) {
      return this._app.resumeFromPosition(this.data.songPath, this.data.position)
    }
    return false
  }
}
