/**
 * PluginManager - 插件管理器 v2.1
 *
 * 核心能力：
 * 1. 插件注册 / 加载 / 启用 / 禁用 / 卸载，状态同步回插件实例（BasePlugin.status / error）
 * 2. 依赖解析、循环依赖检测、版本兼容性门禁（不兼容拒绝加载，不静默）
 * 3. 错误边界隔离（生命周期钩子超时 / 异常记错误态，不拖垮播放器）
 * 4. 跨插件事件总线（emit → 所有订阅该事件的插件；宿主事件 sourceId = 'host'）
 * 5. 上下文自动注入（注册时按权限裁剪后注入 PluginAppContext）
 * 6. 健康检查与状态订阅（设置页实时刷新）
 */

import { Logger } from '@/utils/logger'
import {
  PluginStatus,
  SystemEvent,
  type PluginConfigFieldSchema,
  type PluginManifest,
  type PluginPermission,
} from './interfaces'
import { BasePlugin, type PluginAppContext } from './PluginBase'
import {
  validateManifest,
  resolveDependencies,
  checkCompatibility,
  checkPluginCompatibility,
} from './manifest'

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
// 类型定义
// ============================================================================

interface PluginRecord {
  plugin: BasePlugin
  manifest: PluginManifest
  status: PluginStatus
  error: string | null
}

interface EventSubscription {
  /** 订阅方插件 id（或宿主注入的上下文标识） */
  source: string
  handler: (data: unknown) => void
}

/** 合法系统事件集合（广播 / 订阅入口校验用） */
const KNOWN_SYSTEM_EVENTS: ReadonlySet<string> = new Set<string>(Object.values(SystemEvent))

/** 插件摘要（设置页列表 / 健康检查使用） */
export interface PluginSummary {
  id: string
  name: string
  version: string
  status: string
  error: string | null
  description: string
  author: string
  icon?: string
  permissions: PluginPermission[]
  capabilities: string[]
  /** 核心插件：不可停用（停用会导致宿主功能断链） */
  core: boolean
  /** 配置项 Schema（设置页据此渲染表单） */
  configSchema: Record<string, PluginConfigFieldSchema>
  /** 配置项当前值（已含 schema 默认值回落） */
  config: Record<string, unknown>
}

/** 安装结果：区分“未安装”“已安装但启用失败”“已安装并启用”，避免把启用失败误报为安装失败 */
export interface PluginInstallResult {
  ok: boolean
  installed: boolean
  enabled: boolean
  error?: string
}

// ============================================================================
// PluginManager
// ============================================================================

export class PluginManager {
  private readonly plugins = new Map<string, PluginRecord>()
  private readonly enabledIds = new Set<string>()
  /** 已移除的内置插件 id（持久化：重启后 registry 跳过注册，可在设置页重新安装） */
  private readonly uninstalledIds = new Set<string>()
  /** 事件名 → 订阅列表（广播时通知该事件的全部订阅者） */
  private readonly eventBus = new Map<string, EventSubscription[]>()
  private readonly _storageKey = 'plugin_manager_state'
  /** 插件注册 / 状态变化订阅者（设置页实时同步 UI 用） */
  private readonly stateListeners = new Set<() => void>()
  /** 宿主注入的上下文工厂（按插件权限裁剪，注册时自动注入） */
  private contextFactory: ((plugin: BasePlugin) => PluginAppContext) | null = null
  /**
   * 生命周期代际令牌：restoreEnabled / destroy 开始时递增。
   * 并发的恢复流程在每次 await 后检查令牌，发现已过期立即中止，
   * 避免 StrictMode 双挂载 / 快速刷新时「已销毁的实例又被恢复流程启用」。
   */
  private _lifecycleEpoch = 0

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

  /** 统一更新记录状态 + 插件实例状态 + 通知订阅者，避免两边状态漂移 */
  private _setStatus(record: PluginRecord, status: PluginStatus, error: string | null = null): void {
    record.status = status
    record.error = error
    record.plugin.status = status
    record.plugin.error = error
    this._notifyState()
  }

  // ========================================================================
  // 上下文注入
  // ========================================================================

  /**
   * 设置插件上下文工厂：注册插件时自动按 manifest.permissions 裁剪上下文并注入；
   * 已注册的插件会立即补注入（支持宿主启动后再设置工厂的时序）。
   */
  setContextFactory(factory: (plugin: BasePlugin) => PluginAppContext): void {
    this.contextFactory = factory
    for (const record of this.plugins.values()) {
      this._injectContext(record.plugin)
    }
  }

