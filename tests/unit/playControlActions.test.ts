/**
 * 播放模式 P1 修复回归测试：托盘/迷你/快捷键的 prev/next 边界反馈
 *
 * 场景：sequential 模式队尾 next / 首曲 prev 经 handleTrayOrShortcut 触发时，
 * 此前静默返回（与主窗口按钮 Toast 不一致）。修复后经 pushAudioError 提示，
 * 且不推进队列；loop/shuffle 等循环模式不受影响照常执行。
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { useAudioStore } from '@/stores/audioStore'
import { useQueueStore } from '@/stores/queueStore'
import { useUIStore } from '@/stores/uiStore'
import { handleTrayOrShortcut } from '@renderer/hooks/useAppEventListeners'
import type { Song } from '@/types'

function makeSong(id: string): Song {
  return {
    id,
    path: `/music/${id}.mp3`,
    title: `Title ${id}`,
    artist: 'Artist',
    album: 'Album',
    duration: 100,
    addedAt: 0,
    updatedAt: 0,
  }
}

describe('handleTrayOrShortcut 边界反馈（P1）', () => {
  let audioErrorSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    const songs = [makeSong('a'), makeSong('b'), makeSong('c')]
    useQueueStore.setState({ items: songs.map((s) => ({ song: s })), currentIndex: 0, history: [], mode: 'sequential' })
    useAudioStore.setState({ currentSong: null, isPlaying: false, queueExhausted: false })
    audioErrorSpy = vi.spyOn(useUIStore.getState(), 'pushAudioError').mockImplementation(() => {})
    audioErrorSpy.mockClear()
  })

  it('sequential 队尾 next：提示「播放列表已结束」且不推进队列', () => {
    useQueueStore.setState({ currentIndex: 2 })
    const playNextSpy = vi.spyOn(useAudioStore.getState(), 'playNext').mockImplementation(() => {})
    playNextSpy.mockClear()

    handleTrayOrShortcut('next')

    expect(audioErrorSpy).toHaveBeenCalledWith('播放列表已结束')
    expect(playNextSpy).not.toHaveBeenCalled()
    expect(useQueueStore.getState().currentIndex).toBe(2)
  })

  it('sequential 首曲 prev：提示「已播放到第一首」且不回退', () => {
    useQueueStore.setState({ currentIndex: 0 })
    const playPrevSpy = vi.spyOn(useAudioStore.getState(), 'playPrev').mockImplementation(() => {})
    playPrevSpy.mockClear()

    handleTrayOrShortcut('prev')

    expect(audioErrorSpy).toHaveBeenCalledWith('已播放到第一首')
    expect(playPrevSpy).not.toHaveBeenCalled()
    expect(useQueueStore.getState().currentIndex).toBe(0)
  })

  it('sequential 队中 next：正常执行不提示', () => {
    useQueueStore.setState({ currentIndex: 1 })
    const playNextSpy = vi.spyOn(useAudioStore.getState(), 'playNext').mockImplementation(() => {})
    playNextSpy.mockClear()

    handleTrayOrShortcut('next')

    expect(audioErrorSpy).not.toHaveBeenCalled()
    expect(playNextSpy).toHaveBeenCalledTimes(1)
  })

  it('loop 模式队尾 next：循环模式不受边界提示影响，照常执行', () => {
    useQueueStore.setState({ currentIndex: 2, mode: 'loop' })
    const playNextSpy = vi.spyOn(useAudioStore.getState(), 'playNext').mockImplementation(() => {})
    playNextSpy.mockClear()

    handleTrayOrShortcut('next')

    expect(audioErrorSpy).not.toHaveBeenCalled()
    expect(playNextSpy).toHaveBeenCalledTimes(1)
  })

  it('P2：循环模式 + 空队列 next：提示「无播放队列」而非静默 no-op', () => {
    // 回归：旧代码只在 sequential 下拦截，循环/随机/单曲模式下队列为空时
    // （重启后队列校验被丢弃而 currentSong 仍在）按下一首毫无反应。
    useQueueStore.setState({ items: [], currentIndex: 0, mode: 'loop' })
    const playNextSpy = vi.spyOn(useAudioStore.getState(), 'playNext').mockImplementation(() => {})
    playNextSpy.mockClear()

    handleTrayOrShortcut('next')

    expect(audioErrorSpy).toHaveBeenCalledWith('无播放队列')
    expect(playNextSpy).not.toHaveBeenCalled()
  })

  it('P2：循环模式 + 空队列 prev：提示「无播放队列」而非静默 no-op', () => {
    useQueueStore.setState({ items: [], currentIndex: 0, mode: 'loop' })
    const playPrevSpy = vi.spyOn(useAudioStore.getState(), 'playPrev').mockImplementation(() => {})
    playPrevSpy.mockClear()

    handleTrayOrShortcut('prev')

    expect(audioErrorSpy).toHaveBeenCalledWith('无播放队列')
    expect(playPrevSpy).not.toHaveBeenCalled()
  })

  it('P2：循环模式 + 非空队列 next：照常执行（循环可回绕，不误报边界）', () => {
    useQueueStore.setState({ currentIndex: 2, mode: 'loop' })
    const playNextSpy = vi.spyOn(useAudioStore.getState(), 'playNext').mockImplementation(() => {})
    playNextSpy.mockClear()

    handleTrayOrShortcut('next')

    expect(audioErrorSpy).not.toHaveBeenCalled()
    expect(playNextSpy).toHaveBeenCalledTimes(1)
  })

  // ── P3：queueExhausted 在用户主动点歌（setSong）时复位 ──

  // ── P4/P7：单曲循环下手动切歌（托盘/迷你/快捷键）按手动语义调用 ──

  it('P4：单曲循环 next 经托盘/快捷键触发时以 manual:true 调用 playNext', () => {
    useQueueStore.setState({ currentIndex: 0, mode: 'single' })
    const playNextSpy = vi.spyOn(useAudioStore.getState(), 'playNext').mockImplementation(() => {})
    playNextSpy.mockClear()

    handleTrayOrShortcut('next')

    expect(audioErrorSpy).not.toHaveBeenCalled()
    expect(playNextSpy).toHaveBeenCalledWith({ manual: true })
  })

  it('P7：单曲循环 prev 经托盘/快捷键触发时以 manual:true 调用 playPrev', () => {
    useQueueStore.setState({ currentIndex: 0, mode: 'single' })
    const playPrevSpy = vi.spyOn(useAudioStore.getState(), 'playPrev').mockImplementation(() => {})
    playPrevSpy.mockClear()

    handleTrayOrShortcut('prev')

    expect(audioErrorSpy).not.toHaveBeenCalled()
    expect(playPrevSpy).toHaveBeenCalledWith({ manual: true })
  })

  it('setSong 复位 queueExhausted：残留 true 不会抑制下一次队尾 Toast', () => {
    useQueueStore.setState({ currentIndex: 2, mode: 'sequential' })
    // 模拟自然播完到队尾：queueExhausted 落 true
    useAudioStore.setState({ queueExhausted: true })
    expect(useAudioStore.getState().queueExhausted).toBe(true)

    // 用户点选新歌（playFromLibrary/setSong 同一入口）→ 标志复位
    useAudioStore.getState().setSong(makeSong('a'))
    expect(useAudioStore.getState().queueExhausted).toBe(false)
  })
})
