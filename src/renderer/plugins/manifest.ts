/**
 * Plugin Manifest Validator
 */

import type { PluginManifest, PluginPermission } from './interfaces'
import { PluginPermission as PP, RESERVED_PLUGIN_IDS, SystemEvent } from './interfaces'

/** 检查单个插件声明的依赖是否齐全且版本满足（供 load 门禁与全量兼容性检查复用） */
export function checkPluginCompatibility(
  pluginId: string,
  pluginMap: Map<string, PluginManifest>,
): { ok: boolean; issues: string[] } {
  const issues: string[] = []
  const manifest = pluginMap.get(pluginId)
  if (!manifest?.dependencies) return { ok: true, issues }

  for (const [depId, range] of Object.entries(manifest.dependencies)) {
    const dep = pluginMap.get(depId)
    if (!dep) {
      issues.push(`Missing dependency: ${depId}`)
      continue
    }
    if (!satisfiesVersion(dep.version, range)) {
      issues.push(`${depId}@${dep.version} does not satisfy "${range}"`)
    }
  }
  return { ok: issues.length === 0, issues }
}

const REQUIRED_FIELDS: (keyof PluginManifest)[] = ['id', 'name', 'version', 'description', 'author']
const VALID_PERMISSIONS = Object.values(PP)
const ID_REGEX = /^[a-z][a-z0-9-]{1,62}$/

export interface ValidationResult {
  valid: boolean
  errors: string[]
  warnings: string[]
}

/** 验证插件清单 */
export function validateManifest(manifest: PluginManifest): ValidationResult {
  const errors: string[] = []
  const warnings: string[] = []

  for (const field of REQUIRED_FIELDS) {
    if (!manifest[field] || (typeof manifest[field] === 'string' && !manifest[field].trim())) {
      errors.push(`Missing required field: ${field}`)
    }
  }

  if (RESERVED_PLUGIN_IDS.has(manifest.id)) {
    errors.push(`Plugin ID "${manifest.id}" is reserved (host / ui)`)
  } else if (!ID_REGEX.test(manifest.id)) {
    errors.push(`Invalid plugin ID: "${manifest.id}". Must be lowercase alphanumeric with hyphens, 2-63 chars.`)
  }

  // 版本号格式
  if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) {
    warnings.push(`Version "${manifest.version}" does not follow semantic versioning`)
  }

  // 权限校验
  if (manifest.permissions !== undefined) {
    if (!Array.isArray(manifest.permissions)) {
      errors.push('Field "permissions" must be an array')
    } else {
      for (const perm of manifest.permissions) {
        if (!VALID_PERMISSIONS.includes(perm as PluginPermission)) {
          warnings.push(`Unknown permission: ${perm}`)
        }
      }
    }
  }

  // 依赖格式
  if (manifest.dependencies !== undefined) {
    if (typeof manifest.dependencies !== 'object' || manifest.dependencies === null || Array.isArray(manifest.dependencies)) {
      errors.push('Field "dependencies" must be an object')
    } else {
      for (const [depId, range] of Object.entries(manifest.dependencies)) {
        if (typeof depId !== 'string' || typeof range !== 'string') {
          errors.push(`Invalid dependency: ${JSON.stringify({ depId, range })}`)
        }
      }
    }
  }

  // 允许广播的事件白名单
  if (manifest.emits !== undefined) {
    if (!Array.isArray(manifest.emits)) {
      errors.push('Field "emits" must be an array')
    } else {
      const knownEvents = new Set<string>(Object.values(SystemEvent))
      for (const ev of manifest.emits) {
        if (typeof ev !== 'string' || !knownEvents.has(ev)) {
          warnings.push(`Unknown emitted event: ${String(ev)}`)
        }
      }
    }
  }

  return { valid: errors.length === 0, errors, warnings }
}

/** 拓扑排序依赖 */
export function resolveDependencies(
  pluginMap: Map<string, PluginManifest>,
  pluginId: string
): { ok: boolean; order: string[]; error?: string } {
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const order: string[] = []

  function visit(id: string) {
    if (visited.has(id)) return
    if (visiting.has(id)) throw new Error(`Circular dependency: ${id}`)
    visiting.add(id)

    const manifest = pluginMap.get(id)
    if (!manifest) throw new Error(`Dependency not found: ${id}`)

    for (const depId of Object.keys(manifest.dependencies || {})) {
      visit(depId)
    }

    visiting.delete(id)
    visited.add(id)
    order.push(id)
  }

  try {
    visit(pluginId)
    return { ok: true, order }
  } catch (error) {
    return { ok: false, order: [], error: (error as Error).message }
  }
}

/** 检查版本兼容性 */
export function checkCompatibility(pluginMap: Map<string, PluginManifest>): {
  ok: boolean
  issues: Array<{ pluginId: string; issue: string }>
} {
  const issues: Array<{ pluginId: string; issue: string }> = []

  for (const pluginId of pluginMap.keys()) {
    const res = checkPluginCompatibility(pluginId, pluginMap)
    for (const issue of res.issues) {
      issues.push({ pluginId, issue })
    }
  }

  return { ok: issues.length === 0, issues }
}

