/**
 * 音乐库播放：队列与当前歌曲必须同时设置
 *
 * 回归点：原实现只调 setQueue 就 play()，而 play() 读取的是 audioStore.currentSong。
 * 于是冷启动后点「全部播放」毫无反应，行内播放按钮则会播成上一首。
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { playFromLibrary } from '@/components/views/LibraryView'
import { useQueueStore } from '@/stores/queueStore'
import { useAudioStore } from '@/stores/audioStore'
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

const songs = [makeSong('a'), makeSong('b'), makeSong('c')]

describe('playFromLibrary', () => {
  beforeEach(() => {
    useAudioStore.setState({ currentSong: null, isPlaying: false })
    useQueueStore.setState({ items: [], currentIndex: 0 })
  })

  it('播放指定行时，队列与当前歌曲都指向该首', () => {
    playFromLibrary(songs, 1)
    expect(useQueueStore.getState().currentIndex).toBe(1)
    expect(useQueueStore.getState().items).toHaveLength(3)
    expect(useAudioStore.getState().currentSong?.id).toBe('b')
  })

  it('此前没有当前歌曲时，「全部播放」也会选中第一首（而非点后无声）', () => {
    expect(useAudioStore.getState().currentSong).toBeNull()
    playFromLibrary(songs, 0)
    expect(useAudioStore.getState().currentSong?.id).toBe('a')
  })

  it('已有当前歌曲时，切换播放的行不会播成上一首', () => {
    useAudioStore.setState({ currentSong: makeSong('a') })
    playFromLibrary(songs, 2)
    expect(useAudioStore.getState().currentSong?.id).toBe('c')
  })

  it('索引越界时夹紧到有效范围', () => {
    playFromLibrary(songs, 99)
    expect(useQueueStore.getState().currentIndex).toBe(2)
    expect(useAudioStore.getState().currentSong?.id).toBe('c')
  })

  it('空曲库不产生任何播放状态', () => {
    playFromLibrary([], 0)
    expect(useQueueStore.getState().items).toEqual([])
    expect(useAudioStore.getState().currentSong).toBeNull()
  })
})