/**
 * AudioBridge - 插件访问播放核心的只读契约
 *
 * 模块边界隔离 + 故障隔离（与 PluginManager 的插件沙箱协同）：
 * - 版本化契约，插件可据此判断兼容性；
 * - 只读：不暴露任何播放控制方法（load/play/seek/destroy 等），插件无法驱动核心；
 * - 快照是冻结副本，插件无法借返回值篡改播放核心状态；
 * - 订阅回调经 AudioService._safeDispatch 逐监听器 try/catch 隔离，
 *   插件异常不会传导到播放链路。
 */

import type { Song } from '@/types'
import type { IAudioService } from '@/services/IAudioService'

/** 契约版本号：插件据此判断兼容性（破坏性变更时 +1） */
export const AUDIO_BRIDGE_VERSION = 1

/** 冻结歌曲快照：插件改写不回写核心 */
function freezeSong(song: Song | null): Readonly<Song> | null {
  return song ? Object.freeze({ ...song }) : null
}

export interface AudioBridgeSnapshot {
  readonly song: Readonly<Song> | null
  readonly currentTime: number
  readonly duration: number
  readonly isPlaying: boolean
  readonly volume: number
  readonly isMuted: boolean
  readonly buffering: boolean
}

export interface AudioBridge {
  readonly version: number
  getSnapshot(): AudioBridgeSnapshot
  onPlay(callback: () => void): () => void
  onPause(callback: () => void): () => void
  onEnded(callback: (song: Readonly<Song>) => void): () => void
  onTimeUpdate(callback: (currentTime: number, duration: number) => void): () => void
  onBuffering(callback: (buffering: boolean) => void): () => void
  onError(callback: (error: string) => void): () => void
}

export function createAudioBridge(service: IAudioService): AudioBridge {
  const bridge = {
    version: AUDIO_BRIDGE_VERSION,
    getSnapshot: (): AudioBridgeSnapshot => ({
      song: freezeSong(service.currentSong),
      currentTime: service.currentTime,
      duration: service.duration,
      isPlaying: service.isPlaying,
      volume: service.volume,
      isMuted: service.isMuted,
      buffering: service.isBuffering,
    }),
    // 订阅统一透传退订函数；核心派发已逐监听器 try/catch，插件异常不会传导到播放链路
    onPlay: (callback: () => void) => service.onPlay(callback),
    onPause: (callback: () => void) => service.onPause(callback),
    onEnded: (callback: (song: Readonly<Song>) => void) =>
      service.onEnded((song) => callback(freezeSong(song) as Readonly<Song>)),
    onTimeUpdate: (callback: (currentTime: number, duration: number) => void) =>
      service.onTimeUpdate(callback),
    onBuffering: (callback: (buffering: boolean) => void) =>
      service.onBuffering(callback),
    onError: (callback: (error: string) => void) =>
      service.onError(callback),
  }
  return Object.freeze(bridge)
}
