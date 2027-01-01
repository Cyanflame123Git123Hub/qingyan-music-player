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
    mediaLoaded: false, audioOutput: {}, spectrumEnabled: true, ...patch,
  }
}

function makeHarness(overrides: Partial<MpvApi> = {}) {
  const handlers = {
    state: new Set<(s: MpvStatePayload) => void>(),
    ended: new Set<(p: { path: string | null }) => void>(),
    error: new Set<(m: string) => void>(),
    spectrum: new Set<(f: MpvSpectrumFrame) => void>(),
    loadFailed: new Set<(p: { path: string; reason: string }) => void>(),
  }
  const api: MpvApi = {
    getState: vi.fn(async () => makeState()),
    load: vi.fn(async () => true),
    play: vi.fn(async () => true),
    pause: vi.fn(async () => {}),
    seek: vi.fn(async (t: number) => t),
    setVolume: vi.fn(async (v: number) => v),
    toggleMute: vi.fn(async () => true),
    setFadeVolume: vi.fn(async () => {}),
    setEq: vi.fn(async () => {}),
    getAudioParams: vi.fn(async () => null),
    listAudioDevices: vi.fn(async () => []),
    setSpectrumEnabled: vi.fn(async () => makeState()),
    setAudioOutput: vi.fn(async () => makeState()),
    onState: (cb) => { handlers.state.add(cb); return () => { handlers.state.delete(cb) } },
    onEnded: (cb) => { handlers.ended.add(cb); return () => { handlers.ended.delete(cb) } },
    onError: (cb) => { handlers.error.add(cb); return () => { handlers.error.delete(cb) } },
    onSpectrumFrame: (cb) => { handlers.spectrum.add(cb); return () => { handlers.spectrum.delete(cb) } },
    onLoadFailed: (cb) => { handlers.loadFailed.add(cb); return () => { handlers.loadFailed.delete(cb) } },
    ...overrides,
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

    for (const cb of handlers.state) cb(makeState({ isPlaying: true, mediaLoaded: true, duration: 120, currentTime: 10, volume: 0.5 }))
    expect(svc.isPlaying).toBe(true)
    expect(svc.duration).toBe(120)
    expect(svc.currentTime).toBe(10)
    expect(svc.volume).toBe(0.5)
    expect(onPlay).toHaveBeenCalledTimes(1)
    expect(onTimeUpdate).toHaveBeenCalled()

    for (const cb of handlers.state) cb(makeState({ isPlaying: true, buffering: true, mediaLoaded: true }))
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
    for (const cb of handlers.state) cb(makeState({ duration: 100, isPlaying: true, mediaLoaded: true }))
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

  it('主进程停止/崩溃后（connected=false / mediaLoaded=false）就绪态失效，play 重载而非向空闲 mpv 发播放', async () => {
    const { svc, api, handlers } = makeHarness()
    await svc.load(makeSong('a'))
    expect(svc.audioSrcReady()).toBe(true)

    // 模拟更改输出配置 / 崩溃：主进程广播 connected=false、mediaLoaded=false、path=null
    for (const cb of handlers.state) cb(makeState({ connected: false, mediaLoaded: false, path: null }))
    expect(svc.audioSrcReady()).toBe(false)
    vi.mocked(api.play).mockClear()
    vi.mocked(api.load).mockClear()

    expect(await svc.play()).toBe(false)
    expect(api.play).not.toHaveBeenCalled()

    // 带曲目再次播放会重新 load 后再 play，声音可恢复
    expect(await svc.play(makeSong('a'))).toBe(true)
    expect(api.load).toHaveBeenCalledTimes(1)
    expect(api.play).toHaveBeenCalledTimes(1)
    svc.destroy()
  })

  it('快速切歌时过期 load 的结果不覆盖新请求就绪态，也不误报错误', async () => {
    const { svc, api } = makeHarness()
    let resolveFirst: (ok: boolean) => void = () => {}
    let resolveSecond: (ok: boolean) => void = () => {}
    api.load = vi.fn()
      .mockImplementationOnce(() => new Promise<boolean>((r) => { resolveFirst = r }))
      .mockImplementationOnce(() => new Promise<boolean>((r) => { resolveSecond = r }))
    const onError = vi.fn()
    svc.onError(onError)

    const first = svc.load(makeSong('a'))
    const second = svc.load(makeSong('b'))
    resolveSecond(true)
    expect(await second).toBe(true)
    expect(svc.audioSrcReady()).toBe(true)

    // 旧请求此刻才失败返回：不得把新请求的就绪态打回 false，也不得把 currentSong 改回 a
    resolveFirst(false)
    expect(await first).toBe(false)
    expect(svc.audioSrcReady()).toBe(true)
    expect(svc.currentSong?.id).toBe('b')
    expect(onError).not.toHaveBeenCalled()
    svc.destroy()
  })

  it('初始 getState 快照晚于本地动作返回时不回写（防旧音量/就绪态覆盖新状态）', async () => {
    let resolveInitial: (s: MpvStatePayload) => void = () => {}
    const getState = vi.fn(() => new Promise<MpvStatePayload | null>((r) => { resolveInitial = r }))
    const { svc } = makeHarness({ getState })
    expect(svc.setVolume(0.25)).toBe(0.25)
    await svc.load(makeSong('a'))
    expect(svc.audioSrcReady()).toBe(true)

    resolveInitial(makeState({ mediaLoaded: false, connected: false, volume: 0.1, isPlaying: false }))
    await Promise.resolve()
    await Promise.resolve()
    expect(svc.volume).toBe(0.25)
    expect(svc.audioSrcReady()).toBe(true)
    expect(svc.isPlaying).toBe(false)
    svc.destroy()
  })
})