  private _injectContext(plugin: BasePlugin): void {
    if (!this.contextFactory) return
    try {
      const nextContext = this.contextFactory(plugin)
      // 热替换上下文时先回收旧上下文建立的音频桥订阅，再注入新上下文
      plugin.disposeAppResources()
      plugin.injectApp(nextContext)
    } catch (err) {
      logger.warn(`[PluginManager] 注入插件上下文失败: ${plugin.manifest.id}`, err)
    }
  }

  // ========================================================================
  // 注册
  // ========================================================================

  register(plugin: BasePlugin): { ok: boolean; error?: string } {
    if (this.plugins.has(plugin.manifest.id)) {
      return { ok: false, error: `Plugin "${plugin.manifest.id}" already registered` }
    }
    if (this.uninstalledIds.has(plugin.manifest.id)) {
      return { ok: false, error: `Plugin "${plugin.manifest.id}" was uninstalled; use install() to reinstall` }
    }

    const validation = validateManifest(plugin.manifest)
    if (!validation.valid) {
      return { ok: false, error: `Invalid manifest: ${validation.errors.join('; ')}` }
    }

    const record: PluginRecord = {
      plugin,
      manifest: plugin.manifest,
      status: PluginStatus.REGISTERED,
      error: null,
    }
    this.plugins.set(plugin.manifest.id, record)
    this._injectContext(plugin)
    this._setStatus(record, PluginStatus.REGISTERED, null)

    logger.info(`Registered plugin: ${plugin.manifest.id}`)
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
    // LOADED / ENABLED / DISABLED 均视为已加载完成，避免禁用后再启用重复执行 onLoad
    if (
      record.status === PluginStatus.LOADED ||
      record.status === PluginStatus.ENABLED ||
      record.status === PluginStatus.DISABLED
    ) {
      return { ok: true }
    }
    // 记录代际：await 期间若发生 destroy / 新一轮 restore，视为取消，避免启用已销毁实例
    const epoch = this._lifecycleEpoch
    const isCancelled = () => epoch !== this._lifecycleEpoch || this.plugins.get(pluginId) !== record

    // 加载前版本/依赖兼容性门禁：仅校验该插件自身声明的依赖，不兼容则拒绝加载并记错误态
    const compatError = this._checkPluginCompatibility(pluginId, record)
    if (compatError) return { ok: false, error: compatError }

    // 依赖解析带检环 + 缺失校验：循环依赖会记错误态并拒绝，不相互挂起
    let deps: string[]
    try {
      deps = await this._resolveDependencyOrder(pluginId)
    } catch (e) {
      const message = (e as Error).message
      this._setStatus(record, PluginStatus.ERROR, message)
      return { ok: false, error: message }
    }
    if (isCancelled()) return { ok: false, error: 'Plugin lifecycle cancelled' }
    for (const depId of deps) {
      if (depId === pluginId) continue
      const depResult = await this.load(depId)
      if (!depResult.ok) {
        const message = `Dependency "${depId}" failed to load: ${depResult.error ?? 'unknown error'}`
        this._setStatus(record, PluginStatus.ERROR, message)
        return { ok: false, error: message }
      }
      if (isCancelled()) return { ok: false, error: 'Plugin lifecycle cancelled' }
    }

    // 停用 / 失败清理会关闭定时器追踪：加载阶段重新打开，允许 onLoad 正常初始化
    record.plugin.sandbox.timers.open()
    const ok = await this._runHook(pluginId, 'onLoad', record.plugin.onLoad.bind(record.plugin))
    if (isCancelled()) {
      this._cleanupRuntimeResources(pluginId, record.plugin)
      return { ok: false, error: 'Plugin lifecycle cancelled' }
    }
    if (ok) {
      this._setStatus(record, PluginStatus.LOADED, null)
      return { ok: true }
    }
    // 加载失败：回收 onLoad 期间可能已创建的定时器 / 订阅
    this._cleanupRuntimeResources(pluginId, record.plugin)
    return { ok: false, error: record.error ?? `onLoad failed for ${pluginId}` }
  }

