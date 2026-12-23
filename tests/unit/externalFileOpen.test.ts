/** 外部音频与歌词混合打开的串行化回归测试 */

import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { useAppEventListeners } from '@/hooks/useAppEventListeners'
import { useAudioStore } from '@/stores/audioStore'
import { useLibraryStore } from '@/stores/libraryStore'
import { useQueueStore } from '@/stores/queueStore'
import type { ElectronAPI } from '@/types/api'
import type { Song } from '@/types'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

function makeSong(id: string, lyricPath?: string): Song {
  return {
    id,
    path: `/music/${id}.mp3`,
    title: `Title ${id}`,
    artist: 'Artist',
    album: 'Album',
    duration: 100,
    addedAt: 0,
    updatedAt: 0,
    lyricPath,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

describe('混合外部文件打开', () => {
  let root: Root
  let container: HTMLDivElement
  let openFiles: ((paths: string[]) => void) | undefined
  let openLyrics: ((paths: string[]) => void) | undefined
  const navigate = vi.fn()

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    if (typeof (window as unknown as { HTMLIFrameElement?: unknown }).HTMLIFrameElement === 'undefined') {
      Object.defineProperty(window, 'HTMLIFrameElement', { value: class HTMLIFrameElement {}, configurable: true })
    }
    openFiles = undefined
    openLyrics = undefined
    navigate.mockClear()

    const noopSubscription = () => () => {}
    const api: Partial<ElectronAPI> = {
      onTrayAction: vi.fn(noopSubscription),
      onGlobalShortcut: vi.fn(noopSubscription),
      onAudioControl: vi.fn(noopSubscription),
      onAppNavigate: vi.fn(noopSubscription),
      onMiniWindowVisible: vi.fn(noopSubscription),
      queryMiniWindowVisible: vi.fn().mockResolvedValue(false),
      onOpenFiles: vi.fn((callback) => {
        openFiles = callback
        return () => {}
      }),
      onOpenLyricFiles: vi.fn((callback) => {
        openLyrics = callback
        return () => {}
      }),
      onFsChanged: vi.fn(noopSubscription),
      onInspectRun: vi.fn(noopSubscription),
      onInspectAlert: vi.fn(noopSubscription),
      notifyRendererReady: vi.fn(),
    }
    Object.defineProperty(window, 'electronAPI', { value: api, configurable: true, writable: true })

    useQueueStore.setState({
      items: [], currentIndex: 0, mode: 'sequential', history: [],
      interrupt: [], activeInterrupt: null, interruptResumeIndex: null,
    })
    useAudioStore.setState({ currentSong: null, isPlaying: false })

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    container.remove()
    vi.restoreAllMocks()
    Reflect.deleteProperty(window, 'electronAPI')
  })

  it('同名 mp3+lrc 串行处理，保留原播放队列与歌词绑定且只起播一次', async () => {
    const song = makeSong('song')
    const other = makeSong('other')
    const audioImport = deferred<Song[]>()
    useLibraryStore.getState().setSongs([song, other])

    const importFiles = vi.spyOn(useLibraryStore.getState(), 'importFiles').mockImplementation((paths) => {
      if (paths.length === 2) return audioImport.promise
      return Promise.resolve([song])
    })
    const updateSong = vi.spyOn(useLibraryStore.getState(), 'updateSong').mockImplementation(async (id, patch) => {
      const bound = { ...song, ...patch }
      useLibraryStore.getState().setSongs([bound, other])
      useQueueStore.setState((state) => ({
        items: state.items.map((item) => item.song.id === id ? { ...item, song: bound } : item),
      }))
      useAudioStore.setState((state) => ({
        currentSong: state.currentSong?.id === id ? bound : state.currentSong,
      }))
    })
    const setSong = vi.spyOn(useAudioStore.getState(), 'setSong')
    const play = vi.spyOn(useAudioStore.getState(), 'play').mockImplementation(async () => {
      useAudioStore.setState({ isPlaying: true })
    })
    const statFiles = vi.fn(async (paths: string[]) => new Map(paths.map((path) => [
      path,
      { exists: true, size: 10, mtimeMs: 1, missing: false },
    ])))
    Object.assign(window.electronAPI, { statFiles })

    await act(async () => {
      root.render(React.createElement(function Harness() {
        useAppEventListeners({ navigate })
        return null
      }))
    })
    expect(openFiles).toBeTypeOf('function')
    expect(openLyrics).toBeTypeOf('function')

    await act(async () => {
      openFiles!([song.path, other.path])
      openLyrics!(['/music/song.lrc'])
      await Promise.resolve()
      await Promise.resolve()
    })

    // 音频导入完成前，歌词分支不得开始探测或导入，避免同路径并发写库
    expect(importFiles).toHaveBeenCalledTimes(1)
    expect(statFiles).not.toHaveBeenCalled()

    await act(async () => {
      audioImport.resolve([song, other])
      await vi.waitFor(() => {
        expect(useAudioStore.getState().currentSong?.lyricPath).toBe('/music/song.lrc')
      })
    })

    expect(importFiles).toHaveBeenCalledTimes(2)
    expect(updateSong).toHaveBeenCalledWith('song', { lyricPath: '/music/song.lrc' })
    expect(useQueueStore.getState().items.map((item) => item.song.id)).toEqual(['song', 'other'])
    expect(useAudioStore.getState().currentSong?.lyricPath).toBe('/music/song.lrc')
    expect(play).toHaveBeenCalledTimes(1)
    expect(setSong).toHaveBeenCalled()
    expect(navigate).toHaveBeenCalledWith('lyrics')
  })
})
