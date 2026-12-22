/**
 * Plugin Registry - 内置插件注册表
 */

import { PluginManager } from './PluginManager'
import { StatsPlugin } from './StatsPlugin'
import { ResumePlugin } from './ResumePlugin'
import { SpectrumBackgroundPlugin } from './SpectrumBackgroundPlugin'

/**
 * 注册所有内置插件
 */
export function registerBuiltinPlugins(pm: PluginManager): void {
  const plugins = [
    new StatsPlugin(),
    new ResumePlugin(),
    new SpectrumBackgroundPlugin(),
  ]

  const result = pm.registerAll(plugins)
  // eslint-disable-next-line no-console -- 启动时一次性注册摘要，便于排查插件加载情况
  console.log(`[PluginRegistry] Registered ${result.registered.length} plugins, ${result.failed.length} failed`)
  if (result.failed.length > 0) {
    console.warn('[PluginRegistry] Failed plugins:', result.failed)
  }
}

export const BUILTIN_PLUGINS = [StatsPlugin, ResumePlugin, SpectrumBackgroundPlugin]
