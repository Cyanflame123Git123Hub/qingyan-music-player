import { describe, expect, it } from 'vitest'
import { createDiaryAutoLog } from '@/hooks/useDiaryAutoLog'
import type { DiarySongRef, Song } from '@/types'

function makeSong(id: string): Song {
  return {
    id,
    path: `/music/${id}.mp3`,
    title: id,
    artist: 'A',
    album: 'AL',
    duration: 200,
    addedAt: 0,
    updatedAt: 0,
  }
}

function setup() {
  let now = 0
  const seconds: number[] = []
  const played: DiarySongRef[] = []
  const segments: Array<{ path: string; seconds: number }> = []
  let timers = 0
  let stops = 0
  const ctrl = createDiaryAutoLog({
    now: () => now,
    recordPlay: (s) => played.push(s),
    addListenSeconds: (n) => seconds.push(n),
    onSegmentEnd: (song, n) => segments.push({ path: song.path, seconds: n }),
    startTimer: () => { timers += 1 },
    stopTimer: () => { stops += 1 },
  })
  const total = () => seconds.reduce((a, b) => a + b, 0)
  return { ctrl, setNow: (v: number) => { now = v }, total, played, segments, timers: () => timers, stops: () => stops }
}

describe('createDiaryAutoLog', () => {
  it('播放 3 秒整：tick 累计 3 秒，暂停不重复计数', () => {
    const h = setup()
    h.ctrl.onAudioState({ isPlaying: true, currentSong: makeSong('a') })
    h.setNow(600); h.ctrl.tick()
    expect(h.total()).toBe(0)
    h.setNow(1600); h.ctrl.tick()
    expect(h.total()).toBe(1)
    h.setNow(2600); h.ctrl.tick()
    expect(h.total()).toBe(2)
    h.setNow(3100); h.ctrl.onAudioState({ isPlaying: false, currentSong: makeSong('a') })
    expect(h.total()).toBe(3)
    expect(h.played).toHaveLength(1)
    expect(h.stops()).toBe(1)
  })

  it('播放中高频状态更新（进度变化）不重复结算', () => {
    const h = setup()
    const s = makeSong('a')
    h.ctrl.onAudioState({ isPlaying: true, currentSong: s })
    h.setNow(400); h.ctrl.onAudioState({ isPlaying: true, currentSong: s })
    h.setNow(900); h.ctrl.onAudioState({ isPlaying: true, currentSong: s })
    h.setNow(1400); h.ctrl.tick()
    expect(h.total()).toBe(1)
    expect(h.timers()).toBe(1)
  })

  it('暂停后残余毫秒不计入，恢复播放重新累计', () => {
    const h = setup()
    h.ctrl.onAudioState({ isPlaying: true, currentSong: makeSong('a') })
    h.setNow(2500); h.ctrl.onAudioState({ isPlaying: false, currentSong: makeSong('a') })
    expect(h.total()).toBe(2)
    h.setNow(5000); h.ctrl.onAudioState({ isPlaying: true, currentSong: makeSong('a') })
    h.setNow(6500); h.ctrl.onAudioState({ isPlaying: false, currentSong: makeSong('a') })
    expect(h.total()).toBe(3)
  })

  it('切歌只登记新曲一次 playCount，不额外加秒', () => {
    const h = setup()
    h.ctrl.onAudioState({ isPlaying: true, currentSong: makeSong('a') })
    h.setNow(1000); h.ctrl.onAudioState({ isPlaying: true, currentSong: makeSong('b') })
    h.setNow(2000); h.ctrl.tick()
    expect(h.played.map((s) => s.path)).toEqual(['/music/a.mp3', '/music/b.mp3'])
    expect(h.total()).toBe(2)
  })

  it('dispose 结算残余整秒并停止计时', () => {
    const h = setup()
    h.ctrl.onAudioState({ isPlaying: true, currentSong: makeSong('a') })
    h.setNow(2200); h.ctrl.dispose()
    expect(h.total()).toBe(2)
    expect(h.stops()).toBe(1)
    h.setNow(5000); h.ctrl.tick()
    expect(h.total()).toBe(2)
  })

  it('切歌与暂停按播放段归还所属歌曲秒数，不重复回调', () => {
    const h = setup()
    h.ctrl.onAudioState({ isPlaying: true, currentSong: makeSong('a') })
    h.setNow(1000); h.ctrl.onAudioState({ isPlaying: true, currentSong: makeSong('b') })
    h.setNow(2500); h.ctrl.onAudioState({ isPlaying: false, currentSong: makeSong('b') })
    h.ctrl.onAudioState({ isPlaying: false, currentSong: makeSong('b') })
    expect(h.segments).toEqual([
      { path: '/music/a.mp3', seconds: 1 },
      { path: '/music/b.mp3', seconds: 1 },
    ])
    expect(h.total()).toBe(2)
  })
})
