/**
 * BasePlugin - 插件基类
 *
 * 所有插件继承此类，实现生命周期钩子。
 */

import { PLUGIN_API_VERSION, PluginStatus, type PluginManifest, type PluginPermission, SystemEvent } from './interfaces'
import { createSandbox, type Sandbox } from './sandbox'
import type { AudioBridge } from './AudioBridge'
import { Logger } from '@/utils/logger'

const logger = Logger.get('PluginBase')

/** 插件事件总线最小接口（避免与 PluginManager 产生循环依赖） */
export interface PluginEventBus {
  broadcast(sourceId: string, event: SystemEvent, data: unknown): void
  subscribe(pluginId: string, event: SystemEvent, handler: (data: unknown) => void): void
  unsubscribe(pluginId: string, event: SystemEvent, handler: (data: unknown) => void): void
}

/** 插件可访问的应用上下文 */
export interface PluginAppContext {
  /** 播放核心只读桥（B1 能力化注入：版本化 + 按权限裁剪，无控制方法） */
  audio: AudioBridge
  resumeFromPosition: (songPath: string, position: number) => boolean
  /** 读取当前频谱可视化模式（宿主注入，插件不直接依赖 uiStore） */
  getSpectrumMode?: () => string
  /** 插件管理器事件总线（由宿主注入） */
  $pluginManager?: PluginEventBus
  /** 宿主内部使用：回收上下文注入的可订阅资源（音频桥订阅），停用 / 卸载 / 销毁时统一调用 */
  $dispose?: () => void
}

export abstract class BasePlugin {
  readonly manifest: PluginManifest
  /** 插件状态（由 PluginManager 管理，外部只读） */
  status: PluginStatus = PluginStatus.UNREGISTERED
  readonly sandbox: Sandbox

  error: string | null = null
  protected _app: PluginAppContext | null = null

  constructor(manifest: PluginManifest) {
    this.manifest = manifest
    this.sandbox = createSandbox(manifest.id)
  }

  /** 注入应用上下文 */
  injectApp(app: PluginAppContext): void {
    this._app = app
  }

  /** 宿主回收上下文注入的订阅资源（不依赖插件 onDisable 自觉；由 PluginManager 调用） */
  disposeAppResources(): void {
    this._app?.$dispose?.()
  }

  /** 是否声明了某项权限（最小权限：未声明的权限一律视为无权限） */
  hasPermission(permission: PluginPermission): boolean {
    return Array.isArray(this.manifest.permissions) && this.manifest.permissions.includes(permission)
  }

  // ======================================================================
  // 生命周期钩子（子类覆盖）
  // ======================================================================

  /** 加载插件数据 */
  async onLoad(): Promise<void> {}

  /** 启用插件（绑定事件等） */
  async onEnable(): Promise<void> {}

  /** 禁用插件（解绑事件等） */
  async onDisable(): Promise<void> {}

  /** 卸载插件（清理数据） */
  async onUninstall(): Promise<void> {}

  /** 应用销毁 */
  async onDestroy(): Promise<void> {}

  // ======================================================================
  // 配置管理
  // ======================================================================

  /** 读取持久化配置对象（容错：损坏值回落空对象） */
  private _readConfig(): Record<string, unknown> {
    const raw = this.sandbox.storage.get<Record<string, unknown>>('config')
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  }

  /** 校验配置值是否符合 manifest.configSchema 声明的类型 */
  private _matchesConfigType(type: string, value: unknown): boolean {
    switch (type) {
      case 'number':
        return typeof value === 'number' && Number.isFinite(value)
      case 'boolean':
        return typeof value === 'boolean'
      case 'string':
        return typeof value === 'string'
      default:
        // 未知类型不做限制（由插件自行校验）
        return true
    }
  }

  /**
   * 读取配置：已存储且类型合法 → 存储值；否则回落 configSchema 默认值 → 调用方默认值。
   */
  getConfig<T = unknown>(key: string, defaultValue?: T): T {
    const config = this._readConfig()
    const schema = this.manifest.configSchema?.[key]
    if (config[key] !== undefined && (!schema || this._matchesConfigType(schema.type, config[key]))) {
      return config[key] as T
    }
    if (schema && schema.default !== undefined) return schema.default as T
    return defaultValue as T
  }

  /**
   * 写入配置：缺少 configSchema 声明的键直接保存；
   * 已声明类型的键先校验类型，不合法时拒绝写入并记录警告（返回 false）。
   */
  setConfig(key: string, value: unknown): boolean {
    const schema = this.manifest.configSchema?.[key]
    if (schema && !this._matchesConfigType(schema.type, value)) {
      logger.warn(`[${this.manifest.id}] 配置 "${key}" 类型应为 ${schema.type}，已拒绝写入`)
      return false
    }
    const config = this._readConfig()
    config[key] = value
    this.sandbox.storage.set('config', config)
    return true
  }

  // ======================================================================
  // 事件
  // ======================================================================

  emit(event: SystemEvent, data?: unknown): void {
    if (this._app?.$pluginManager) {
      this._app.$pluginManager.broadcast(this.manifest.id, event, data)
    }
  }

  on(event: SystemEvent, handler: (data: unknown) => void): void {
    if (this._app?.$pluginManager) {
      this._app.$pluginManager.subscribe(this.manifest.id, event, handler)
    }
  }

  off(event: SystemEvent, handler: (data: unknown) => void): void {
    if (this._app?.$pluginManager) {
      this._app.$pluginManager.unsubscribe(this.manifest.id, event, handler)
    }
  }

  // ======================================================================
  // 快照（调试/测试）
  // ======================================================================

  getSnapshot(): Record<string, unknown> {
    return {
      id: this.manifest.id,
      name: this.manifest.name,
      version: this.manifest.version,
      apiVersion: PLUGIN_API_VERSION,
      status: this.status,
      error: this.error,
      permissions: this.manifest.permissions,
      hasAppContext: this._app !== null,
      timerCount: this.sandbox.timers.count,
    }
  }
}
