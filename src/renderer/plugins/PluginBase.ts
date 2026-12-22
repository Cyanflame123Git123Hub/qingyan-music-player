/**
 * BasePlugin - 插件基类
 *
 * 所有插件继承此类，实现生命周期钩子。
 */

import { PluginStatus, type PluginManifest, SystemEvent } from './interfaces'
import { createSandbox, type Sandbox } from './sandbox'
import type { AudioBridge } from './AudioBridge'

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
  /** 插件管理器事件总线（由宿主注入） */
  $pluginManager?: PluginEventBus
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

  getConfig<T = unknown>(key: string, defaultValue?: T): T {
    const config = (this.sandbox.storage.get('config') as Record<string, unknown> || {})
    return (config[key] !== undefined ? config[key] : defaultValue) as T
  }

  setConfig(key: string, value: unknown): void {
    const config = this.sandbox.storage.get('config') as Record<string, unknown> || {}
    config[key] = value
    this.sandbox.storage.set('config', config)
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
      status: this.status,
      error: this.error,
      permissions: this.manifest.permissions,
      timerCount: this.sandbox.timers.count,
    }
  }
}