  async enable(pluginId: string): Promise<{ ok: boolean; error?: string }> {
    const record = this.getRecord(pluginId)
    if (!record) return { ok: false, error: `Plugin "${pluginId}" not found` }
    if (record.status === PluginStatus.ENABLED) return { ok: true }
    // 停用 / 失败清理会关闭定时器追踪：本次启用重新打开
    record.plugin.sandbox.timers.open()
    const epoch = this._lifecycleEpoch
    const isCancelled = () => epoch !== this._lifecycleEpoch || this.plugins.get(pluginId) !== record

    // 确保已加载（ERROR 状态允许重试；DISABLED 视为已加载，直接走 onEnable）
    if (record.status !== PluginStatus.LOADED && record.status !== PluginStatus.DISABLED) {
      const loadResult = await this.load(pluginId)
      if (!loadResult.ok) return loadResult
      if (isCancelled()) return { ok: false, error: 'Plugin lifecycle cancelled' }
    }

    // 启用依赖：依赖启用失败时本插件也不启用，避免半可用状态
    for (const depId of Object.keys(record.manifest.dependencies ?? {})) {
      const depResult = await this.enable(depId)
      if (!depResult.ok) {
        const message = `Dependency "${depId}" failed to enable: ${depResult.error ?? 'unknown error'}`
        this._setStatus(record, PluginStatus.ERROR, message)
        return { ok: false, error: message }
      }
      if (isCancelled()) return { ok: false, error: 'Plugin lifecycle cancelled' }
    }

    const ok = await this._runHook(pluginId, 'onEnable', record.plugin.onEnable.bind(record.plugin))
    if (isCancelled()) {
      // onEnable 期间系统被销毁 / 新一轮恢复接管：无论注册表是否已清空，都尽力回收刚建立的
      // 外部订阅等副作用（沙盒定时器、AudioBridge 订阅与事件总线订阅），且不写入启用白名单。
      if (ok) {
        try {
          await record.plugin.onDisable()
        } catch {
          // 清理失败不覆盖取消语义
        }
      }
      this._cleanupRuntimeResources(pluginId, record.plugin)
      return { ok: false, error: 'Plugin lifecycle cancelled' }
    }
    if (ok) {
      this.enabledIds.add(pluginId)
      this._saveState()
      this._setStatus(record, PluginStatus.ENABLED, null)
      return { ok: true }
    }
    // 启用失败：回收 onEnable 半初始化阶段创建的定时器 / 订阅（失败重试时不会叠加）
    this._cleanupRuntimeResources(pluginId, record.plugin)
    return { ok: false, error: record.error ?? `onEnable failed for ${pluginId}` }
  }

  async disable(pluginId: string): Promise<{ ok: boolean; error?: string }> {
    return this._disable(pluginId, false)
  }

  /**
   * 停用实现。
   * @param force true 时忽略「核心插件不可停用」限制且不写盘（仅用于销毁 / 卸载清理，
   *   避免把用户上次的启用选择覆盖成空白名单）
   */
  private async _disable(pluginId: string, force: boolean): Promise<{ ok: boolean; error?: string }> {
    const record = this.getRecord(pluginId)
    if (!record || record.status !== PluginStatus.ENABLED) return { ok: true }

    // 核心插件：数据/能力被宿主核心模块依赖，拒绝停用（避免艺人中心、智能播放列表等断链）
    if (record.manifest.core && !force) {
      const message = `核心插件「${record.manifest.name}」不支持停用`
      logger.warn(`[PluginManager] ${message}`)
      return { ok: false, error: message }
    }

    // 先禁用依赖方
    for (const [id, rec] of this.plugins) {
      if (rec.manifest.dependencies?.[pluginId] && rec.status === PluginStatus.ENABLED) {
        await this._disable(id, force)
      }
    }

    const ok = await this._runHook(pluginId, 'onDisable', record.plugin.onDisable.bind(record.plugin))
    // 无论 onDisable 是否成功：停用后回收定时器、音频桥订阅与事件总线订阅，
    // 避免插件漏清 / 钩子抛错 / 超时时已停用插件仍在后台运行或响应事件
    this._cleanupRuntimeResources(pluginId, record.plugin)
    this.enabledIds.delete(pluginId)
    if (!force) this._saveState()
    if (ok) {
      this._setStatus(record, PluginStatus.DISABLED, null)
      return { ok: true }
    }
    // 钩子失败已由 _runHook 记为 ERROR 并通知状态订阅者；返回失败原因供界面提示
    return { ok: false, error: record.error ?? `onDisable failed for ${pluginId}` }
  }

