/**
 * VisualizerBackground - 频谱背景可视化层（可调用插件的渲染入口）
 *
 * 机制（参照 DynamicBackground 的背景层范式）：
 * - 总开关：settings.spectrumBackgroundEnabled（默认开启；关闭时不渲染，回落主题默认背景）；
 * - 效果参数：委托 SpectrumBackgroundPlugin.getBackgroundConfig()（opacity / barCount，
 *   插件独立持久化，任意调用方经插件系统统一读写）；
 * - 渲染：裸 SpectrumVisualizer（chrome=false 隐藏全部角标、pointerEvents=none 不拦截交互），
 *   铺满容器作为背景层，z-index 介于封面背景与主内容之间；
 * - 单一真源：显示模式读 uiStore.spectrumMode（与可视化页共享），accentColor 跟随主题。
 *
 * 任意页面可直接 <VisualizerBackground /> 挂载；Shell 挂一次即覆盖全部视图。
 */

import { useState } from 'react'
import { useSettingsStore } from '@/stores/settingsStore'
import { SpectrumVisualizer } from './views/SpectrumVisualizer'
import { PluginManager } from '@/plugins/PluginManager'
import { SpectrumBackgroundPlugin, type BackgroundVisualizerConfig } from '@/plugins/SpectrumBackgroundPlugin'

/** 兜底默认值（插件未注册 / 未加载时回落，与插件 DEFAULT_CONFIG 对齐） */
const FALLBACK_CONFIG: BackgroundVisualizerConfig = { opacity: 0.35, barCount: 72 }

/** 读取当前背景配置（插件可用时取插件持久化值，否则回落默认） */
function readBackgroundConfig(): BackgroundVisualizerConfig {
  const plugin = PluginManager.getInstance().getPlugin<SpectrumBackgroundPlugin>('spectrum-background')
  return plugin ? plugin.getBackgroundConfig() : FALLBACK_CONFIG
}

export function VisualizerBackground() {
  const enabled = useSettingsStore((s) => s.spectrumBackgroundEnabled)
  const accentColor = useSettingsStore((s) => s.accentColor)
  // 挂载时读取一次插件配置；调用方后续经插件 setBackgroundConfig 的变更在下次挂载时生效（配置默认与 FALLBACK 一致，无 UI 直改时永远取默认）
  const [config] = useState<BackgroundVisualizerConfig>(readBackgroundConfig)

  if (!enabled) return null

  return (
    <div
      aria-hidden
      style={{
        position: 'absolute',
        inset: 0,
        zIndex: 0,
        overflow: 'hidden',
        pointerEvents: 'none',
        contain: 'strict',
        opacity: config.opacity,
      }}
    >
      <SpectrumVisualizer
        height="100%"
        // 根 div 撑满父（inset:0 容器）：canvas 的 height:100% 在父高度 auto 时会塌陷为 0，
        // 显式给根 div 设 height:100% 让画布真正铺满背景层（修复"背景频谱空白"）
        style={{ height: '100%', display: 'flex', alignItems: 'stretch' }}
        barCount={config.barCount}
        color={accentColor}
        chrome={false}
        pointerEvents="none"
        ariaLabel="频谱背景"
      />
    </div>
  )
}

export default VisualizerBackground
