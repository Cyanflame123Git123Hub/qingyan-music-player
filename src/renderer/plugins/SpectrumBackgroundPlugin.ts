/**
 * SpectrumBackgroundPlugin - 频谱背景可视化插件（v2.1）
 *
 * 把「实时频谱可视化」封装成一个可调用插件：
 * - 独立持久化背景效果参数（opacity / barCount），与 StatsPlugin 同一套 sandbox.storage 范式；
 * - 暴露 getBackgroundConfig / setBackgroundConfig / isBackgroundActive 公共 API，
 *   任意页面或组件通过 PluginManager 调用「把可视化作为背景」的能力；
 * - onEnable 订阅音频 play/pause 事件并向插件事件总线广播，供其他插件感知背景状态。
 *
 * 分工：本插件只负责「效果封装与参数」（纯 TS，不渲染 JSX）；
 * React 侧的渲染入口是 VisualizerBackground 组件（读本插件配置 + uiStore 模式 + settings 开关）。
 */

import { BasePlugin } from './PluginBase'
import { SystemEvent } from './interfaces'
import { useUIStore, type SpectrumMode } from '@/stores/uiStore'

export interface BackgroundVisualizerConfig {
  /** 背景频谱不透明度 0.1–0.9（背景层默认克制，避免喧宾夺主） */
  opacity: number
  /** 背景频谱柱数（全屏背景用较多柱体更细腻） */
  barCount: number
}

const DEFAULT_CONFIG: BackgroundVisualizerConfig = {
  opacity: 0.35,
  barCount: 72,
}

export class SpectrumBackgroundPlugin extends BasePlugin {
  private _unsubscribes: Array<() => void> = []

  constructor() {
    super({
      id: 'spectrum-background',
      name: '频谱背景',
      version: '2.1.0',
      description: '把实时频谱可视化封装为可调用插件，可挂载到任意页面作为背景',
      author: 'Music Player Team',
      icon: '🌊',
      permissions: ['read:audio'],
      capabilities: ['ui.background'],
      configSchema: {
        opacity: { type: 'number', default: DEFAULT_CONFIG.opacity, label: '背景不透明度' },
        barCount: { type: 'number', default: DEFAULT_CONFIG.barCount, label: '背景频谱柱数' },
      },
    })
  }

  async onEnable(): Promise<void> {
    const audio = this._app?.audio
    if (!audio) return
    // 多订阅者安全：记录退订函数，onDisable 时逐个解除（与 StatsPlugin 同范式）
    this._unsubscribes.push(audio.onPlay(() => this.emit(SystemEvent.AUDIO_PLAY)))
    this._unsubscribes.push(audio.onPause(() => this.emit(SystemEvent.AUDIO_PAUSE)))
  }

  async onDisable(): Promise<void> {
    for (const unsubscribe of this._unsubscribes) unsubscribe()
    this._unsubscribes = []
  }

  async onUninstall(): Promise<void> {
    await this.onDisable()
    this.sandbox.storage.clear()
  }

  // ======================================================================
  // 公共 API（任意页面 / 组件 / 其他插件可调用）
  // ======================================================================

  /** 背景效果参数（深拷贝，调用方修改不污染插件内部）；缺省回落默认值 */
  getBackgroundConfig(): BackgroundVisualizerConfig {
    const saved = this.sandbox.storage.get<Partial<BackgroundVisualizerConfig>>('config')
    const opacity =
      typeof saved?.opacity === 'number' && saved.opacity > 0 && saved.opacity <= 1
        ? Math.max(0.1, Math.min(0.9, saved.opacity))
        : DEFAULT_CONFIG.opacity
    const barCount =
      typeof saved?.barCount === 'number' && saved.barCount > 0
        ? Math.round(Math.max(16, Math.min(160, saved.barCount)))
        : DEFAULT_CONFIG.barCount
    return { opacity, barCount }
  }

  /** 更新背景效果参数（clamp 到合法区间后持久化） */
  setBackgroundConfig(patch: Partial<BackgroundVisualizerConfig>): BackgroundVisualizerConfig {
    const current = this.getBackgroundConfig()
    const next: BackgroundVisualizerConfig = {
      opacity: patch.opacity !== undefined ? Math.max(0.1, Math.min(0.9, patch.opacity)) : current.opacity,
      barCount: patch.barCount !== undefined ? Math.round(Math.max(16, Math.min(160, patch.barCount))) : current.barCount,
    }
    this.sandbox.storage.set('config', next)
    return next
  }

  /** 背景是否激活：有音频在播放即驱动背景律动（开关由 settings.spectrumBackgroundEnabled 独立控制） */
  isBackgroundActive(): boolean {
    return !!this._app?.audio.getSnapshot().isPlaying
  }

  /** 背景模式：委托 uiStore.spectrumMode（单一真源），供调用方通过插件统一入口读取 */
  getMode(): SpectrumMode {
    return useUIStore.getState().spectrumMode
  }
}

export default SpectrumBackgroundPlugin
