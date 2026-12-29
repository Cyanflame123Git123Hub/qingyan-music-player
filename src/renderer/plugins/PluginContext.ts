/**
 * PluginContext - 按插件权限裁剪的应用上下文工厂
 *
 * 边界与最小权限原则：
 * - 只通过版本化只读契约（AudioBridge）暴露播放核心能力，插件无法直接触达 service / store；
 * - 未声明 `read:audio` 的插件拿到的是"拒绝型"音频桥：快照为空、订阅无可回调，且记录警告；
 * - 未声明 `control:audio` 的插件调用 resumeFromPosition 会返回 false 并记录警告；
 * - 权限声明来自 manifest.permissions，未声明即视为无权限。
 */

import type { IAudioService } from '@/services/IAudioService'
import { Logger } from '@/utils/logger'
import {
  AUDIO_BRIDGE_VERSION,
  createAudioBridge,
  type AudioBridge,
  type AudioBridgeSnapshot,
} from './AudioBridge'
import type { BasePlugin, PluginAppContext, PluginEventBus } from './PluginBase'
import { PluginPermission, type SystemEvent } from './interfaces'

const logger = Logger.get('PluginContext')

/** 未授权时的空快照（冻结，防止插件改写） */
const EMPTY_SNAPSHOT: AudioBridgeSnapshot = Object.freeze({
  song: null,
  currentTime: 0,
  duration: 0,
  isPlaying: false,
  volume: 0,
  isMuted: false,
  buffering: false,
})

/** 构造拒绝型音频桥：任何订阅都不会收到回调，快照恒为空 */
function createDeniedAudioBridge(pluginId: string): AudioBridge {
  const deny = (method: string) => {
    logger.warn(`[${pluginId}] 未声明 read:audio 权限，已拒绝 audio.${method}()`)
  }
  const noopUnsub = () => () => {}
  return Object.freeze({
    version: AUDIO_BRIDGE_VERSION,
    getSnapshot: () => {
      deny('getSnapshot')
      return EMPTY_SNAPSHOT
    },
    onPlay: () => { deny('onPlay'); return noopUnsub() },
    onPause: () => { deny('onPause'); return noopUnsub() },
    onEnded: () => { deny('onEnded'); return noopUnsub() },
    onTimeUpdate: () => { deny('onTimeUpdate'); return noopUnsub() },
    onBuffering: () => { deny('onBuffering'); return noopUnsub() },
    onError: () => { deny('onError'); return noopUnsub() },
  })
}

export interface PluginHostDeps {
  /** 播放核心服务（由宿主入口传入单例） */
  audio: IAudioService
  /** 宿主提供的续播定位实现（权限校验在工厂内完成） */
  seekTo: (songPath: string, position: number) => boolean
  /** 插件管理器事件总线 */
  pluginManager: PluginEventBus
  /** 读取当前频谱可视化模式（宿主注入 uiStore 只读值） */
  getSpectrumMode?: () => string
}

/**
 * 创建上下文工厂：返回 `(plugin) => PluginAppContext`，
 * 交给 PluginManager.setContextFactory 后会在插件注册时自动注入。
 */
export function createPluginContextFactory(
  deps: PluginHostDeps,
): (plugin: BasePlugin) => PluginAppContext {
  const audioBridge = createAudioBridge(deps.audio)

  return (plugin: BasePlugin): PluginAppContext => {
    const permissions = new Set(plugin.manifest.permissions ?? [])
    const canReadAudio = permissions.has(PluginPermission.READ_AUDIO)
    const canControlAudio = permissions.has(PluginPermission.CONTROL_AUDIO)
    const pluginId = plugin.manifest.id

    // 身份绑定的最小事件总线：忽略调用方传入的 sourceId / pluginId，
    // 固定以本插件身份广播与订阅，杜绝经上下文伪造宿主或其他插件的来源。
    const scopedEventBus: PluginEventBus = Object.freeze({
      broadcast: (_sourceId: string, event: SystemEvent, data: unknown) => {
        deps.pluginManager.broadcast(pluginId, event, data)
      },
      subscribe: (_pluginId: string, event: SystemEvent, handler: (data: unknown) => void) => {
        deps.pluginManager.subscribe(pluginId, event, handler)
      },
      unsubscribe: (_pluginId: string, event: SystemEvent, handler: (data: unknown) => void) => {
        deps.pluginManager.unsubscribe(pluginId, event, handler)
      },
    })

    // 按插件追踪音频桥订阅：插件 onDisable 漏退订时，宿主在停用 / 卸载 / 销毁时统一回收，
    // 避免已停用插件继续收到音频事件或重复启用后监听器叠加
    const audioUnsubs = new Set<() => void>()
    const trackAudioUnsub = (unsub: () => void): () => void => {
      let active = true
      const wrapped = () => {
        if (!active) return
        active = false
        audioUnsubs.delete(wrapped)
        unsub()
      }
      audioUnsubs.add(wrapped)
      return wrapped
    }
    const trackedAudioBridge: AudioBridge = canReadAudio
      ? Object.freeze({
          ...audioBridge,
          onPlay: (callback: () => void) => trackAudioUnsub(audioBridge.onPlay(callback)),
          onPause: (callback: () => void) => trackAudioUnsub(audioBridge.onPause(callback)),
          onEnded: (callback: Parameters<AudioBridge['onEnded']>[0]) =>
            trackAudioUnsub(audioBridge.onEnded(callback)),
          onTimeUpdate: (callback: (currentTime: number, duration: number) => void) =>
            trackAudioUnsub(audioBridge.onTimeUpdate(callback)),
          onBuffering: (callback: (buffering: boolean) => void) =>
            trackAudioUnsub(audioBridge.onBuffering(callback)),
          onError: (callback: (error: string) => void) =>
            trackAudioUnsub(audioBridge.onError(callback)),
        })
      : createDeniedAudioBridge(pluginId)
    const disposeSubscriptions = () => {
      for (const unsub of [...audioUnsubs]) unsub()
      audioUnsubs.clear()
    }

    return {
      audio: trackedAudioBridge,
      resumeFromPosition: (songPath: string, position: number) => {
        if (!canControlAudio) {
          logger.warn(`[${pluginId}] 未声明 control:audio 权限，已拒绝 resumeFromPosition()`)
          return false
        }
        return deps.seekTo(songPath, position)
      },
      getSpectrumMode: deps.getSpectrumMode,
      $pluginManager: scopedEventBus,
      $dispose: disposeSubscriptions,
    }
  }
}
