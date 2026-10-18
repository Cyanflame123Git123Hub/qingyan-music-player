/**
 * audioStore 暂停后播放回归测试
 *
 * 回归点：同一首歌暂停后再次播放时，svc.currentSong 可能为 null
 *（应用重启后 AudioService 单例重建），导致 alreadyLoaded 判定失败，
 * 退化成 load() 重设 src，进度归零。
 * 修复：play() 成功返回前把 svc._currentSong 对齐到调用方传入的 song。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { useAudioStore, getAudioService, setSongLoadedHook } from '@/stores/audioStore'
import { useQueueStore } from '@/stores/queueStore'
import type { Song } from '@/types'

function makeSong(id: string): Song {
  return {
    id,
    path: `/music/${id}.mp3`,
    title: `Title ${id}`,
    artist: `Artist ${id}`,
    album: `Album ${id}`,
    duration: 100,
    addedAt: 0,
    updatedAt: 0,
  }
}

/** 通过反射访问 AudioService 私有字段（测试专用） */
function privateField<T>(obj: unknown, key: string): T {
  return (obj as unknown as Record<string, T>)[key]
}

/** 通过反射设置 AudioService 私有字段（测试专用） */
function setPrivateField(obj: unknown, key: string, value: unknown): void {
  ;(obj as unknown as Record<string, unknown>)[key] = value
}

describe('audioStore 暂停后播放', () => {
  let svc: ReturnType<typeof getAudioService>

  beforeEach(() => {
    useAudioStore.setState({ currentSong: null, isPlaying: false, currentTime: 0, duration: 0 })
    useQueueStore.setState({ items: [], currentIndex: 0, history: [] })
    svc = getAudioService()
    // mock 底层 HTMLAudioElement.play()，绕过 AudioContext 初始化
    const audioEl = privateField<HTMLAudioElement>(svc, 'audio')
    audioEl.play = vi.fn(() => Promise.resolve())
  })

  afterEach(() => {
    useAudioStore.getState().destroy()
    setSongLoadedHook(null)
  })

  it('play(song) 成功后 svc.currentSong 对齐到 song', async () => {
    const song = makeSong('a')
    useAudioStore.setState({ currentSong: song })
    // 模拟已加载 src
    setPrivateField(svc, '_audioSrc', 'blob:test')
    // 模拟重启：svc._currentSong 为 null
    setPrivateField(svc, '_currentSong', null)

    // mock load 避免真实 load() 在 happy-dom 下等待 oncanplaythrough 挂起
    const loadSpy = vi.spyOn(svc, 'load').mockImplementation(async () => true)

    await useAudioStore.getState().play()

    // play(song) 成功后，svc.currentSong 应被对齐到 song
    expect(privateField<Song | null>(svc, '_currentSong')?.id).toBe('a')

    loadSpy.mockRestore()
  })

  it('svc.currentSong 已对齐时第二次 play 走快速路径（不 load）', async () => {
    const song = makeSong('b')
    useAudioStore.setState({ currentSong: song })

    // 模拟已加载 src，svc.currentSong 为 null（重启场景）
    setPrivateField(svc, '_audioSrc', 'blob:test')
    setPrivateField(svc, '_currentSong', null)

    // 第一次 play：alreadyLoaded 判定 false（svc.currentSong 为 null），走 load 路径
    const loadSpy = vi.spyOn(svc, 'load').mockImplementation(async () => true)
    await useAudioStore.getState().play()
    expect(loadSpy).toHaveBeenCalledTimes(1)

    // 第一次 play 后 svc.currentSong 已对齐
    expect(privateField<Song | null>(svc, '_currentSong')?.id).toBe('b')

    // 第二次 play：svc.currentSong.id === currentSong.id，走快速路径（不 load）
    loadSpy.mockClear()
    await useAudioStore.getState().play()
    expect(loadSpy).not.toHaveBeenCalled()

    loadSpy.mockRestore()
  })
})
