/**
 * MpvManager 主进程编排测试（E1）
 *
 * 验证 mpv 状态/结束/错误/频谱帧广播、频谱按需启停与结束收口。
 */

import { describe, it, expect, vi } from 'vitest'
import { MpvManager } from '@main/mpv/MpvManager'
import type { MpvController, MpvStateSnapshot } from '@main/mpv/MpvController'
import type { SpectrumBridge, SpectrumFrame } from '@main/mpv/SpectrumBridge'

function makeHarness() {
  const state: MpvStateSnapshot = {
    path: null, isPlaying: false, currentTime: 0, duration: 0,
    volume: 0.8, isMuted: false, buffering: false, connected: false, mediaLoaded: false,
  }
  const stateListeners = new Set<(s: MpvStateSnapshot) => void>()
  const endedListeners = new Set<(p: string | null) => void>()
  const errorListeners = new Set<(m: string) => void>()
  const loadFailedListeners = new Set<(p: string, r: string) => void>()
  const frameListeners = new Set<(f: SpectrumFrame) => void>()
  const broadcast = vi.fn()

  const controller = {
    getState: () => state,
    onStateChange: (cb: (s: MpvStateSnapshot) => void) => { stateListeners.add(cb); return () => stateListeners.delete(cb) },
    onEnded: (cb: (p: string | null) => void) => { endedListeners.add(cb); return () => endedListeners.delete(cb) },
    onError: (cb: (m: string) => void) => { errorListeners.add(cb); return () => errorListeners.delete(cb) },
    onLoadFailed: (cb: (p: string, r: string) => void) => { loadFailedListeners.add(cb); return () => loadFailedListeners.delete(cb) },
    load: vi.fn(async () => true),
    play: vi.fn(async () => {}),
    pause: vi.fn(async () => {}),
    seek: vi.fn(async () => 0),
    setVolume: vi.fn(async () => 0.8),
    toggleMute: vi.fn(async () => false),
    setAudioFilter: vi.fn(async () => {}),
    getAudioParams: vi.fn(async () => null),
    stop: vi.fn(async () => {}),
  }
  const bridge = {
    onFrame: (cb: (f: SpectrumFrame) => void) => { frameListeners.add(cb); return () => frameListeners.delete(cb) },
    start: vi.fn(),
    stop: vi.fn(),
  }
  const manager = new MpvManager({
    controller: controller as unknown as MpvController,
    bridge: bridge as unknown as SpectrumBridge,
    broadcast,
  })
  return { manager, controller, bridge, broadcast, stateListeners, endedListeners, errorListeners, frameListeners, loadFailedListeners }
}

describe('MpvManager（E1 主进程编排）', () => {
  it('load 后启动频谱支路并广播状态与频谱帧', async () => {
    const h = makeHarness()
    expect(await h.manager.load('/allowed/a.mp3')).toBe(true)
    expect(h.controller.load).toHaveBeenCalledWith('/allowed/a.mp3')
    expect(h.bridge.start).toHaveBeenCalledWith('/allowed/a.mp3', expect.any(Function))
    expect(h.broadcast).toHaveBeenCalledWith('mpv:state', expect.objectContaining({ engine: 'mpv', spectrumEnabled: true }))

    const frame: SpectrumFrame = { frequency: new Uint8Array(128), waveform: new Uint8Array(256), time: 1, active: true }
    for (const cb of h.frameListeners) cb(frame)
    expect(h.broadcast).toHaveBeenCalledWith('mpv:spectrum', frame)
    await h.manager.stop()
  })

  it('关闭频谱立即停支路且不再广播帧；结束事件停支路并广播', async () => {
    const h = makeHarness()
    await h.manager.load('/allowed/a.mp3')
    h.manager.setSpectrumEnabled(false)
    expect(h.bridge.stop).toHaveBeenCalled()
    expect(h.manager.getState().spectrumEnabled).toBe(false)

    const frame: SpectrumFrame = { frequency: new Uint8Array(128), waveform: new Uint8Array(256), time: 1, active: true }
    for (const cb of h.frameListeners) cb(frame)
    expect(h.broadcast).not.toHaveBeenCalledWith('mpv:spectrum', frame)

    for (const cb of h.endedListeners) cb('/allowed/a.mp3')
    expect(h.broadcast).toHaveBeenCalledWith('mpv:ended', { path: '/allowed/a.mp3' })
    for (const cb of h.errorListeners) cb('mpv 崩溃')
    expect(h.broadcast).toHaveBeenCalledWith('mpv:error', 'mpv 崩溃')
    await h.manager.stop()
  })
})