  async uninstall(pluginId: string): Promise<{ ok: boolean; error?: string }> {
    const record = this.getRecord(pluginId)
    if (!record) return { ok: true }

    // 核心插件的数据由宿主核心模块持有：不允许停用，也不允许移除
    if (record.manifest.core) {
      const message = `核心插件「${record.manifest.name}」不支持移除`
      logger.warn(`[PluginManager] ${message}`)
      return { ok: false, error: message }
    }

    if (record.status === PluginStatus.ENABLED) {
      // 核心插件已在上方拒绝；onDisable 失败不应阻止卸载，
      // 后续会强制回收运行期资源并清理本地存储
      await this.disable(pluginId)
    }

    await this._runHook(pluginId, 'onUninstall', record.plugin.onUninstall.bind(record.plugin))
    this._cleanupRuntimeResources(pluginId, record.plugin)
    // 卸载兜底清理本地存储：插件漏清 / onUninstall 抛错或超时也保证不残留 plugin:{id}.* 数据
    record.plugin.sandbox.storage.clear()
    record.plugin.sandbox.close()
    this.plugins.delete(pluginId)
    this.enabledIds.delete(pluginId)
    // 持久化移除名单：重启后 registry 跳过该内置插件，设置页可重新安装
    this.uninstalledIds.add(pluginId)
    this._saveState()
    record.plugin.status = PluginStatus.UNINSTALLED
    record.plugin.error = null
    this._notifyState()
    logger.info(`Uninstalled plugin: ${pluginId}`)
    return { ok: true }
  }

  /**
   * 安装（重新安装）插件：清除移除标记 → 注册 → 自动启用。
   * 返回 installed / enabled 分离结果：注册成功但启用失败时 ok=false、installed=true，
   * 插件仍留在注册表中处于 ERROR 态，可在设置页点「重试」。
   */
  async install(plugin: BasePlugin): Promise<PluginInstallResult> {
    const id = plugin.manifest.id
    if (this.plugins.has(id)) {
      return { ok: false, installed: true, enabled: this.isEnabled(id), error: `Plugin "${id}" already registered` }
    }
    const wasUninstalled = this.uninstalledIds.delete(id)
    const res = this.register(plugin)
    if (!res.ok) {
      if (wasUninstalled) this.uninstalledIds.add(id)
      return { ok: false, installed: false, enabled: false, error: res.error }
    }
    this._saveState()
    this._notifyState()
    const enableRes = await this.enable(id)
    if (enableRes.ok) return { ok: true, installed: true, enabled: true }
    return { ok: false, installed: true, enabled: false, error: enableRes.error ?? `onEnable failed for ${id}` }
  }

  isUninstalled(pluginId: string): boolean {
    return this.uninstalledIds.has(pluginId)
  }

