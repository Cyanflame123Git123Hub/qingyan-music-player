/**
 * PluginManager - 插件管理器 v2.0
 *
 * 核心能力：
 * 1. 插件注册 / 加载 / 启用 / 禁用 / 卸载
 * 2. 依赖解析与拓扑排序
 * 3. 错误边界隔离
 * 4. 跨插件事件总线
 * 5. 健康检查
 */

import { Logger } from '@/utils/logger'
import { PluginStatus, SystemEvent, type PluginManifest } from './interfaces'
import { BasePlugin } from './PluginBase'
import { validateManifest, resolveDependencies, checkCompatibility } from './manifest'

const logger = Logger.get('PluginManager')

const HOOK_TIMEOUT = 3000

// ============================================================================
// 单例
// ============================================================================

class PluginManagerInstance {
  private static _instance: PluginManager | null = null

  static getInstance(): PluginManager {
    if (!this._instance) {
      this._instance = new PluginManager()
    }
    return this._instance
  }

  static reset(): void {
    this._instance = null
  }
}

// ============================================================================
// PluginManager
// ============================================================================

export class PluginManager {
  private readonly plugins = new Map<string, PluginRecord>()
  private readonly enabledIds = new Set<string>()
  private readonly eventBus = new Map<string, Array<{ source: string; handler: (data: unknown) => void }>>()
  private readonly _storageKey = 'plugin_manager_state'
  /** 插件注册 / 状态变化订阅者（设置页实时同步 UI 用） */
  private readonly stateListeners = new Set<() => void>()

  constructor() {
    this._loadState()
  }

  static getInstance(): PluginManager {
    return PluginManagerInstance.getInstance()
  }

  static reset(): void {
    PluginManagerInstance.reset()
  }

  /**
   * 订阅插件注册 / 状态变化（register / load / enable / disable / uninstall / 错误态）。
   * 返回退订函数。设置页据此实时刷新插件列表，替代一次性延时轮询。
   */
  onStateChange(listener: () => void): () => void {
    this.stateListeners.add(listener)
    return () => { this.stateListeners.delete(listener) }
  }

  /** 通知状态订阅者（单个监听器异常不影响其他监听器） */
  private _notifyState(): void {
    for (const listener of [...this.stateListeners]) {
      try {
        listener()
      } catch (err) {
        logger.warn('Plugin state listener error:', err)
      }
    }
  }

  // ========================================================================
  // 注册
  // ========================================================================

  register(plugin: BasePlugin): { ok: boolean; error?: string } {
    if (this.plugins.has(plugin.manifest.id)) {
      return { ok: false, error: `Plugin "${plugin.manifest.id}" already registered` }
    }

    const validation = validateManifest(plugin.manifest)
    if (!validation.valid) {
      return { ok: false, error: `Invalid manifest: ${validation.errors.join('; ')}` }
    }

    this.plugins.set(plugin.manifest.id, {
      plugin,
      manifest: plugin.manifest,
      status: PluginStatus.REGISTERED,
      error: null,
    })

    logger.info(`Registered plugin: ${plugin.manifest.id}`)
    this._notifyState()
    return { ok: true }
  }

  registerAll(plugins: BasePlugin[]): { registered: string[]; failed: Array<{ id: string; error: string }> } {
    const registered: string[] = []
    const failed: Array<{ id: string; error: string }> = []

    for (const plugin of plugins) {
      const result = this.register(plugin)
      if (result.ok) registered.push(plugin.manifest.id)
      else failed.push({ id: plugin.manifest.id, error: result.error! })
    }

    return { registered, failed }
  }

  // ========================================================================
  // 生命周期
  // ========================================================================

