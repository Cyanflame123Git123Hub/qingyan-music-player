/**
 * Plugin Sandbox - 插件执行沙盒
 *
 * 威胁模型：插件与宿主运行在同一个渲染进程、同一个 JS 上下文中，本沙盒只提供
 * 「误用防护」（命名空间存储、定时器追踪、受限 DOM 创建），**不是**阻止恶意代码的
 * 安全边界——插件仍可直接访问 localStorage / window / document。仅应注册经审查的
 * 内置或可信插件；第三方插件需要额外的签名与进程/上下文隔离。
 */

import { Logger } from '@/utils/logger'
import {
  getTrackedPluginKeys,
  trackPluginStorageKeyIfIndexed,
  untrackPluginStorageKey,
} from '@/utils/pluginStorageIndex'

const logger = Logger.get('PluginSandbox')

/**
 * 插件沙盒允许创建的静态展示标签白名单（§3.2 P3）。
 * 显式排除 script / iframe / object / embed / link / style / meta / base / form /
 * svg / foreignObject 等可执行脚本、外部资源加载或 DOM 注入面。
 */
const ALLOWED_ELEMENT_TAGS: ReadonlySet<string> = new Set([
  'div', 'span', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'section', 'article', 'header', 'footer', 'main', 'aside', 'nav',
  'figure', 'figcaption', 'blockquote', 'pre', 'code', 'strong', 'em', 'small',
  'br', 'hr', 'img', 'a', 'button', 'label', 'time', 'progress', 'canvas',
  'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
])

/** 标签是否在插件沙盒白名单内（大小写不敏感、自动去空白） */
export function isAllowedElementTag(tag: string): boolean {
  return ALLOWED_ELEMENT_TAGS.has(tag.trim().toLowerCase())
}

/** 允许的外链协议：链接允许 http/https/mailto，图片仅允许 http/https */
const SAFE_LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])
const SAFE_IMAGE_PROTOCOLS = new Set(['http:', 'https:'])

/**
 * URL 中是否含控制字符或反斜杠。
 * 浏览器解析 URL 时会剥离制表 / 换行并把反斜杠归一化为斜杠，`/\evil.com`、`/\t/evil.com`
 * 这类看似同源的相对路径会被解析成 `//evil.com` 协议相对外链，必须在校验前拒绝。
 */
function hasUnsafeUrlChars(url: string): boolean {
  for (let i = 0; i < url.length; i++) {
    const code = url.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f || url[i] === '\\') return true
  }
  return false
}

/**
 * 校验插件通过 sandbox.createElement 写入的链接 / 图片地址。
 * - 拒绝 javascript: / data: / file: / blob: 等可执行或本地协议；
 * - 拒绝协议相对地址 `//host`；
 * - 拒绝控制字符与反斜杠（见 hasUnsafeUrlChars）；
 * - 允许同源相对路径（单斜杠 `/`、`./`、`../` 开头）。
 */
export function isSafeElementUrl(url: string, kind: 'link' | 'image' = 'link'): boolean {
  const trimmed = url.trim()
  if (!trimmed || trimmed.startsWith('//')) return false
  if (hasUnsafeUrlChars(trimmed)) return false
  if (!/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    // 相对路径禁止以双斜杠开头（协议相对地址）
    return /^(\/(?!\/)|\.{1,2}\/)/.test(trimmed)
  }
  let protocol: string
  try {
    protocol = new URL(trimmed).protocol.toLowerCase()
  } catch {
    return false
  }
  return (kind === 'image' ? SAFE_IMAGE_PROTOCOLS : SAFE_LINK_PROTOCOLS).has(protocol)
}

/** 隔离的插件存储 */
export class PluginStorage {
  private readonly prefix: string
  /** 卸载 / 销毁后关闭：拒绝晚到钩子继续读写，避免清理完成后又写回孤立数据 */
  private closed = false

  constructor(pluginId: string) {
    this.prefix = `plugin:${pluginId}.`
  }