  getUninstalledPluginIds(): string[] {
    return Array.from(this.uninstalledIds)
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
   * 首次安装默认启用指定内置插件（仅当 localStorage 尚无 plugin_manager_state 时生效）。
   *
   * 用于让内置能力与宿主设置默认值保持一致（如 settings.spectrumBackgroundEnabled 默认 true，
   * 对应的 spectrum-background 插件也须在全新安装时默认启用，否则开关勾选但背景层不渲染）。
   * 同步写入白名单，使紧随其后的 restoreEnabled() 能立即激活并由渲染层首帧读到启用态；
   * 一旦状态落盘（含用户停用后的空名单），后续完全尊重用户选择，不再复活。
   */
  seedFirstRunEnabled(pluginIds: string[]): void {
    if (localStorage.getItem(this._storageKey) !== null) return
    let seeded = false
    for (const id of pluginIds) {
      if (this.plugins.has(id) && !this.uninstalledIds.has(id)) {
        this.enabledIds.add(id)
        seeded = true
      }
    }
    if (seeded) this._saveState()
  }

  /**
   * 启动时恢复上次「已启用」的插件，而不是无条件启用所有插件。
   * 白名单中已卸载/未注册的 id 会被清理，避免残留无效条目。
   */
  async restoreEnabled(): Promise<void> {
    // 新的恢复流程递增代际：此前仍在进行的 restore / enable 会因代际过期而中止
    const epoch = ++this._lifecycleEpoch
    // 重新读取持久化白名单：内存集合可能在 destroy() / 单例重置后为空，
    // 只依赖构造期 _loadState() 会导致「存储里有、内存里没」时静默不恢复。
    this._loadState()
    // 清理白名单中已不存在于注册表或已被移除的 id
    for (const id of Array.from(this.enabledIds)) {
      if (!this.plugins.has(id) || this.uninstalledIds.has(id)) this.enabledIds.delete(id)
    }
    // 核心插件始终启用：不依赖历史白名单（首次安装 / 升级后旧白名单未包含时也会自动启用）
    for (const [id, record] of this.plugins) {
      if (record.manifest.core && !this.uninstalledIds.has(id)) this.enabledIds.add(id)
    }
    if (this.enabledIds.size === 0) return

    // 拓扑排序失败（存在坏插件）时退回逐个 enable，由 enable 自行做依赖门禁，避免一个坏插件阻断全部恢复
    let order: string[]
    try {
      order = await this._getTopologicalOrder()
    } catch (e) {
      logger.error('[PluginManager] restoreEnabled 拓扑排序失败，改为逐个恢复:', e)
      order = Array.from(this.enabledIds)
    }
    if (epoch !== this._lifecycleEpoch) return
    for (const id of order) {
      if (epoch !== this._lifecycleEpoch) {
        logger.info('[PluginManager] 恢复流程被新的生命周期操作取消')
        return
      }
      if (!this.enabledIds.has(id)) continue
      try {
        await this.enable(id)
      } catch (e) {
        logger.error(`[PluginManager] 恢复插件 ${id} 失败:`, e)
      }
    }
    if (epoch === this._lifecycleEpoch) this._saveState()
  }

  async disableAll(): Promise<void> {
    for (const id of [...this.enabledIds].reverse()) {
      await this.disable(id)
    }
  }

  /**
   * 销毁插件系统（应用卸载 / 重挂载时调用）。
   *
   * 注意：销毁**不代表用户改变了启用选择**，因此这里用 force 停用并且不写盘，
   * 结束后把白名单原样写回。否则 StrictMode 双挂载、Ctrl+R 刷新等场景会把
   * 「已启用插件」持久化成空数组，重启后 resume / stats 等全部消失。
   */
  async destroy(): Promise<void> {
    // 递增代际：使所有进行中的 restoreEnabled / enable / load 在下一个检查点中止
    this._lifecycleEpoch++
    const persisted = Array.from(this.enabledIds)
    for (const id of [...this.enabledIds].reverse()) {
      await this._disable(id, true)
    }
    for (const [id, record] of this.plugins) {
      await this._runHook(id, 'onDestroy', record.plugin.onDestroy.bind(record.plugin))
      this._cleanupRuntimeResources(id, record.plugin)
      // 销毁保留存储数据，但关闭沙盒：阻止晚到钩子继续写入或调度定时器
      record.plugin.sandbox.close()
    }
    this.plugins.clear()
    this.enabledIds.clear()
    // 还原并回写启用白名单，保证下次挂载 restoreEnabled() 能恢复
    for (const id of persisted) this.enabledIds.add(id)
    this._saveState()
    this.eventBus.clear()
    this._notifyState()
  }

  // ========================================================================
  // 事件总线
  // ========================================================================

  /**
   * 订阅系统事件。同一事件可被多个插件同时订阅；
   * 插件 emit 或宿主 broadcast 时，所有订阅该事件的回调都会收到通知。
   */
  subscribe(pluginId: string, event: SystemEvent, handler: (data: unknown) => void): void {
    if (!KNOWN_SYSTEM_EVENTS.has(event)) {
      logger.warn(`[PluginManager] 未知事件 "${String(event)}"，订阅被忽略（来源：${pluginId}）`)
      return
    }
    const list = this.eventBus.get(event) ?? []
    list.push({ source: pluginId, handler })
    this.eventBus.set(event, list)
  }

  unsubscribe(pluginId: string, event: SystemEvent, handler: (data: unknown) => void): void {
    const list = this.eventBus.get(event)
    if (!list) return
    const idx = list.findIndex((h) => h.source === pluginId && h.handler === handler)
    if (idx !== -1) list.splice(idx, 1)
    if (list.length === 0) this.eventBus.delete(event)
  }

  /**
   * 广播事件。
   * - 事件必须是已知 SystemEvent，未知事件直接丢弃；
   * - 宿主（sourceId = 'host'）可广播任意已知事件；
   * - 插件来源必须已在注册表中且 `manifest.emits` 显式声明该事件，否则丢弃并记警告。
   *   注意：该约束针对经 BasePlugin.emit / PluginAppContext.$pluginManager（已绑定插件身份）的
   *   正常调用路径；同上下文恶意代码仍可直接访问模块，见开发者文档信任模型。
   */
  broadcast(sourceId: string, event: SystemEvent, data: unknown): void {
    if (!KNOWN_SYSTEM_EVENTS.has(event)) {
      logger.warn(`[PluginManager] 丢弃未知事件 "${String(event)}"（来源：${sourceId}）`)
      return
    }
    if (sourceId !== 'host') {
      const sourceRecord = this.getRecord(sourceId)
      if (!sourceRecord) {
        logger.warn(`[PluginManager] 丢弃未注册来源 "${sourceId}" 的事件 ${event}`)
        return
      }
      if (!Array.isArray(sourceRecord.manifest.emits) || !sourceRecord.manifest.emits.includes(event)) {
        logger.warn(`[PluginManager] 插件 "${sourceId}" 未在 manifest.emits 声明事件 ${event}，已丢弃`)
        return
      }
    }
    const handlers = this.eventBus.get(event)
    if (!handlers || handlers.length === 0) return
    // 复制一份再遍历：回调内退订/新增订阅不影响本次分发
    for (const { handler } of [...handlers]) {
      try {
        handler(data)
      } catch (err) {
        logger.warn(`Event handler error for ${event} (source: ${sourceId}):`, err)
      }
    }
  }

  /** 宿主事件广播入口（sourceId 固定为 'host'） */
  emit(event: SystemEvent, data?: unknown): void {
    this.broadcast('host', event, data)
  }

  /** 是否存在某事件的订阅者（宿主高频事件可据此跳过负载构造） */
  hasSubscribers(event: SystemEvent): boolean {
    return (this.eventBus.get(event)?.length ?? 0) > 0
  }

  /** 移除某插件的全部事件订阅（停用 / 卸载 / 销毁时防泄漏） */
  private _removeSubscriptionsBy(pluginId: string): void {
    for (const [event, list] of this.eventBus) {
      const next = list.filter((h) => h.source !== pluginId)
      if (next.length > 0) this.eventBus.set(event, next)
      else this.eventBus.delete(event)
    }
  }

  /**
   * 回收插件运行期资源：关闭定时器追踪（阻止迟到的异步钩子重新调度）、
   * 清理上下文注入的音频桥订阅与事件总线订阅；
   * 不清理持久化存储（销毁需保留数据，卸载另由 uninstall 兜底清理）。
   * 再次启用时由 enable()/load() 重新打开定时器追踪。
   */
  private _cleanupRuntimeResources(pluginId: string, plugin: BasePlugin): void {
    plugin.sandbox.timers.close()
    plugin.disposeAppResources()
    this._removeSubscriptionsBy(pluginId)
  }

  // ========================================================================
  // 查询
  // ========================================================================

  getPlugin<T extends BasePlugin = BasePlugin>(pluginId: string): T | null {
    return (this.plugins.get(pluginId)?.plugin as T) || null
  }

  getAllPlugins(): PluginSummary[] {
    return Array.from(this.plugins.values()).map((r) => {
      const schema = r.manifest.configSchema ?? {}
      const configSchema: Record<string, PluginConfigFieldSchema> = {}
      const config: Record<string, unknown> = {}
      for (const [key, field] of Object.entries(schema)) {
        configSchema[key] = { ...field }
        config[key] = r.plugin.getConfig(key)
      }
      return {
        id: r.manifest.id,
        name: r.manifest.name,
        version: r.manifest.version,
        status: r.status,
        error: r.error,
        description: r.manifest.description,
        author: r.manifest.author,
        icon: r.manifest.icon,
        permissions: [...(r.manifest.permissions ?? [])],
        capabilities: [...(r.manifest.capabilities ?? [])],
        core: r.manifest.core === true,
        configSchema,
        config,
      }
    })
  }

  /**
   * 更新插件配置项（设置页表单 / 宿主调用）。
   * 校验由插件 setConfig 按 configSchema 完成；成功后通知状态订阅者并广播配置变更事件。
   */
  updatePluginConfig(pluginId: string, key: string, value: unknown): { ok: boolean; error?: string } {
    const record = this.getRecord(pluginId)
    if (!record) return { ok: false, error: `Plugin "${pluginId}" not found` }
    const ok = record.plugin.setConfig(key, value)
    if (!ok) {
      const message = `配置「${key}」不符合声明的类型要求`
      logger.warn(`[PluginManager] ${pluginId}: ${message}`)
      return { ok: false, error: message }
    }
    this._notifyState()
    this.emit(SystemEvent.PLUGIN_CONFIG_CHANGED, { pluginId, key })
    return { ok: true }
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
        this._setStatus(record, PluginStatus.ERROR, error instanceof Error ? error.message : String(error))
      }
      logger.error(`[${pluginId}] ${hookName} failed:`, error)
      return false
    }
  }

  private async _resolveDependencyOrder(pluginId: string): Promise<string[]> {
    const pluginMap = new Map<string, PluginManifest>()
    for (const [id, rec] of this.plugins) pluginMap.set(id, rec.manifest)
    const res = resolveDependencies(pluginMap, pluginId)
    if (!res.ok) {
      const record = this.plugins.get(pluginId)
      if (record) {
        this._setStatus(record, PluginStatus.ERROR, res.error ?? 'dependency resolution failed')
      }
      logger.error(`[PluginManager] ${pluginId} 依赖解析失败: ${res.error}`)
      throw new Error(res.error ?? `dependency resolution failed for ${pluginId}`)
    }
    return res.order
  }

  private async _getTopologicalOrder(): Promise<string[]> {
    const pluginMap = new Map<string, PluginManifest>()
    for (const [id, rec] of this.plugins) pluginMap.set(id, rec.manifest)
    const order: string[] = []
    const seen = new Set<string>()
    for (const id of this.plugins.keys()) {
      const res = resolveDependencies(pluginMap, id)
      if (!res.ok) {
        const record = this.plugins.get(id)
        if (record) {
          this._setStatus(record, PluginStatus.ERROR, res.error ?? 'dependency resolution failed')
        }
        logger.error(`[PluginManager] ${id} 依赖解析失败: ${res.error}`)
        throw new Error(res.error ?? `dependency resolution failed for ${id}`)
      }
      for (const depId of res.order) if (!seen.has(depId)) { seen.add(depId); order.push(depId) }
    }
    return order
  }

  /** 校验单个插件的依赖兼容性；不通过时记错误态并返回错误文案 */
  private _checkPluginCompatibility(pluginId: string, record: PluginRecord): string | null {
    const pluginMap = new Map<string, PluginManifest>()
    for (const [id, rec] of this.plugins) pluginMap.set(id, rec.manifest)
    const res = checkPluginCompatibility(pluginId, pluginMap)
    if (res.ok) return null
    const message = res.issues.join('; ')
    this._setStatus(record, PluginStatus.ERROR, message)
    logger.error(`[PluginManager] ${pluginId} 兼容性校验失败: ${message}`)
    return message
  }

  /** 全量兼容性检查（诊断用：返回所有不兼容插件与原因，不改变状态） */
  checkAllCompatibility() {
    const pluginMap = new Map<string, PluginManifest>()
    for (const [id, rec] of this.plugins) pluginMap.set(id, rec.manifest)
    return checkCompatibility(pluginMap)
  }

  private _saveState(): void {
    try {
      localStorage.setItem(this._storageKey, JSON.stringify({
        enabledPlugins: Array.from(this.enabledIds),
        uninstalledPlugins: Array.from(this.uninstalledIds),
        timestamp: Date.now(),
      }))
    } catch { /* ignore */ }
  }

  private _loadState(): void {
    try {
      const raw = localStorage.getItem(this._storageKey)
      if (raw) {
        const state = JSON.parse(raw)
        if (Array.isArray(state.enabledPlugins)) {
          this.enabledIds.clear()
          state.enabledPlugins.forEach((id: string) => this.enabledIds.add(id))
        }
        if (Array.isArray(state.uninstalledPlugins)) {
          this.uninstalledIds.clear()
          state.uninstalledPlugins.forEach((id: string) => this.uninstalledIds.add(id))
        }
      }
    } catch { /* ignore */ }
  }
}

export default PluginManager
