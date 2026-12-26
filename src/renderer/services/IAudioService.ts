/**
 * 播放服务统一契约（E1）
 *
 * AudioService（Web Audio 旧引擎，保留回退）与 MpvAudioService（mpv 新引擎）
 * 共同实现本接口，使 audioStore / AudioBridge / 插件与 UI 业务无需感知底层引擎。
 */

import type { EQPreset, Song } from '@/types'

export interface AudioBufferStats {
  throughput: number
  bufferTarget: number
  bufferedAhead: number
  isBuffering: boolean
  stallCount: number
  stallTotalMs: number
}

export interface VisualizerDiagnostic {
  sourceType: 'none' | 'blob' | 'local-media' | 'remote' | 'mpv'
  analyserReady: boolean
  contextRunning: boolean
  hasSignal: boolean
  playing: boolean
}

export interface IAudioService {
  // 事件订阅（均返回取消订阅函数）
  onPlay(callback: () => void): () => void
  onPause(callback: () => void): () => void
  onEnded(callback: (song: Song) => void): () => void
  onTimeUpdate(callback: (currentTime: number, duration: number) => void): () => void
  onError(callback: (error: string) => void): () => void
  onBuffering(callback: (buffering: boolean) => void): () => void
  /** R5：引擎连接态变化（mpv IPC 建立/断开）；旧 Web Audio 引擎可返回 no-op 订阅 */
  onStateChange?: (callback: () => void) => () => void
  /** L8：mpv 解码后真实音频参数（用于惰性回填采样率），legacy 引擎可不实现 */
  onAudioParams?: (callback: (params: Record<string, unknown>, path: string) => void) => () => void

  // 播放控制
  setCrossfadeDuration(duration: number): void
  load(song: Song): Promise<boolean>
  play(song?: Song): Promise<boolean>
  pause(): void
  seek(time: number): number | null
  setVolume(volume: number): number | null
  toggleMute(): boolean
  setPreset(preset: EQPreset): void
  setBand(index: number, gain: number): void

  // 可视化数据（返回内部复用缓冲，即取即用，不可跨帧保存引用）
  getAnalyserData(): Uint8Array
  getWaveformData(): Uint8Array

  // 诊断 / 生命周期
  getBufferStats(): AudioBufferStats
  resetBufferStats(): void
  audioSrcReady(): boolean
  /** R5：引擎是否已连接（mpv 进程已建立 IPC；首启冷启动期为 false，渲染层据此提示「正在初始化音频引擎…」） */
  isEngineConnected(): boolean
  getVisualizerDiagnostic(): VisualizerDiagnostic
  destroy(): void

  // 同步只读状态（影子状态，由底层引擎事件驱动更新）
  readonly isPlaying: boolean
  readonly currentTime: number
  readonly duration: number
  readonly volume: number
  readonly isMuted: boolean
  readonly currentSong: Song | null
  readonly isBuffering: boolean
  readonly bufferedAhead: number
}