/** 比较两个语义化版本号，返回 -1 / 0 / 1 */
function compareVersions(a: string, b: string): -1 | 0 | 1 {
  const pa = a.split('.').map((s) => parseInt(s, 10) || 0)
  const pb = b.split('.').map((s) => parseInt(s, 10) || 0)
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const x = pa[i] ?? 0
    const y = pb[i] ?? 0
    if (x < y) return -1
    if (x > y) return 1
  }
  return 0
}

/** 简单版本号比较（支持 ^、~、精确匹配、>=、>、<=、<） */
function satisfiesVersion(version: string, range: string): boolean {
  if (range === '*' || range === '') return true

  const [majorStr, minorStr, patchStr] = version.split('.')
  const major = parseInt(majorStr, 10) || 0
  const minor = parseInt(minorStr, 10) || 0
  const patch = parseInt(patchStr, 10) || 0

  // P2-4 修复：入口校验 range 形态（可选前缀 ^/~ 后跟 1~3 段数字），
  // 非数字段（如 ^abc）直接拒绝，避免 parseInt NaN 比较恒 false 吞掉合法场景。
  const SEMVER_RANGE_RE = /^[\^~]?\d+(\.\d+){0,2}$/
  if (!SEMVER_RANGE_RE.test(range.trim())) {
    // 仅精确匹配 / 运算符路径（>=、>、<=、<、=）允许非数字 target，此处放行到下方运算符分支
    const trimmedRange = range.trim()
    if (/^(>=|>|<=|<|=)/.test(trimmedRange)) return satisfiesComparison(version, trimmedRange)
    return false
  }

  // 处理 ^x.y.z 范围（>=x.y.z && <(x+1).0.0）
  const caretRange = range.replace(/^\^/, '')
  const [rmaj, rmin, rpatch] = caretRange.split('.')
  const rMajor = parseInt(rmaj, 10) || 0
  const rMinor = rmin ? parseInt(rmin, 10) : 0
  const rPatch = rpatch ? parseInt(rpatch, 10) : 0

  if (range.startsWith('^')) {
    if (major !== rMajor) return false
    if (minor < rMinor) return false
    if (minor === rMinor && patch < rPatch) return false
    return true
  }

  // 处理 ~x.y.z 范围（>=x.y.z && <x.(y+1).0）
  // P2-4 修复：tilde 省略 patch 时 tPatch 兜底 0（原实现 parseInt(undefined) = NaN，
  // patch >= NaN 恒 false，导致 ~2 / ~2.1 等省略 patch 的合法 range 全被拒）
  const tildeRange = range.replace(/^~/, '')
  const [tmaj, tmin, tpatch] = tildeRange.split('.')
  const tMajor = parseInt(tmaj, 10) || 0
  const tMinor = tmin ? parseInt(tmin, 10) : 0
  const tPatch = tpatch ? parseInt(tpatch, 10) : 0

  if (range.startsWith('~')) {
    if (major !== tMajor) return false
    if (minor !== tMinor) return false
    return patch >= tPatch
  }

  // M1 修复：支持 >= / > / <= / < / = / 精确匹配，使用 compareVersions 做正确的整数比较。
  // 原实现把前缀剥离后按 "精确匹配" 逻辑处理（major/minor 必须相等），导致
  // ">=" 误判（例如 ">=1.2.0" 对 1.9.9 返回 false）。
  // 运算符匹配用显式 if/else if，避免正则中 `=` 与 `=?(.*)` 冲突。
  const trimmedRange = range.trim()
  let op: string
  let target: string
  if (trimmedRange.startsWith('>=')) { op = '>='; target = trimmedRange.slice(2).trim() }
  else if (trimmedRange.startsWith('<=')) { op = '<='; target = trimmedRange.slice(2).trim() }
  else if (trimmedRange.startsWith('>') && !trimmedRange.startsWith('>=')) { op = '>'; target = trimmedRange.slice(1).trim() }
  else if (trimmedRange.startsWith('<') && !trimmedRange.startsWith('<=')) { op = '<'; target = trimmedRange.slice(1).trim() }
  else if (trimmedRange.startsWith('=') && trimmedRange.length > 1) { op = '='; target = trimmedRange.slice(1).trim() }
  else { op = ''; target = trimmedRange }

  if (op !== '') {
    return satisfiesComparison(version, `${op} ${target}`.trim())
  }
  // 无前缀运算符：精确匹配
  return compareVersions(version, trimmedRange) === 0
}

/** 按比较运算符执行版本比较（target 可能是非数字，靠 compareVersions 的 || 0 兜底） */
function satisfiesComparison(version: string, expr: string): boolean {
  const m = /^(>=|<=|>|<|=)?\s*(.+)$/.exec(expr.trim())
  const op = m?.[1] ?? ''
  const target = m?.[2] ?? expr
  const cmp = compareVersions(version, target)
  switch (op) {
    case '>=': return cmp >= 0
    case '<=': return cmp <= 0
    case '>': return cmp > 0
    case '<': return cmp < 0
    case '=': return cmp === 0
    default: return cmp === 0
  }
}
