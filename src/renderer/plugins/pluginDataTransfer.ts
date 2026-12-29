/**
 * pluginDataTransfer - 插件配置 / 沙盒数据导出导入（宿主胶水层）
 *
 * 范围：
 * - 导出：遍历当前已注册插件，打包各自 sandbox.storage 中的配置（`config` 键）
 *   与其他存储键为 JSON 导出包（不包含可执行代码）；
 * - 导入：严格校验包结构与 JSON 值（拒绝保留键 / 原型污染 / 非法 id / 重复 id），
 *   仅写入本机已注册插件：配置按键以导入值为准（经 updatePluginConfig 校验类型、
 *   clamp 到 schema min/max 并广播 `plugin:configChanged`），本地独有键保留；
 *   存储键以导入值为准，本地独有键保留；未安装 / 已移除的插件跳过并上报；
 * - 统计键 `plugin:stats.stats` 写入后同步核心统计服务内存态（避免被旧内存覆盖）。
 *
 * 说明：存储类数据由各插件自行读取；导入后立即生效性取决于插件（配置类即时生效，
 * 部分插件内存态在下次加载 / 重启后读取新值）。
 */

import { Logger } from '@/utils/logger'
import type { PluginManager } from './PluginManager'
import type { BasePlugin } from './PluginBase'
import type { PluginConfigFieldSchema } from './interfaces'
import { RESERVED_PLUGIN_IDS } from './interfaces'
import {
  PLUGIN_DATA_FORMAT,
  PLUGIN_DATA_FORMAT_VERSION,
  type PluginDataEntry,
  type PluginDataImportResult,
  type PluginDataImportStats,
  type PluginDataPackage,
} from '@/types/pluginData'
import { reloadPlayStatsFromStorage } from '@/services/playStats'

const logger = Logger.get('PluginDataTransfer')

/** 与 manifest.ts 一致的插件 id 规则 */
const ID_REGEX = /^[a-z][a-z0-9-]{1,62}$/
/** JSON 对象中不允许出现的键（防原型污染） */
const RESERVED_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])
/** JSON 值最大嵌套深度，防止深层嵌套拖垮校验 / 写入 */
const MAX_DEPTH = 20
/** 单次校验最多收集的问题数，避免畸形包刷屏 */
const MAX_ISSUES = 20

export interface PluginDataValidationIssue {
  path: string
  message: string
}

export interface ValidatedPluginData {
  plugins: Array<{ id: string; config: Record<string, unknown>; storage: Record<string, unknown> }>
}

export type PluginDataValidation =
  | { ok: true; data: ValidatedPluginData }
  | { ok: false; issues: PluginDataValidationIssue[] }

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

class IssueCollector {
  readonly issues: PluginDataValidationIssue[] = []
  private dropped = 0

  add(path: string, message: string): void {
    if (this.issues.length < MAX_ISSUES) this.issues.push({ path, message })
    else this.dropped++
  }

  get ok(): boolean {
    return this.issues.length === 0 && this.dropped === 0
  }

  toIssues(): PluginDataValidationIssue[] {
    if (this.dropped === 0) return this.issues
    return [...this.issues, { path: '$', message: `另有 ${this.dropped} 处问题未列出` }]
  }
}

/** 深拷贝并校验 JSON 值：拒绝非 JSON 类型、保留键与超深嵌套（校验失败时整包拒绝） */
function sanitizeJsonValue(
  value: unknown,
  path: string,
  issues: IssueCollector,
  depth: number,
): unknown {
  if (depth > MAX_DEPTH) {
    issues.add(path, '嵌套层级过深')
    return undefined
  }
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      issues.add(path, '期望有限数字')
      return undefined
    }
    return value
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => sanitizeJsonValue(item, `${path}[${index}]`, issues, depth + 1))
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value)) {
      if (RESERVED_KEYS.has(key)) {
        issues.add(`${path}.${key}`, '不允许的键名')
        continue
      }
      out[key] = sanitizeJsonValue(value[key], `${path}.${key}`, issues, depth + 1)
    }
    return out
  }
  issues.add(path, '不支持的 JSON 值类型')
  return undefined
}