  get<T = unknown>(key: string): T | undefined {
    if (this.closed) return undefined
    try {
      const fullKey = this.prefix + key
      const raw = localStorage.getItem(fullKey)
      if (raw === null) return undefined
      // 命中已建立的索引时补登记（例如外部回滚写入了该键）
      trackPluginStorageKeyIfIndexed(this.prefix, key)
      return JSON.parse(raw)
    } catch {
      return undefined
    }
  }

  set(key: string, value: unknown): void {
    if (this.closed) {
      logger.warn(`Storage is closed; write ignored: ${key}`)
      return
    }
    try {
      const serialized = JSON.stringify(value)
      // JSON.stringify(undefined / 函数 / Symbol) 返回 undefined：直接 setItem 会写入字符串
      // "undefined" 成为损坏条目（get 读回 undefined 但 keys() 仍列出、占配额），此处清理该键
      if (serialized === undefined) {
        logger.warn(`Storage write skipped (value is not JSON-serializable): ${key}`)
        localStorage.removeItem(this.prefix + key)
        untrackPluginStorageKey(this.prefix, key)
        return
      }
      localStorage.setItem(this.prefix + key, serialized)
      trackPluginStorageKeyIfIndexed(this.prefix, key)
    } catch (err) {
      logger.warn(`Storage write failed: ${key}`, err)
    }
  }

  remove(key: string): void {
    if (this.closed) return
    try {
      localStorage.removeItem(this.prefix + key)
    } catch (err) {
      logger.warn(`Storage remove failed: ${key}`, err)
    }
    untrackPluginStorageKey(this.prefix, key)
  }

  keys(): string[] {
    if (this.closed) return []
    const tracked = getTrackedPluginKeys(this.prefix)
    const result: string[] = []
    try {
      for (const key of Array.from(tracked)) {
        if (localStorage.getItem(this.prefix + key) === null) {
          tracked.delete(key)
        } else {
          result.push(key)
        }
      }
    } catch (err) {
      logger.warn('Storage keys scan failed:', err)
    }
    return result
  }

  clear(): void {
    if (this.closed) return
    const tracked = getTrackedPluginKeys(this.prefix)
    try {
      for (const key of Array.from(tracked)) {
        localStorage.removeItem(this.prefix + key)
      }
    } catch (err) {
      logger.warn('Storage clear failed:', err)
    }
    tracked.clear()
    // 兜底清理绕过 PluginStorage API 直接写入的同前缀键（仅卸载 / 清理低频路径做一次全量扫描）
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const fullKey = localStorage.key(i)
        if (fullKey?.startsWith(this.prefix)) localStorage.removeItem(fullKey)
      }
    } catch (err) {
      logger.warn('Storage clear fallback scan failed:', err)
    }
  }

  /** 关闭存储（不自行清理数据；卸载由管理器先 clear 再 close，销毁保留数据） */
  close(): void {
    this.closed = true
  }
}

/**
 * 追踪定时器防止泄漏。
 *
 * 定时器回调包一层 try/catch：插件（第三方代码）的定时回调若抛错，
 * setInterval 场景下会反复冒泡成未捕获全局异常、持续制造噪音甚至拖累主线程。
 * 统一在此隔离，记 warn 不崩渲染进程。label（插件 id）用于日志定位来源。
 */
export class TimerTracker {
  private readonly timers = new Map<number, number>()
  private counter = 0
  /** 关闭后忽略所有新调度（重新启用前由管理器 open() 打开） */
  private closed = false

  constructor(private readonly label = '') {
    // label 仅用于日志前缀，无副作用
  }

  setTimeout(fn: () => void, delay: number): number {
    const id = ++this.counter
    if (this.closed) {
      logger.warn(`[Sandbox${this.label ? `:${this.label}` : ''}] 定时器已关闭，忽略 setTimeout`)
      return id
    }
    const timerId = window.setTimeout(() => {
      this.timers.delete(id)
      this._run(fn, 'setTimeout')
    }, delay)
    this.timers.set(id, timerId)
    return id
  }

  setInterval(fn: () => void, delay: number): number {
    const id = ++this.counter
    if (this.closed) {
      logger.warn(`[Sandbox${this.label ? `:${this.label}` : ''}] 定时器已关闭，忽略 setInterval`)
      return id
    }
    const timerId = window.setInterval(() => {
      this._run(fn, 'setInterval')
    }, delay)
    this.timers.set(id, timerId)
    return id
  }

