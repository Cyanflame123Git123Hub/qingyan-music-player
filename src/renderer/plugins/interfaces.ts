/**
 * Plugin Interfaces - 插件接口契约（v2.0）
 */

/** 插件 API 版本 */
export const PLUGIN_API_VERSION = '2.0.0'

/** 插件状态 */
export enum PluginStatus {
  UNREGISTERED = 'unregistered',
  REGISTERED = 'registered',
  LOADED = 'loaded',
  ENABLED = 'enabled',
  DISABLED = 'disabled',
  ERROR = 'error',
  UNINSTALLED = 'uninstalled',
}

/** 系统事件 */
export enum SystemEvent {
  AUDIO_PLAY = 'audio:play',
  AUDIO_PAUSE = 'audio:pause',
  AUDIO_ENDED = 'audio:ended',
  AUDIO_TIME_UPDATE = 'audio:timeUpdate',
  AUDIO_SONG_CHANGED = 'audio:songChanged',
  QUEUE_CHANGED = 'queue:changed',
  LIBRARY_UPDATED = 'library:updated',
  SETTINGS_CHANGED = 'settings:changed',
}

/** 插件权限 */
export const PluginPermission = {
  READ_AUDIO: 'read:audio',
  CONTROL_AUDIO: 'control:audio',
  READ_LIBRARY: 'read:library',
  WRITE_LIBRARY: 'write:library',
  PERSIST_DATA: 'persist:data',
  NOTIFY: 'notify',
} as const

export type PluginPermission = typeof PluginPermission[keyof typeof PluginPermission]

/** 插件元数据 Schema */
export interface PluginManifest {
  id: string
  name: string
  version: string
  description: string
  author: string
  icon?: string
  permissions?: PluginPermission[]
  dependencies?: Record<string, string>
  capabilities?: string[]
  configSchema?: Record<string, { type: string; default: unknown; label: string }>
}
