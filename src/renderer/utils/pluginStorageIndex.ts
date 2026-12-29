/**
 * pluginStorageIndex - 插件存储键前缀索引（A4）
 *
 * localStorage 没有变更通知：PluginStorage 通过按前缀的惰性键索引避免每次 keys()/clear()
 * 全量遍历。索引只对经由 PluginStorage API 的写入自动维护；绕过 API 直接写
 * localStorage（如数据治理回滚 `plugin:resume.resume`）时，调用方需在写入后调用
 * `syncPluginStorageKey(fullKey)` 登记（索引尚未建立时无需登记，首次扫描会收录）。
 */

const storageKeyIndex = new Map<string, Set<string>>()

/** 前缀 → 已知键集合（相对键，不含 `plugin:{id}.` 前缀）；首次调用会扫描一次 localStorage */
export function getTrackedPluginKeys(prefix: string): Set<string> {
  let set = storageKeyIndex.get(prefix)
  if (!set) {
    set = new Set<string>()
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i)
        if (key?.startsWith(prefix)) set.add(key.slice(prefix.length))
      }
    } catch { /* ignore */ }
    storageKeyIndex.set(prefix, set)
  }
  return set
}

/** 索引已建立时登记键（索引未建立无需登记，首次扫描会收录） */
export function trackPluginStorageKeyIfIndexed(prefix: string, key: string): void {
  storageKeyIndex.get(prefix)?.add(key)
}

/** 索引已建立时移除键记录 */
export function untrackPluginStorageKey(prefix: string, key: string): void {
  storageKeyIndex.get(prefix)?.delete(key)
}

function parsePluginStorageKey(fullKey: string): { prefix: string; key: string } | null {
  const match = /^plugin:([a-z0-9-]+)\.(.+)$/.exec(fullKey)
  if (!match) return null
  return { prefix: `plugin:${match[1]}.`, key: match[2] }
}

/**
 * 登记外部直接写入的插件存储键（完整键形如 `plugin:resume.resume`）。
 * 索引未建立时不做事（后续首次扫描会包含该键）。
 */
export function syncPluginStorageKey(fullKey: string): void {
  const parsed = parsePluginStorageKey(fullKey)
  if (!parsed) return
  storageKeyIndex.get(parsed.prefix)?.add(parsed.key)
}

/** 外部直接删除插件存储键后同步取消索引登记（如数据治理清理续播位置） */
export function forgetPluginStorageKey(fullKey: string): void {
  const parsed = parsePluginStorageKey(fullKey)
  if (!parsed) return
  storageKeyIndex.get(parsed.prefix)?.delete(parsed.key)
}