function normalizeRecord(
  raw: unknown,
  path: string,
  issues: IssueCollector,
  forbidConfigKey = false,
): Record<string, unknown> {
  if (raw === undefined || raw === null) return {}
  if (!isPlainObject(raw)) {
    issues.add(path, '期望对象')
    return {}
  }
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(raw)) {
    if (RESERVED_KEYS.has(key)) {
      issues.add(`${path}.${key}`, '不允许的键名')
      continue
    }
    if (forbidConfigKey && key === 'config') {
      issues.add(`${path}.config`, '存储区不能包含保留键 config')
      continue
    }
    out[key] = sanitizeJsonValue(raw[key], `${path}.${key}`, issues, 0)
  }
  return out
}

/** 读取插件当前持久化的配置对象（非对象 / 损坏值视为空） */
function readPersistedConfig(plugin: BasePlugin): Record<string, unknown> {
  try {
    const raw = plugin.sandbox.storage.get<unknown>('config')
    return isPlainObject(raw) ? raw : {}
  } catch {
    return {}
  }
}

/**
 * 构建插件数据导出包（只读，不修改任何状态）。
 * 遍历当前已注册插件：`config` 键单独放入 config，其余沙盒存储键放入 storage。
 */
export function buildPluginDataPackage(pm: PluginManager): PluginDataPackage {
  const plugins: PluginDataEntry[] = []
  for (const summary of pm.getAllPlugins()) {
    const plugin = pm.getPlugin(summary.id)
    if (!plugin) continue
    const storage: Record<string, unknown> = {}
    for (const key of plugin.sandbox.storage.keys()) {
      if (key === 'config') continue
      const value = plugin.sandbox.storage.get(key)
      if (value !== undefined) storage[key] = value
    }
    plugins.push({
      id: summary.id,
      name: summary.name,
      version: summary.version,
      config: readPersistedConfig(plugin),
      storage,
    })
  }
  return {
    format: PLUGIN_DATA_FORMAT,
    version: PLUGIN_DATA_FORMAT_VERSION,
    exportedAt: new Date().toISOString(),
    plugins,
  }
}

/** 校验并规范化插件数据导出包；任一字段不合规即整包拒绝（不做部分导入） */
export function validatePluginDataPackage(data: unknown): PluginDataValidation {
  const issues = new IssueCollector()
  if (!isPlainObject(data)) {
    return { ok: false, issues: [{ path: '$', message: '不是 JSON 对象' }] }
  }
  if (data.format !== PLUGIN_DATA_FORMAT) {
    issues.add('format', `期望 "${PLUGIN_DATA_FORMAT}"`)
  }
  if (data.version !== PLUGIN_DATA_FORMAT_VERSION) {
    issues.add('version', `仅支持版本 ${PLUGIN_DATA_FORMAT_VERSION}`)
  }
  if (data.exportedAt !== undefined && typeof data.exportedAt !== 'string') {
    issues.add('exportedAt', '期望字符串')
  }

  const plugins: ValidatedPluginData['plugins'] = []
  const pluginsRaw = data.plugins
  if (!Array.isArray(pluginsRaw)) {
    issues.add('plugins', '期望插件数据数组')
  } else {
    const seen = new Set<string>()
    for (let i = 0; i < pluginsRaw.length; i++) {
      const raw = pluginsRaw[i]
      const path = `plugins[${i}]`
      if (!isPlainObject(raw)) {
        issues.add(path, '期望对象')
        continue
      }
      const id = raw.id
      if (typeof id !== 'string' || RESERVED_PLUGIN_IDS.has(id) || !ID_REGEX.test(id)) {
        issues.add(`${path}.id`, '插件 id 格式非法或为保留标识')
        continue
      }
      if (seen.has(id)) {
        issues.add(`${path}.id`, `插件 "${id}" 重复`)
        continue
      }
      seen.add(id)
      if (raw.name !== undefined && typeof raw.name !== 'string') {
        issues.add(`${path}.name`, '期望字符串')
      }
      if (raw.version !== undefined && typeof raw.version !== 'string') {
        issues.add(`${path}.version`, '期望字符串')
      }
      const config = normalizeRecord(raw.config, `${path}.config`, issues)
      const storage = normalizeRecord(raw.storage, `${path}.storage`, issues, true)
      plugins.push({ id, config, storage })
    }
  }

  if (!issues.ok) return { ok: false, issues: issues.toIssues() }
  return { ok: true, data: { plugins } }
}

