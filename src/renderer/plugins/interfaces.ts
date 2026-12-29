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

/** 系统事件（宿主事件 + 插件间事件统一经 PluginManager 事件总线分发） */
export enum SystemEvent {
  /** 应用基础初始化完成（插件上下文注入、启用状态恢复完成） */
  APP_READY = 'app:ready',
  AUDIO_PLAY = 'audio:play',
  AUDIO_PAUSE = 'audio:pause',
  AUDIO_ENDED = 'audio:ended',
  AUDIO_TIME_UPDATE = 'audio:timeUpdate',
  AUDIO_SONG_CHANGED = 'audio:songChanged',
  QUEUE_CHANGED = 'queue:changed',
  LIBRARY_UPDATED = 'library:updated',
  SETTINGS_CHANGED = 'settings:changed',
  /** 每日听歌记录更新（播放登记 / 收听秒数累加） */
  DIARY_RECORDED = 'diary:recorded',
  /** 手动听歌日记新增 / 编辑 / 删除 */
  DIARY_POST_SAVED = 'diary:postSaved',
  /** 插件配置项更新（宿主经 updatePluginConfig 修改后广播，供 UI / 其他插件实时响应） */
  PLUGIN_CONFIG_CHANGED = 'plugin:configChanged',
}

/**
 * 保留的插件 id：事件总线内部来源标识（宿主 = 'host'，界面订阅 = 'ui'）。
 * 插件 id 不得与这些标识重名：否则可绕过 manifest.emits 校验伪造宿主广播，
 * 或在停用 / 卸载清理订阅时误删宿主与界面监听。
 */
export const RESERVED_PLUGIN_IDS: ReadonlySet<string> = new Set(['host', 'ui'])

/**
 * 插件权限：只列出已在宿主落地执行点的权限。
 * 新增权限前须先在 PluginContext / 宿主 API 实现对应校验与能力，避免声明成为空头承诺。
 */
export const PluginPermission = {
  READ_AUDIO: 'read:audio',
  CONTROL_AUDIO: 'control:audio',
} as const

export type PluginPermission = typeof PluginPermission[keyof typeof PluginPermission]

/** 权限中文说明（设置页展示 / 开发者文档共用） */
export const PLUGIN_PERMISSION_LABELS: Record<PluginPermission, string> = {
  [PluginPermission.READ_AUDIO]: '读取播放状态',
  [PluginPermission.CONTROL_AUDIO]: '控制播放',
}

/** 插件配置项 Schema */
export interface PluginConfigFieldSchema {
  type: string
  default: unknown
  label: string
  /** 数值型配置的合法区间与步进（设置页渲染用） */
  min?: number
  max?: number
  step?: number
}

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
  configSchema?: Record<string, PluginConfigFieldSchema>
  /**
   * 允许该插件经事件总线广播的系统事件白名单。
   * 未声明的插件调用 emit 会被事件总线丢弃并记录警告；宿主广播（sourceId = 'host'）不受限。
   */
  emits?: SystemEvent[]
  /**
   * 核心插件：数据/能力被宿主核心模块依赖，设置页禁止停用（停用会造成功能断链）。
   * 典型：播放统计（艺人中心 / 歌曲详情 / 智能播放列表 / 日记迁移依赖其数据）。
   */
  core?: boolean
}
