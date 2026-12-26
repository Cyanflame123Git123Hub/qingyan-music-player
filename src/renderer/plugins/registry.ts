/**
 * Plugin Registry - 内置插件注册表
 */

import { Logger } from '@/utils/logger'
import { PluginManager } from './PluginManager'
import { StatsPlugin } from './StatsPlugin'
import { ResumePlugin } from './ResumePlugin'
import { SpectrumBackgroundPlugin } from './SpectrumBackgroundPlugin'

const logger = Logger.get('PluginRegistry')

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
  logger.info(`Registered ${result.registered.length} plugins, ${result.failed.length} failed`)
  if (result.failed.length > 0) {
    logger.warn('Failed plugins:', result.failed)
  }
}

export const BUILTIN_PLUGINS = [StatsPlugin, ResumePlugin, SpectrumBackgroundPlugin]
