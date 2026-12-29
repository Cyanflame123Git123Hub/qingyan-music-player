/**
 * SpectrumBackgroundPlugin - 频谱背景可视化插件（v2.2）
 *
 * 把「实时频谱可视化」封装成一个可调用插件：
 * - 独立持久化背景效果参数（opacity / barCount），与 StatsPlugin 同一套 sandbox.storage 范式；
 * - 暴露 getBackgroundConfig / setBackgroundConfig 公共 API，
 *   任意页面或组件通过 PluginManager 调用「把可视化作为背景」的能力；
 * - 插件只做效果参数封装，不直接订阅音频（播放态由 hostEvents 统一广播，
 *   UI 渲染入口 VisualizerBackground 负责按插件启停 / 配置变化实时刷新）。
 *
 * 分工：本插件只负责「效果封装与参数」（纯 TS，不渲染 JSX）；
 * React 侧的渲染入口是 VisualizerBackground 组件（读本插件配置 + uiStore 模式 + settings 开关）。
 */

import { BasePlugin } from './PluginBase'
import type { SpectrumMode } from '@/stores/uiStore'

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
  constructor() {
    super({
      id: 'spectrum-background',
      name: '频谱背景',
      version: '2.2.0',
      description: '把实时频谱可视化封装为可调用插件，可挂载到任意页面作为背景',
      author: 'Music Player Team',
      icon: '🌊',
      // 仅封装效果参数，不读取音频，也不广播事件
      permissions: [],
      configSchema: {
        opacity: { type: 'number', default: DEFAULT_CONFIG.opacity, label: '背景不透明度', min: 0.1, max: 0.9, step: 0.05 },
        barCount: { type: 'number', default: DEFAULT_CONFIG.barCount, label: '背景频谱柱数', min: 16, max: 160, step: 1 },
      },
    })
  }

  async onUninstall(): Promise<void> {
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

  /** 背景模式：由宿主经上下文注入 uiStore.spectrumMode（单一真源），插件不直接依赖 store */
  getMode(): SpectrumMode {
    return (this._app?.getSpectrumMode?.() as SpectrumMode | undefined) ?? 'particles'
  }
}

export default SpectrumBackgroundPlugin
