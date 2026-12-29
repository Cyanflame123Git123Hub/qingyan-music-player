/**
 * 插件配置 / 数据导出包类型
 *
 * 仅打包插件配置（sandbox.storage 的 config 键）与其他沙盒存储数据为 JSON，
 * 不包含任何可执行代码；导入时只写入已注册插件的数据，不加载外部插件包。
 */

/** 插件数据导出包魔数 */
export const PLUGIN_DATA_FORMAT = 'qy-plugin-data'
/** 导出包格式版本（结构不兼容变更时 +1） */
export const PLUGIN_DATA_FORMAT_VERSION = 1

/** 单个插件的数据条目 */
export interface PluginDataEntry {
  /** 插件 id（须符合 manifest 的 id 规则） */
  id: string
  /** 展示名（仅便于阅读，导入时忽略） */
  name?: string
  /** 导出时插件版本（仅便于阅读，导入时忽略） */
  version?: string
  /** 插件配置（来自 sandbox.storage 的 config 键） */
  config: Record<string, unknown>
  /** 插件沙盒存储的其他数据键（不含 config） */
  storage: Record<string, unknown>
}

/** 插件数据导出包（JSON 落盘内容） */
export interface PluginDataPackage {
  format: typeof PLUGIN_DATA_FORMAT
  version: number
  exportedAt: string
  plugins: PluginDataEntry[]
}

/** 插件数据导入结果统计 */
export interface PluginDataImportStats {
  /** 实际写入数据的插件数 */
  pluginsApplied: number
  /** 成功写入的配置项数量 */
  configKeysApplied: number
  /** 成功写入的存储键数量 */
  storageKeysApplied: number
  /** 本机未安装 / 已移除而跳过的插件 id */
  skippedPlugins: string[]
  /** 类型不符或越界被拒的配置键（`pluginId.key`） */
  rejectedConfigKeys: string[]
}

export interface PluginDataImportResult {
  ok: boolean
  errors: string[]
  stats: PluginDataImportStats
}