interface NormalizedConfigValue {
  ok: boolean
  value?: unknown
}

/** 按 configSchema 校验配置值；数值项 clamp 到声明的 min/max（与设置页输入一致） */
function normalizeConfigValue(schema: PluginConfigFieldSchema | undefined, value: unknown): NormalizedConfigValue {
  if (!schema) return { ok: true, value }
  switch (schema.type) {
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return { ok: false }
      let next = value
      if (typeof schema.min === 'number' && next < schema.min) next = schema.min
      if (typeof schema.max === 'number' && next > schema.max) next = schema.max
      return { ok: true, value: next }
    }
    case 'boolean':
      return typeof value === 'boolean' ? { ok: true, value } : { ok: false }
    case 'string':
      return typeof value === 'string' ? { ok: true, value } : { ok: false }
    default:
      return { ok: true, value }
  }
}

function emptyStats(): PluginDataImportStats {
  return {
    pluginsApplied: 0,
    configKeysApplied: 0,
    storageKeysApplied: 0,
    skippedPlugins: [],
    rejectedConfigKeys: [],
  }
}

/**
 * 导入插件数据（安全合并，不删除本地独有键）。
 * - 包校验失败：整包拒绝，不写入任何数据；
 * - 本机未注册（未安装或已移除）的插件：跳过并记入 skippedPlugins；
 * - 配置键：类型不符的被拒并记入 rejectedConfigKeys，数值越界按 schema clamp；
 *   同名键以导入值为准；
 * - 存储键：同名键以导入值为准，本地独有键保留。
 */
export function importPluginData(pm: PluginManager, data: unknown): PluginDataImportResult {
  const validation = validatePluginDataPackage(data)
  if (!validation.ok) {
    return {
      ok: false,
      errors: validation.issues.map((issue) => `${issue.path}：${issue.message}`),
      stats: emptyStats(),
    }
  }

  const stats = emptyStats()
  let statsStorageTouched = false

  for (const entry of validation.data.plugins) {
    const plugin = pm.getPlugin(entry.id)
    if (!plugin) {
      stats.skippedPlugins.push(entry.id)
      continue
    }
    let touched = false

    for (const [key, rawValue] of Object.entries(entry.config)) {
      const schema = plugin.manifest.configSchema?.[key]
      const normalized = normalizeConfigValue(schema, rawValue)
      if (!normalized.ok) {
        stats.rejectedConfigKeys.push(`${entry.id}.${key}`)
        continue
      }
      const res = pm.updatePluginConfig(entry.id, key, normalized.value)
      if (!res.ok) {
        stats.rejectedConfigKeys.push(`${entry.id}.${key}`)
        continue
      }
      stats.configKeysApplied++
      touched = true
    }

    for (const [key, value] of Object.entries(entry.storage)) {
      // 验证期已禁止 storage.config，这里再兜底避免覆盖配置对象
      if (key === 'config') continue
      plugin.sandbox.storage.set(key, value)
      stats.storageKeysApplied++
      touched = true
      if (entry.id === 'stats' && key === 'stats') statsStorageTouched = true
    }

    if (touched) stats.pluginsApplied++
  }

  if (statsStorageTouched) {
    // 播放统计由核心服务持有内存态：外部写入存储后重新载入，避免旧内存覆盖导入结果
    reloadPlayStatsFromStorage()
  }

  logger.info(`导入完成：${stats.pluginsApplied} 个插件、配置 ${stats.configKeysApplied} 项、存储 ${stats.storageKeysApplied} 项`)

  return { ok: true, errors: [], stats }
}
