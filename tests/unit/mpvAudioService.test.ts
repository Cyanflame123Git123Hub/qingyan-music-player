/**
 * MpvAudioService 契约测试（E1）
 *
 * 验证新旧引擎契约一致：6 个同步 getter、6 类事件、128/256 频谱复用缓冲、
 * EQ 真旁路、seek/volume 夹紧与事件隔离。
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { MpvAudioService } from '@/services/MpvAudioService'
import type { MpvApi, MpvSpectrumFrame, MpvStatePayload } from '@/types/api'
import type { Song } from '@/types'

function makeSong(id: string): Song {
  return {
    id, path: `/music/${id}.mp3`, title: `Title ${id}`,
    artist: 'A', album: 'B', duration: 100, addedAt: 0, updatedAt: 0,
  }
}

function makeState(patch: Partial<MpvStatePayload> = {}): MpvStatePayload {
  return {
    engine: 'mpv', path: null, isPlaying: false, currentTime: 0, duration: 0,
    volume: 0.8, isMuted: false, buffering: false, connected: true,
    audioOutput: {}, spectrumEnabled: true, ...patch,
  }
}

function makeHarness() {
  const handlers = {
    state: new Set<(s: MpvStatePayload) => void>(),
    ended: new Set<(p: { path: string | null }) => void>(),
    error: new Set<(m: string) => void>(),
    spectrum: new Set<(f: MpvSpectrumFrame) => void>(),
  }
  const api: MpvApi = {
    getState: vi.fn(async () => makeState()),
    load: vi.fn(async () => true),
    play: vi.fn(async () => true),
    pause: vi.fn(async () => {}),
    seek: vi.fn(async (t: number) => t),
    setVolume: vi.fn(async (v: number) => v),
    toggleMute: vi.fn(async () => true),
    setEq: vi.fn(async () => {}),
    getAudioParams: vi.fn(async () => null),
    listAudioDevices: vi.fn(async () => []),
    setSpectrumEnabled: vi.fn(async () => makeState()),
    setAudioOutput: vi.fn(async () => makeState()),
    onState: (cb) => { handlers.state.add(cb); return () => { handlers.state.delete(cb) } },
    onEnded: (cb) => { handlers.ended.add(cb); return () => { handlers.ended.delete(cb) } },
    onError: (cb) => { handlers.error.add(cb); return () => { handlers.error.delete(cb) } },
    onSpectrumFrame: (cb) => { handlers.spectrum.add(cb); return () => { handlers.spectrum.delete(cb) } },
  }
  ;(window as unknown as { electronAPI: { mpv: MpvApi } }).electronAPI = { mpv: api }
  const svc = new MpvAudioService()
  return { svc, api, handlers }
}

describe('MpvAudioService（E1 契约）', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('影子状态由主进程广播驱动，6 类事件正确派发', async () => {
    const { svc, handlers } = makeHarness()
    const onPlay = vi.fn()
    const onPause = vi.fn()
    const onEnded = vi.fn()
    const onTimeUpdate = vi.fn()
    const onError = vi.fn()
    const onBuffering = vi.fn()
    svc.onPlay(onPlay)
    svc.onPause(onPause)
    svc.onEnded(onEnded)
    svc.onTimeUpdate(onTimeUpdate)
    svc.onError(onError)
    svc.onBuffering(onBuffering)

    const song = makeSong('a')
    expect(await svc.load(song)).toBe(true)
    expect(svc.currentSong?.id).toBe('a')
    expect(svc.audioSrcReady()).toBe(true)

    for (const cb of handlers.state) cb(makeState({ isPlaying: true, duration: 120, currentTime: 10, volume: 0.5 }))
    expect(svc.isPlaying).toBe(true)
    expect(svc.duration).toBe(120)
    expect(svc.currentTime).toBe(10)
    expect(svc.volume).toBe(0.5)
    expect(onPlay).toHaveBeenCalledTimes(1)
    expect(onTimeUpdate).toHaveBeenCalled()

    for (const cb of handlers.state) cb(makeState({ isPlaying: true, buffering: true }))
    expect(onBuffering).toHaveBeenCalledWith(true)
    expect(svc.isBuffering).toBe(true)

    for (const cb of handlers.error) cb('解码失败')
    expect(onError).toHaveBeenCalledWith('解码失败')

    for (const cb of handlers.ended) cb({ path: song.path })
    expect(onPause).toHaveBeenCalled()
    expect(onEnded).toHaveBeenCalledWith(song)
    expect(svc.audioSrcReady()).toBe(false)
    svc.destroy()
  })

  it('频谱与波形复用 128/256 缓冲，诊断反映 mpv 信号', () => {
    const { svc, handlers } = makeHarness()
    expect(svc.getAnalyserData().length).toBe(0)
    const frequency = new Uint8Array(128).fill(7)
    const waveform = new Uint8Array(256).fill(128)
    for (const cb of handlers.spectrum) cb({ frequency, waveform, time: 1, active: true })
    const f1 = svc.getAnalyserData()
    expect(f1.length).toBe(128)
    expect(f1[0]).toBe(7)
    expect(svc.getWaveformData().length).toBe(256)
    expect(svc.getAnalyserData()).toBe(f1) // 同帧复用，无逐帧分配
    expect(svc.getVisualizerDiagnostic()).toMatchObject({
      sourceType: 'mpv', analyserReady: true, hasSignal: true,
    })
    svc.destroy()
  })

  it('A2：桌面窗口独立实例同样接收 mpv:spectrum 广播，inactive 帧进入装饰态', () => {
    const { svc, handlers } = makeHarness()
    // 桌面窗口拥有自己的 MpvAudioService 实例，订阅同一主进程广播
    const desktop = new MpvAudioService()
    expect(desktop.getAnalyserData().length).toBe(0)
    expect(desktop.getVisualizerDiagnostic().hasSignal).toBe(false)

    const frequency = new Uint8Array(128).fill(20)
    const waveform = new Uint8Array(256).fill(128)
    for (const cb of handlers.spectrum) cb({ frequency, waveform, time: 2, active: true })
    expect(desktop.getAnalyserData()[0]).toBe(20)
    expect(svc.getAnalyserData()[0]).toBe(20)
    expect(desktop.getVisualizerDiagnostic().hasSignal).toBe(true)

    // 暂停/无真实信号时 active=false → 装饰态，不产生假律动
    for (const cb of handlers.spectrum) cb({
      frequency: new Uint8Array(128), waveform: new Uint8Array(256).fill(128), time: 3, active: false,
    })
    expect(desktop.getVisualizerDiagnostic().hasSignal).toBe(false)
    desktop.destroy()
    svc.destroy()
  })

  it('seek/setVolume 夹紧与非法值忽略，EQ 全 0 时清空 af 真旁路', async () => {
    const { svc, api, handlers } = makeHarness()
    expect(svc.seek(150)).toBeNull() // 未 load
    await svc.load(makeSong('a'))
    for (const cb of handlers.state) cb(makeState({ duration: 100, isPlaying: true }))
    expect(svc.seek(150)).toBe(100)
    expect(svc.seek(Number.NaN)).toBeNull()
    expect(svc.setVolume(2)).toBe(1)
    expect(svc.setVolume(Number.NaN)).toBeNull()
    expect(svc.toggleMute()).toBe(true)

    svc.setPreset('default')
    expect(api.setEq).toHaveBeenLastCalledWith(null)
    svc.setBand(0, 6)
    expect(api.setEq).toHaveBeenLastCalledWith(expect.stringContaining('equalizer=f=32'))
    svc.setBand(0, 0)
    expect(api.setEq).toHaveBeenLastCalledWith(null)
    svc.destroy()
  })

  it('订阅回调异常被隔离，destroy 后清空订阅', () => {
    const { svc, handlers } = makeHarness()
    const good = vi.fn()
    svc.onPlay(() => { throw new Error('plugin boom') })
    svc.onPlay(good)
    for (const cb of handlers.state) cb(makeState({ isPlaying: true }))
    expect(good).toHaveBeenCalledTimes(1)
    svc.destroy()
    for (const cb of handlers.state) cb(makeState({ isPlaying: false }))
    expect(good).toHaveBeenCalledTimes(1)
  })
})
