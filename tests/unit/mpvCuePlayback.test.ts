/**
 * CUE 虚拟曲目播放测试（MpvAudioService）
 *
 * 验证：加载后定位到分轨起点；对外进度/时长为分轨相对值；seek 换算回整轨绝对位置；
 * 到达分轨终点主动暂停并派发 onEnded（只一次，随后 mpv 的真实 end-file 不重复切歌）；
 * 末轨结束未知时按整轨时长推算分轨时长且不提前截断。
 */
import { describe, it, expect, vi } from 'vitest'
import { MpvAudioService } from '@/services/MpvAudioService'
import type { MpvApi, MpvSpectrumFrame, MpvStatePayload } from '@/types/api'
import type { Song } from '@/types'

function cueSong(patch: Partial<Song> = {}): Song {
  return {
    id: 'cue1', path: '/music/album.flac', title: 'Track 2', artist: 'Band', album: 'Album',
    duration: 120, addedAt: 0, updatedAt: 0,
    cuePath: '/music/album.cue', cueStartSec: 60, cueEndSec: 180, cueTrackNo: 2,
    ...patch,
  }
}

function makeState(patch: Partial<MpvStatePayload> = {}): MpvStatePayload {
  return {
    engine: 'mpv', path: '/music/album.flac', isPlaying: true, currentTime: 60, duration: 600,
    volume: 0.8, isMuted: false, buffering: false, connected: true,
    mediaLoaded: true, audioOutput: {}, spectrumEnabled: true, ...patch,
  }
}

function makeHarness() {
  const handlers = {
    state: new Set<(s: MpvStatePayload) => void>(),
    ended: new Set<(p: { path: string | null }) => void>(),
    error: new Set<(m: string) => void>(),
    spectrum: new Set<(f: MpvSpectrumFrame) => void>(),
    loadFailed: new Set<(p: { path: string; reason: string }) => void>(),
  }
  const api: MpvApi = {
    getState: vi.fn(async () => makeState({ isPlaying: false, mediaLoaded: false, currentTime: 0, duration: 0 })),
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
  }
  ;(window as unknown as { electronAPI: { mpv: MpvApi } }).electronAPI = { mpv: api }
  const svc = new MpvAudioService()
  return { svc, api, handlers }
}

describe('CUE 虚拟曲目播放（MpvAudioService）', () => {
  it('load 后定位到分轨起点；状态广播换算为分轨相对进度与时长', async () => {
    const { svc, api, handlers } = makeHarness()
    const song = cueSong()
    expect(await svc.load(song)).toBe(true)
    expect(api.seek).toHaveBeenCalledWith(60)

    for (const cb of handlers.state) cb(makeState({ currentTime: 75, duration: 600 }))
    expect(svc.currentTime).toBe(15)
    expect(svc.duration).toBe(120)
    svc.destroy()
  })

  it('seek 以分轨相对时间传入，实际定位到整轨绝对位置', async () => {
    const { svc, api, handlers } = makeHarness()
    const song = cueSong()
    await svc.load(song)
    for (const cb of handlers.state) cb(makeState({ currentTime: 60 }))
    ;(api.seek as unknown as { mockClear: () => void }).mockClear()
    const applied = svc.seek(30)
    expect(applied).toBe(30)
    expect(svc.currentTime).toBe(30)
    expect(api.seek).toHaveBeenCalledWith(90)
    svc.destroy()
  })

  it('到达分轨终点：主动暂停并派发一次 onEnded，真实 end-file 不重复触发', async () => {
    const { svc, api, handlers } = makeHarness()
    const onEnded = vi.fn()
    svc.onEnded(onEnded)
    const song = cueSong()
    await svc.load(song)
    for (const cb of handlers.state) cb(makeState({ currentTime: 179.9 }))
    expect(onEnded).not.toHaveBeenCalled()
    for (const cb of handlers.state) cb(makeState({ currentTime: 180.02 }))
    expect(api.pause).toHaveBeenCalled()
    expect(onEnded).toHaveBeenCalledTimes(1)
    expect(onEnded).toHaveBeenCalledWith(song)
    expect(svc.currentTime).toBe(120)
    // 后续真实 end-file 事件
    for (const cb of handlers.ended) cb({ path: song.path })
    expect(onEnded).toHaveBeenCalledTimes(1)
    svc.destroy()
  })

  it('暂停态到达边界不切歌（先恢复播放才触发）', async () => {
    const { svc, api, handlers } = makeHarness()
    const onEnded = vi.fn()
    svc.onEnded(onEnded)
    await svc.load(cueSong())
    for (const cb of handlers.state) cb(makeState({ currentTime: 180.2, isPlaying: false }))
    expect(onEnded).not.toHaveBeenCalled()
    expect(api.pause).not.toHaveBeenCalled()
    svc.destroy()
  })

  it('末轨结束未知（cueEndSec=0）：时长按整轨时长减起点推算，播到文件尾由真实 ended 触发', async () => {
    const { svc, handlers } = makeHarness()
    const onEnded = vi.fn()
    svc.onEnded(onEnded)
    const song = cueSong({ id: 'cue-last', cueStartSec: 480, cueEndSec: 0, duration: 120 })
    await svc.load(song)
    for (const cb of handlers.state) cb(makeState({ currentTime: 590, duration: 600 }))
    expect(svc.currentTime).toBe(110)
    expect(svc.duration).toBe(120)
    expect(onEnded).not.toHaveBeenCalled()
    for (const cb of handlers.state) cb(makeState({ currentTime: 600, duration: 600 }))
    // 结束未知不按绝对时间截断
    expect(onEnded).not.toHaveBeenCalled()
    for (const cb of handlers.ended) cb({ path: song.path })
    expect(onEnded).toHaveBeenCalledTimes(1)
    svc.destroy()
  })

  it('普通歌曲行为不变：不 seek、时长与进度原样映射', async () => {
    const { svc, api, handlers } = makeHarness()
    const song: Song = {
      id: 'plain', path: '/music/a.mp3', title: 'A', artist: 'B', album: 'C',
      duration: 200, addedAt: 0, updatedAt: 0,
    }
    await svc.load(song)
    expect(api.seek).not.toHaveBeenCalled()
    for (const cb of handlers.state) cb(makeState({ path: song.path, currentTime: 12, duration: 200 }))
    expect(svc.currentTime).toBe(12)
    expect(svc.duration).toBe(200)
    svc.destroy()
  })
})