  async load(pluginId: string): Promise<{ ok: boolean; error?: string }> {
    const record = this.getRecord(pluginId)
    if (!record) return { ok: false, error: `Plugin "${pluginId}" not found` }
    if (record.status === PluginStatus.LOADED || record.status === PluginStatus.ENABLED) {
      return { ok: true }
    }

    // B2（P1）：加载前版本/依赖兼容性门禁（缺依赖 / 版本不符 → 记错误态并拒绝，不静默）
    this._checkCompatibility()

    // 确保依赖已加载（B2：_resolveDependencyOrder 带检环 + 缺失校验，循环依赖会记错误态并拒绝，
    // 而非旧版递归 await 相互挂起）
    let deps: string[]
    try {
      deps = await this._resolveDependencyOrder(pluginId)
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
    for (const depId of deps) {
      if (depId !== pluginId) {
        await this.load(depId)
      }
    }

    const ok = await this._runHook(pluginId, 'onLoad', record.plugin.onLoad.bind(record.plugin))
    if (ok) {
      record.status = PluginStatus.LOADED
      this._notifyState()
    }
    return ok ? { ok: true } : { ok: false, error: `onLoad failed for ${pluginId}` }
  }

  async enable(pluginId: string): Promise<{ ok: boolean; error?: string }> {
    const record = this.getRecord(pluginId)
    if (!record) return { ok: false, error: `Plugin "${pluginId}" not found` }
    if (record.status === PluginStatus.ENABLED) return { ok: true }

    // 确保已加载
    if (record.status !== PluginStatus.LOADED) {
      const loadResult = await this.load(pluginId)
      if (!loadResult.ok) return loadResult
    }

    // 启用依赖
    for (const depId of Object.keys(record.manifest.dependencies || {})) {
      await this.enable(depId)
    }

    const ok = await this._runHook(pluginId, 'onEnable', record.plugin.onEnable.bind(record.plugin))
    if (ok) {
      record.status = PluginStatus.ENABLED
      this.enabledIds.add(pluginId)
      this._saveState()
      this._notifyState()
    }
    return ok ? { ok: true } : { ok: false, error: `onEnable failed for ${pluginId}` }
  }

  async disable(pluginId: string): Promise<{ ok: boolean }> {
    const record = this.getRecord(pluginId)
    if (!record || record.status !== PluginStatus.ENABLED) return { ok: true }

    // 先禁用依赖方
    for (const [id, rec] of this.plugins) {
      if (rec.manifest.dependencies?.[pluginId]) {
        await this.disable(id)
      }
    }

    await this._runHook(pluginId, 'onDisable', record.plugin.onDisable.bind(record.plugin))
    record.status = PluginStatus.DISABLED
    this.enabledIds.delete(pluginId)
    this._saveState()
    this._notifyState()
    return { ok: true }
  }

  async uninstall(pluginId: string): Promise<{ ok: boolean }> {
    const record = this.getRecord(pluginId)
    if (!record) return { ok: true }

    if (record.status === PluginStatus.ENABLED) {
      await this.disable(pluginId)
    }

    await this._runHook(pluginId, 'onUninstall', record.plugin.onUninstall.bind(record.plugin))
    record.plugin.sandbox.cleanup()
    this.plugins.delete(pluginId)
    this.enabledIds.delete(pluginId)
    this._saveState()
    this._notifyState()
    logger.info(`Uninstalled plugin: ${pluginId}`)
    return { ok: true }
  }

  async enableAll(): Promise<void> {
    const order = await this._getTopologicalOrder()
    for (const id of order) {
      await this.enable(id)
    }
  }

  /**
   * 设置某插件的启用状态（供设置面板管理界面调用）。
   * 启用时自动先加载，禁用时自动释放定时器/退订事件，
   * 两个方向都会把结果写回 localStorage，重启后由 restoreEnabled() 恢复。
   */
  async setEnabled(pluginId: string, enabled: boolean): Promise<{ ok: boolean; error?: string }> {
    if (enabled) return this.enable(pluginId)
    return this.disable(pluginId)
  }

  /**
   * 启动时恢复上次「已启用」的插件，而不是无条件启用所有插件。
   * 白名单中已卸载/未注册的 id 会被清理，避免残留无效条目。
   */
  async restoreEnabled(): Promise<void> {
    if (this.enabledIds.size === 0) return
    // 清理白名单中已不存在于注册表的 id（例如已被卸载的插件）
    for (const id of Array.from(this.enabledIds)) {
      if (!this.plugins.has(id)) this.enabledIds.delete(id)
    }
    if (this.enabledIds.size === 0) return
    const order = await this._getTopologicalOrder()
    for (const id of order) {
      if (!this.enabledIds.has(id)) continue
      await this.enable(id)
    }
    this._saveState()
  }

  async disableAll(): Promise<void> {
    for (const id of [...this.enabledIds].reverse()) {
      await this.disable(id)
    }
  }

  async destroy(): Promise<void> {
    await this.disableAll()
    for (const [id, record] of this.plugins) {
      await this._runHook(id, 'onDestroy', record.plugin.onDestroy.bind(record.plugin))
      record.plugin.sandbox.cleanup()
    }
    this.plugins.clear()
    this.enabledIds.clear()
    this.eventBus.clear()
  }

  // ========================================================================
  // 事件总线
  // ========================================================================

  subscribe(pluginId: string, event: SystemEvent, handler: (data: unknown) => void): void {
    const key = `${pluginId}:${event}`
    if (!this.eventBus.has(key)) this.eventBus.set(key, [])
    this.eventBus.get(key)!.push({ source: pluginId, handler })
  }

  unsubscribe(pluginId: string, event: SystemEvent, handler: (data: unknown) => void): void {
    const key = `${pluginId}:${event}`
    const handlers = this.eventBus.get(key)
    if (!handlers) return
    const idx = handlers.findIndex((h) => h.handler === handler)
    if (idx !== -1) handlers.splice(idx, 1)
  }

  broadcast(sourceId: string, event: SystemEvent, data: unknown): void {
    // 全局订阅
    const globalKey = `*:${event}`
    const globalHandlers = this.eventBus.get(globalKey) || []
    // 特定插件订阅
    const specificHandlers = this.eventBus.get(`${sourceId}:${event}`) || []

    for (const { handler } of [...globalHandlers, ...specificHandlers]) {
      try {
        handler(data)
      } catch (err) {
        logger.warn(`Event handler error for ${event}:`, err)
      }
    }
  }

  // ========================================================================
  // 查询
  // ========================================================================

  getPlugin<T extends BasePlugin = BasePlugin>(pluginId: string): T | null {
    return (this.plugins.get(pluginId)?.plugin as T) || null
  }

  getAllPlugins(): Array<{ id: string; name: string; version: string; status: string; error: string | null }> {
    return Array.from(this.plugins.values()).map((r) => ({
      id: r.manifest.id,
      name: r.manifest.name,
      version: r.manifest.version,
      status: r.status,
      error: r.error,
    }))
  }

  getHealth() {
    const plugins = this.getAllPlugins()
    return {
      total: plugins.length,
      enabled: plugins.filter((p) => p.status === PluginStatus.ENABLED).length,
      error: plugins.filter((p) => p.status === PluginStatus.ERROR).length,
      details: plugins,
    }
  }

  has(pluginId: string): boolean {
    return this.plugins.has(pluginId)
  }

  isEnabled(pluginId: string): boolean {
    return this.enabledIds.has(pluginId)
  }

  // ========================================================================
  // 内部方法
  // ========================================================================

  private getRecord(pluginId: string) {
    return this.plugins.get(pluginId)
  }

  private async _runHook(pluginId: string, hookName: string, fn: () => Promise<void>): Promise<boolean> {
    // 用 Promise.race 而非在 setTimeout 里 throw：
    // setTimeout 内的 throw 发生在非 async 上下文，无法被 await 捕获（unhandled rejection），
    // 原实现超时后 Promise 永远挂起。改为 race 后超时路径以 rejected Promise 收敛，
    // 被 catch 正常处理；fn 仍在后台执行（无法取消），但调用方不再被阻塞。
    // 注意：fn 完成时必须 clearTimeout，否则超时 Promise 在 3s 后 reject 无人观察，
    // Node 15+ 将 unhandled rejection 视为致命错误导致进程崩溃。
    let timer: ReturnType<typeof setTimeout> | null = null
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Hook "${hookName}" timed out after ${HOOK_TIMEOUT}ms`))
      }, HOOK_TIMEOUT)
      // 避免 Node 进程因该定时器挂起而无法退出（测试 / 退出阶段）
      ;(timer as { unref?: () => void }).unref?.()
    })

    try {
      await Promise.race([fn(), timeout])
      if (timer) clearTimeout(timer)
      return true
    } catch (error) {
      if (timer) clearTimeout(timer)
      const record = this.getRecord(pluginId)
      if (record) {
        record.error = error instanceof Error ? error.message : String(error)
        record.status = PluginStatus.ERROR
      }
      logger.error(`[${pluginId}] ${hookName} failed:`, error)
      this._notifyState()
      return false
    }
  }

  private async _resolveDependencyOrder(pluginId: string): Promise<string[]> {
    // B2（P1）：复用 manifest.resolveDependencies（带 visiting 检环 + 依赖缺失校验），
    // 取代旧版只 visited 的遍历（循环依赖会静默返回不完整顺序）。构建 manifest 映射：
    const pluginMap = new Map<string, PluginManifest>()
    for (const [id, rec] of this.plugins) pluginMap.set(id, rec.manifest)
    const res = resolveDependencies(pluginMap, pluginId)
    if (!res.ok) {
      // 循环依赖 / 缺失依赖：记录错误态并拒绝加载，而非相互挂起（旧递归 await 会死锁）
      const record = this.plugins.get(pluginId)
      if (record) {
        record.error = res.error ?? 'dependency resolution failed'
        record.status = PluginStatus.ERROR
      }
      logger.error(`[PluginManager] ${pluginId} 依赖解析失败: ${res.error}`)
      throw new Error(res.error ?? `dependency resolution failed for ${pluginId}`)
    }
    return res.order
  }

  private async _getTopologicalOrder(): Promise<string[]> {
    // B2（P1）：全量拓扑排序。逐个插件走 resolveDependencies（检环 + 缺失校验），
    // 汇总去重；任一插件存在循环/缺失依赖即记错误态并抛出，避免 load 递归挂起。
    const pluginMap = new Map<string, PluginManifest>()
    for (const [id, rec] of this.plugins) pluginMap.set(id, rec.manifest)
    const order: string[] = []
    const seen = new Set<string>()
    for (const id of this.plugins.keys()) {
      const res = resolveDependencies(pluginMap, id)
      if (!res.ok) {
        const record = this.plugins.get(id)
        if (record) {
          record.error = res.error ?? 'dependency resolution failed'
          record.status = PluginStatus.ERROR
        }
        logger.error(`[PluginManager] ${id} 依赖解析失败: ${res.error}`)
        throw new Error(res.error ?? `dependency resolution failed for ${id}`)
      }
      for (const depId of res.order) if (!seen.has(depId)) { seen.add(depId); order.push(depId) }
    }
    return order
  }

  /** B2：加载前版本兼容性门禁（缺依赖 / 版本不符 → 拒绝，不静默） */
  private _checkCompatibility(): void {
    const pluginMap = new Map<string, PluginManifest>()
    for (const [id, rec] of this.plugins) pluginMap.set(id, rec.manifest)
    const res = checkCompatibility(pluginMap)
    if (!res.ok) {
      for (const { pluginId, issue } of res.issues) {
        const record = this.plugins.get(pluginId)
        if (record) {
          record.error = issue
          record.status = PluginStatus.ERROR
          logger.error(`[PluginManager] ${pluginId} 兼容性校验失败: ${issue}`)
        }
      }
      this._notifyState()
    }
  }

  private _saveState(): void {
    try {
      localStorage.setItem(this._storageKey, JSON.stringify({
        enabledPlugins: Array.from(this.enabledIds),
        timestamp: Date.now(),
      }))
    } catch { /* ignore */ }
  }

  private _loadState(): void {
    try {
      const raw = localStorage.getItem(this._storageKey)
      if (raw) {
        const state = JSON.parse(raw)
        if (state.enabledPlugins) {
          this.enabledIds.clear()
          state.enabledPlugins.forEach((id: string) => this.enabledIds.add(id))
        }
      }
    } catch { /* ignore */ }
  }
}

// ============================================================================
// 类型定义
// ============================================================================

interface PluginRecord {
  plugin: BasePlugin
  manifest: PluginManifest
  status: PluginStatus
  error: string | null
}

export default PluginManager
