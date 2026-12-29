/**
 * Plugin Registry - 随包插件自动发现与安装
 *
 * C4：不再硬编码插件清单。使用 `import.meta.glob('./*Plugin.ts')` 自动发现随包编译的
 * 所有插件文件（导出 BasePlugin 子类的 `*Plugin.ts`），在设置页统一支持启用 / 移除 /
 * 重新安装。受 CSP（禁止 unsafe-eval / 远程脚本）与 B1 信任模型约束，运行期不加载
 * 外部 JS 插件包；第三方插件需先具备签名与隔离能力后再扩展加载器。
 */

import { Logger } from '@/utils/logger'
import { BasePlugin } from './PluginBase'
import { PluginManager, type PluginInstallResult } from './PluginManager'

const logger = Logger.get('PluginRegistry')

type PluginCtor = new () => BasePlugin

function isPluginCtor(value: unknown): value is PluginCtor {
  return typeof value === 'function' && value.prototype instanceof BasePlugin
}

/** 自动发现 plugins/ 下所有 *Plugin.ts 导出的 BasePlugin 子类 */
function discoverPluginClasses(): PluginCtor[] {
  const modules = import.meta.glob<Record<string, unknown>>('./*Plugin.ts', { eager: true })
  const found: PluginCtor[] = []
  for (const mod of Object.values(modules)) {
    for (const value of Object.values(mod)) {
      if (isPluginCtor(value) && !found.includes(value)) found.push(value)
    }
  }
  return found
}

interface BuiltinPluginEntry {
  Ctor: PluginCtor
  id: string
  name: string
  core: boolean
}

// 读取 manifest 元数据并稳定排序：核心插件优先，其余按 id
const BUILTIN_ENTRIES: BuiltinPluginEntry[] = discoverPluginClasses()
  .map((Ctor) => {
    const manifest = new Ctor().manifest
    return { Ctor, id: manifest.id, name: manifest.name, core: manifest.core === true }
  })
  .sort((a, b) => Number(b.core) - Number(a.core) || a.id.localeCompare(b.id))

/** 自动发现的内置插件构造器（兼容既有导出） */
export const BUILTIN_PLUGINS: PluginCtor[] = BUILTIN_ENTRIES.map((entry) => entry.Ctor)

/**
 * 注册所有内置插件
 * 已被用户移除（持久化在 uninstalledPlugins）的内置插件会跳过注册，
 * 可在设置页通过 installBuiltinPlugin 重新安装。
 */
export function registerBuiltinPlugins(pm: PluginManager): void {
  const plugins = BUILTIN_ENTRIES
    .filter((entry) => !pm.isUninstalled(entry.id))
    .map((entry) => new entry.Ctor())

  const result = pm.registerAll(plugins)
  logger.info(`Registered ${result.registered.length} plugins, ${result.failed.length} failed`)
  if (result.failed.length > 0) {
    logger.warn('Failed plugins:', result.failed)
  }
}

/** 内置插件元数据（供设置页展示已移除的内置插件并可重新安装） */
export function getBuiltinPluginsInfo(): Array<{ id: string; name: string }> {
  return BUILTIN_ENTRIES.map((entry) => ({ id: entry.id, name: entry.name }))
}

/** 重新安装内置插件（清除移除标记 → 注册 → 自动启用） */
export async function installBuiltinPlugin(
  pm: PluginManager,
  pluginId: string,
): Promise<PluginInstallResult> {
  const entry = BUILTIN_ENTRIES.find((item) => item.id === pluginId)
  if (!entry) return { ok: false, installed: false, enabled: false, error: `未知内置插件：${pluginId}` }
  return pm.install(new entry.Ctor())
}
