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

import { useEffect, useState } from 'react'
import { useSettingsStore } from '@/stores/settingsStore'
import { SpectrumVisualizer } from './views/SpectrumVisualizer'
import { PluginManager } from '@/plugins/PluginManager'
import { SpectrumBackgroundPlugin, type BackgroundVisualizerConfig } from '@/plugins/SpectrumBackgroundPlugin'
import { SystemEvent } from '@/plugins/interfaces'
import { usePluginEvent } from '@/hooks/usePluginEvent'

/** 兜底默认值（插件未注册 / 未加载时回落，与插件 DEFAULT_CONFIG 对齐） */
const FALLBACK_CONFIG: BackgroundVisualizerConfig = { opacity: 0.35, barCount: 72 }
const PLUGIN_ID = 'spectrum-background'

/** 读取当前背景配置（插件可用时取插件持久化值，否则回落默认） */
function readBackgroundConfig(): BackgroundVisualizerConfig {
  const plugin = PluginManager.getInstance().getPlugin<SpectrumBackgroundPlugin>(PLUGIN_ID)
  return plugin ? plugin.getBackgroundConfig() : FALLBACK_CONFIG
}

/** 值相等时复用旧对象：onStateChange 与 plugin:configChanged 同时到达时只触发一次真实重渲染 */
function mergeBackgroundConfig(
  prev: BackgroundVisualizerConfig,
  next: BackgroundVisualizerConfig,
): BackgroundVisualizerConfig {
  // 浅比较全部字段（而非写死 opacity/barCount），未来 configSchema 新增字段也能正确去重
  const prevKeys = Object.keys(prev) as Array<keyof BackgroundVisualizerConfig>
  const nextKeys = Object.keys(next) as Array<keyof BackgroundVisualizerConfig>
  if (prevKeys.length !== nextKeys.length) return next
  for (const key of nextKeys) {
    if (prev[key] !== next[key]) return next
  }
  return prev
}

export function VisualizerBackground() {
  const enabled = useSettingsStore((s) => s.spectrumBackgroundEnabled)
  const accentColor = useSettingsStore((s) => s.accentColor)
  const pm = PluginManager.getInstance()
  // 插件启用状态与配置都需随「设置 → 插件」变化实时生效：
  // 只读一次挂载时快照会让停用开关看起来无效（背景照常渲染）。
  const [pluginEnabled, setPluginEnabled] = useState(() => pm.isEnabled(PLUGIN_ID))
  const [config, setConfig] = useState<BackgroundVisualizerConfig>(readBackgroundConfig)
  useEffect(() => {
    const sync = () => {
      setPluginEnabled(PluginManager.getInstance().isEnabled(PLUGIN_ID))
      // 配置保存也会触发 onStateChange；与配置事件同值时引用相等，React 直接跳过重渲染
      setConfig((prev) => mergeBackgroundConfig(prev, readBackgroundConfig()))
    }
    sync()
    return PluginManager.getInstance().onStateChange(sync)
  }, [])
  // 事件总线消费：设置页修改插件配置后实时更新背景参数（真实消费 PLUGIN_CONFIG_CHANGED）
  usePluginEvent(SystemEvent.PLUGIN_CONFIG_CHANGED, (data) => {
    const payload = data as { pluginId?: string } | null
    if (payload?.pluginId === PLUGIN_ID) {
      setConfig((prev) => mergeBackgroundConfig(prev, readBackgroundConfig()))
    }
  })

  if (!enabled || !pluginEnabled) return null

  return (
    <div
      aria-hidden
      style={{
        position: 'absolute',
        inset: 0,
        zIndex: 1,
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