  /** 停用 / 失败 / 取消清理后允许再次启用时重新调度 */
  open(): void {
    this.closed = false
  }

  /** 关闭并销毁全部定时器：此后新的调度被忽略，防止超时钩子清理后重新注册 */
  close(): void {
    this.destroyAll()
    this.closed = true
  }

  /** 定时回调异常统一兜底：记 warn 不崩进程（destroyAll 已清理，不会重复报）；异步回调拒绝也隔离 */
  private _run(fn: () => void, kind: string): void {
    const label = `[Sandbox${this.label ? `:${this.label}` : ''}] ${kind} 回调异常（已隔离）:`
    try {
      const result = fn() as unknown
      // 回调返回 Promise / thenable 时，拒绝不会被同步 try/catch 捕获，
      // 必须显式 catch，否则会冒泡成全局 unhandled rejection
      if (result && typeof (result as { then?: unknown }).then === 'function') {
        Promise.resolve(result).catch((e) => logger.warn(`${label}（异步）`, e))
      }
    } catch (e) {
      logger.warn(label, e)
    }
  }

  clearTimeout(id: number): void {
    const timerId = this.timers.get(id)
    if (timerId !== undefined) {
      clearTimeout(timerId)
      this.timers.delete(id)
    }
  }

  clearInterval(id: number): void {
    const timerId = this.timers.get(id)
    if (timerId !== undefined) {
      clearInterval(timerId)
      this.timers.delete(id)
    }
  }

  destroyAll(): void {
    for (const [, timerId] of this.timers) {
      clearTimeout(timerId)
      clearInterval(timerId)
    }
    this.timers.clear()
  }

  get count(): number {
    return this.timers.size
  }
}

/**
 * 创建插件沙盒
 */
export function createSandbox(pluginId: string) {
  const storage = new PluginStorage(pluginId)
  const timers = new TimerTracker(pluginId)

  return {
    storage,
    timers,
    createElement: (tag: string, content?: string, url?: string) => {
      const normalized = tag.trim().toLowerCase()
      if (!isAllowedElementTag(normalized)) {
        logger.warn(`Blocked disallowed element tag for plugin ${pluginId}: "${tag}"`)
        throw new Error(`[PluginSandbox] Disallowed element tag: "${tag}"`)
      }
      const el = document.createElement(normalized)
      if (content) el.textContent = content
      if (normalized === 'a') {
        // 外链一律新窗口打开并切断 opener，且 href 协议必须在白名单内
        el.setAttribute('rel', 'noopener noreferrer')
        el.setAttribute('target', '_blank')
        if (url !== undefined) {
          if (!isSafeElementUrl(url, 'link')) {
            throw new Error(`[PluginSandbox] Unsafe link URL: "${url}"`)
          }
          el.setAttribute('href', url.trim())
        }
      } else if (normalized === 'img') {
        // 屏蔽 referrer 并懒加载；图片地址仅允许 http/https（或同源相对路径）
        el.setAttribute('referrerpolicy', 'no-referrer')
        el.setAttribute('loading', 'lazy')
        if (url !== undefined) {
          if (!isSafeElementUrl(url, 'image')) {
            throw new Error(`[PluginSandbox] Unsafe image URL: "${url}"`)
          }
          el.setAttribute('src', url.trim())
        }
      }
      return el
    },
    cleanup: () => {
      timers.destroyAll()
      logger.info(`Sandbox cleaned for plugin: ${pluginId}`)
    },
    /**
     * 卸载 / 销毁：关闭沙盒（销毁定时器并拒绝后续调度与存储读写），
     * 防止超时后仍在后台运行的钩子晚到执行重新注册定时器或写回存储。
     * 不自行清理存储：卸载由管理器先 storage.clear() 再 close，销毁保留数据。
     */
    close: () => {
      timers.close()
      storage.close()
      logger.info(`Sandbox closed for plugin: ${pluginId}`)
    },
  }
}

export type Sandbox = ReturnType<typeof createSandbox>