describe('MpvAudioService 跨淡出音量包络', () => {
  /** 广播一条播放中状态 */
  function emitPlaying(
    handlers: { state: Set<(s: MpvStatePayload) => void> },
    patch: Partial<MpvStatePayload> & { path: string },
  ): void {
    for (const cb of handlers.state) cb(makeState({ isPlaying: true, mediaLoaded: true, connected: true, ...patch }))
  }

  function fadeCalls(api: MpvApi): number[] {
    return vi.mocked(api.setFadeVolume).mock.calls.map((c) => c[0])
  }

  it('曲尾淡出：剩余时长进入包络区后系数递减到 0', async () => {
    const { svc, api, handlers } = makeHarness()
    svc.setCrossfadeDuration(10)
    const song = makeSong('a')
    await svc.load(song)

    emitPlaying(handlers, { path: song.path, duration: 200, currentTime: 100 })
    expect(fadeCalls(api)).toEqual([1]) // 中段稳态只恢复一次

    emitPlaying(handlers, { path: song.path, duration: 200, currentTime: 191 })
    expect(fadeCalls(api)).toEqual([1, 0.9])
    emitPlaying(handlers, { path: song.path, duration: 200, currentTime: 191.3 })
    expect(fadeCalls(api)).toEqual([1, 0.9]) // 步进 < 0.05 节流
    emitPlaying(handlers, { path: song.path, duration: 200, currentTime: 197 })
    expect(fadeCalls(api)).toEqual([1, 0.9, 0.3])
    emitPlaying(handlers, { path: song.path, duration: 200, currentTime: 199.5 })
    expect(fadeCalls(api)).toEqual([1, 0.9, 0.3, 0.05])
    emitPlaying(handlers, { path: song.path, duration: 200, currentTime: 200 })
    expect(fadeCalls(api)).toEqual([1, 0.9, 0.3, 0.05, 0])
    svc.destroy()
  })

  it('曲头淡入：新曲目从 0 爬升到满音量', async () => {
    const { svc, api, handlers } = makeHarness()
    svc.setCrossfadeDuration(10)
    const song = makeSong('a')
    await svc.load(song)
    expect(fadeCalls(api)).toEqual([]) // 跨淡出开启时 load 不下发恢复

    emitPlaying(handlers, { path: song.path, duration: 200, currentTime: 0 })
    expect(fadeCalls(api)).toEqual([0])
    emitPlaying(handlers, { path: song.path, duration: 200, currentTime: 4 })
    expect(fadeCalls(api)).toEqual([0, 0.4])
    emitPlaying(handlers, { path: song.path, duration: 200, currentTime: 12 })
    expect(fadeCalls(api)).toEqual([0, 0.4, 1])
    svc.destroy()
  })

  it('跨淡出关闭时 load 立即恢复满音量，清掉上一曲淡出尾部', async () => {
    const { svc, api, handlers } = makeHarness()
    svc.setCrossfadeDuration(10)
    const song = makeSong('a')
    await svc.load(song)
    emitPlaying(handlers, { path: song.path, duration: 200, currentTime: 100 })
    expect(fadeCalls(api)).toEqual([1]) // 中段稳态恢复一次
    emitPlaying(handlers, { path: song.path, duration: 200, currentTime: 195 })
    expect(fadeCalls(api)).toEqual([1, 0.5])

    // 用户关闭跨淡出后切歌：load 恢复满音量
    svc.setCrossfadeDuration(0)
    await svc.load(makeSong('b'))
    expect(fadeCalls(api)).toEqual([1, 0.5, 1])
    emitPlaying(handlers, { path: '/music/b.mp3', duration: 200, currentTime: 100 })
    expect(fadeCalls(api)).toEqual([1, 0.5, 1]) // 包络关闭后不再下发
    svc.destroy()
  })

  it('过短曲目（时长 ≤ 2×淡出时长）不应用包络', async () => {
    const { svc, api, handlers } = makeHarness()
    svc.setCrossfadeDuration(10)
    const song = makeSong('a')
    await svc.load(song)
    emitPlaying(handlers, { path: song.path, duration: 8, currentTime: 4 })
    expect(fadeCalls(api)).toEqual([1]) // 仅恢复一次，无淡变
    emitPlaying(handlers, { path: song.path, duration: 8, currentTime: 6 })
    expect(fadeCalls(api)).toEqual([1])
    svc.destroy()
  })

  it('静音期间不下发包络，解除静音后按当前位置继续', async () => {
    const { svc, api, handlers } = makeHarness()
    svc.setCrossfadeDuration(10)
    const song = makeSong('a')
    await svc.load(song)
    emitPlaying(handlers, { path: song.path, duration: 200, currentTime: 191, isMuted: true })
    expect(fadeCalls(api)).toEqual([])
    emitPlaying(handlers, { path: song.path, duration: 200, currentTime: 191, isMuted: false })
    expect(fadeCalls(api)).toEqual([0.9])
    svc.destroy()
  })

  it('只有实际加载曲目的实例驱动包络：只读广播端（迷你窗）不下发', async () => {
    // 模拟迷你窗：自己的 MpvAudioService 未执行过 load，只接收广播
    const { svc, api, handlers } = makeHarness()
    svc.setCrossfadeDuration(10)
    emitPlaying(handlers, { path: '/music/other.mp3', duration: 200, currentTime: 195 })
    expect(fadeCalls(api)).toEqual([])
    svc.destroy()
  })
})
