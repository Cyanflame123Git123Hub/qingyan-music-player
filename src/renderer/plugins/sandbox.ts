/**
 * Plugin Sandbox - 插件执行沙盒
 */

import { Logger } from '@/utils/logger'

const logger = Logger.get('PluginSandbox')

/** 隔离的插件存储 */
export class PluginStorage {
  private readonly prefix: string

  constructor(pluginId: string) {
    this.prefix = `plugin:${pluginId}.`
  }

  get<T = unknown>(key: string): T | undefined {
    try {
      const raw = localStorage.getItem(this.prefix + key)
      return raw ? JSON.parse(raw) : undefined
    } catch {
      return undefined
    }
  }

  set(key: string, value: unknown): void {
    try {
      localStorage.setItem(this.prefix + key, JSON.stringify(value))
    } catch (err) {
      logger.warn(`Storage write failed: ${key}`, err)
    }
  }

  remove(key: string): void {
    localStorage.removeItem(this.prefix + key)
  }

  keys(): string[] {
    const result: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key?.startsWith(this.prefix)) {
        result.push(key.slice(this.prefix.length))
      }
    }
    return result
  }

  clear(): void {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i)
      if (key?.startsWith(this.prefix)) {
        localStorage.removeItem(key)
      }
    }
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

  constructor(private readonly label = '') {
    // label 仅用于日志前缀，无副作用
  }

  setTimeout(fn: () => void, delay: number): number {
    const id = ++this.counter
    const timerId = window.setTimeout(() => {
      this.timers.delete(id)
      this._run(fn, 'setTimeout')
    }, delay)
    this.timers.set(id, timerId)
    return id
  }

  setInterval(fn: () => void, delay: number): number {
    const id = ++this.counter
    const timerId = window.setInterval(() => {
      this._run(fn, 'setInterval')
    }, delay)
    this.timers.set(id, timerId)
    return id
  }

  /** 定时回调异常统一兜底：记 warn 不崩进程（destroyAll 已清理，不会重复报） */
  private _run(fn: () => void, kind: string): void {
    try {
      fn()
    } catch (e) {
      logger.warn(`[Sandbox${this.label ? `:${this.label}` : ''}] ${kind} 回调异常（已隔离）:`, e)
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
    createElement: (tag: string, content?: string) => {
      const el = document.createElement(tag)
      if (content) el.textContent = content
      return el
    },
    cleanup: () => {
      timers.destroyAll()
      logger.info(`Sandbox cleaned for plugin: ${pluginId}`)
    },
  }
}

export type Sandbox = ReturnType<typeof createSandbox>
