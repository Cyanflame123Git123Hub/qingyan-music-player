/**
 * 迷你窗口镜像快照（B-3 / B-2）
 *
 * 判别力：
 * - 若快照不带邻曲，迷你窗口展开态的「上一首 / 下一首」恒为空；
 * - 若邻曲取错方向（peekPrev 与 peekNext 互换），断言会失败；
 * - 若无曲播放时仍广播旧 song，迷你窗口会停在「上次播放」状态。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { buildAudioMirrorSnapshot, pushAudioMirrorSnapshot, subscribeQueueModeMirror } from '@/utils/audioMirror'
import { useAudioStore } from '@/stores/audioStore'
import { useQueueStore } from '@/stores/queueStore'
import type { Song } from '@/types'

function makeSong(id: string): Song {
  return {
    id,
    path: `/music/${id}.mp3`,
    title: `Title ${id}`,
    artist: `Artist ${id}`,
    album: 'Album',
    duration: 100,
    addedAt: 0,
    updatedAt: 0,
  }
}

describe('buildAudioMirrorSnapshot', () => {
  beforeEach(() => {
    localStorage.clear()
    useQueueStore.setState({
      items: [],
      currentIndex: 0,
      mode: 'sequential',
      history: [],
      interrupt: [],
      activeInterrupt: null,
      interruptResumeIndex: null,
    })
    useAudioStore.setState({ currentSong: null, isPlaying: false, currentTime: 0, duration: 0 })
  })

  it('邻曲按队列前后取值（上一首 / 正在播 / 下一首）', () => {
    const songs = [makeSong('a'), makeSong('b'), makeSong('c')]
    useQueueStore.getState().setQueue(songs, 1)
    useAudioStore.setState({ currentSong: songs[1], isPlaying: true, currentTime: 12, duration: 100 })

    const snap = buildAudioMirrorSnapshot()
    expect(snap.song?.id).toBe('b')
    expect(snap.prev?.id).toBe('a')
    expect(snap.next?.id).toBe('c')
  })

  it('无队列 / 无曲时不带旧曲目与邻曲', () => {
    const snap = buildAudioMirrorSnapshot()
    expect(snap.song).toBeNull()
    expect(snap.prev).toBeNull()
    expect(snap.next).toBeNull()
    expect(snap.isPlaying).toBe(false)
  })

  it('pushAudioMirrorSnapshot 经 sendToMiniWindow 广播完整快照', () => {
    const sent: Array<{ channel: string; data: unknown }> = []
    ;(window as unknown as { electronAPI?: unknown }).electronAPI = {
      sendToMiniWindow: (channel: string, data: unknown) => sent.push({ channel, data }),
    }
    const songs = [makeSong('x'), makeSong('y')]
    useQueueStore.getState().setQueue(songs, 0)
    useAudioStore.setState({ currentSong: songs[0], isPlaying: true })

    pushAudioMirrorSnapshot()
    expect(sent).toHaveLength(1)
    expect(sent[0].channel).toBe('audio-state:update')
    const payload = sent[0].data as { song: Song; next: { id: string } | null }
    expect(payload.song.id).toBe('x')
    expect(payload.next?.id).toBe('y')
    delete (window as unknown as { electronAPI?: unknown }).electronAPI
  })

  it('订阅播放模式变化：暂停态切模式也推送快照，取消订阅后不再推送', () => {
    const sent: Array<{ channel: string; data: unknown }> = []
    ;(window as unknown as { electronAPI?: unknown }).electronAPI = {
      sendToMiniWindow: (channel: string, data: unknown) => sent.push({ channel, data }),
    }
    const unsub = subscribeQueueModeMirror()
    useQueueStore.getState().setQueueMode('shuffle')
    expect(sent).toHaveLength(1)
    expect(sent[0].channel).toBe('audio-state:update')
    expect((sent[0].data as { playMode: string }).playMode).toBe('shuffle')

    unsub()
    useQueueStore.getState().setQueueMode('loop')
    expect(sent).toHaveLength(1)
    delete (window as unknown as { electronAPI?: unknown }).electronAPI
  })
})
