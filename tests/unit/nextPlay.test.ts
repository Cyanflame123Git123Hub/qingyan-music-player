/**
 * 「下一首播放」共享动作与三入口接线测试
 */

import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { SongRow } from '@/components/views/playlist/SongRow'
import { useAudioStore } from '@/stores/audioStore'
import { useQueueStore } from '@/stores/queueStore'
import { useUIStore } from '@/stores/uiStore'
import type { Song } from '@/types'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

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

type RequestNextPlay = (song: Song) => void

/** 功能尚不存在时让测试以“缺少函数”断言失败，而不是在模块加载阶段报错 */
async function loadRequestNextPlay(): Promise<RequestNextPlay | null> {
  try {
    const modulePath = ['@/utils', 'requestNextPlay'].join('/')
    const module = await import(modulePath)
    return module.requestNextPlay
  } catch {
    return null
  }
}

describe('requestNextPlay 共享动作', () => {
  beforeEach(() => {
    localStorage.clear()
    useQueueStore.setState({
      items: [],
      currentIndex: 0,
      mode: 'sequential',
      history: [],
      interrupt: [],
      activeInterrupt: null,
    })
    useAudioStore.setState({ currentSong: null, isPlaying: false })
    useUIStore.setState({ infoMessage: null, audioError: null })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('有当前曲时只入队并提示，不调用任何播放或切歌动作', async () => {
    const requestNextPlay = await loadRequestNextPlay()
    expect(requestNextPlay).toBeTypeOf('function')
    if (!requestNextPlay) return

    const current = makeSong('current')
    const target = makeSong('x')
    useQueueStore.getState().setQueue([current, makeSong('other')])
    useAudioStore.setState({ currentSong: current, isPlaying: true })
    const setSong = vi.spyOn(useAudioStore.getState(), 'setSong').mockImplementation(() => {})
    const play = vi.spyOn(useAudioStore.getState(), 'play').mockResolvedValue()
    const playNext = vi.spyOn(useAudioStore.getState(), 'playNext').mockImplementation(() => {})

    requestNextPlay(target)

    expect(useQueueStore.getState().interrupt.map((item) => item.song.id)).toEqual(['x'])
    expect(useAudioStore.getState().currentSong?.id).toBe('current')
    expect(useAudioStore.getState().isPlaying).toBe(true)
    expect(setSong).not.toHaveBeenCalled()
    expect(play).not.toHaveBeenCalled()
    expect(playNext).not.toHaveBeenCalled()
    expect(useUIStore.getState().infoMessage).toBe('已加入下一首播放：Title x')
  })

  it('重复入队不改变 FIFO 顺序并给出明确反馈', async () => {
    const requestNextPlay = await loadRequestNextPlay()
    expect(requestNextPlay).toBeTypeOf('function')
    if (!requestNextPlay) return

    const current = makeSong('current')
    const target = makeSong('x')
    useQueueStore.getState().setQueue([current])
    useQueueStore.getState().enqueueNext(target)
    useQueueStore.getState().enqueueNext(makeSong('y'))
    useAudioStore.setState({ currentSong: current })

    requestNextPlay(target)

    expect(useQueueStore.getState().interrupt.map((item) => item.song.id)).toEqual(['x', 'y'])
    expect(useUIStore.getState().infoMessage).toBe('已在下一首播放队列：Title x')
  })

  it('队列满额时重复点击同曲仍提示已在队列，而不是容量溢出', async () => {
    const requestNextPlay = await loadRequestNextPlay()
    expect(requestNextPlay).toBeTypeOf('function')
    if (!requestNextPlay) return

    const current = makeSong('current')
    useQueueStore.getState().setQueue([current])
    useAudioStore.setState({ currentSong: current })
    for (let i = 0; i < 100; i++) useQueueStore.getState().enqueueNext(makeSong(`x${i}`))

    requestNextPlay(makeSong('x50'))

    expect(useQueueStore.getState().interrupt).toHaveLength(100)
    expect(useUIStore.getState().infoMessage).toBe('已在下一首播放队列：Title x50')
  })

  it('无当前曲时降级为立即播放，不写 interrupt', async () => {
    const requestNextPlay = await loadRequestNextPlay()
    expect(requestNextPlay).toBeTypeOf('function')
    if (!requestNextPlay) return

    const target = makeSong('x')
    const enqueueNext = vi.spyOn(useQueueStore.getState(), 'enqueueNext')
    const setSong = vi.spyOn(useAudioStore.getState(), 'setSong').mockImplementation(() => {})
    const play = vi.spyOn(useAudioStore.getState(), 'play').mockResolvedValue()

    requestNextPlay(target)

    expect(setSong).toHaveBeenCalledWith(target)
    expect(play).toHaveBeenCalledTimes(1)
    expect(enqueueNext).not.toHaveBeenCalled()
    expect(useQueueStore.getState().interrupt).toEqual([])
    expect(useUIStore.getState().infoMessage).toBeNull()
  })
})

describe('下一首播放 UI 入口', () => {
  const playerSource = readFileSync(resolve(process.cwd(), 'src/renderer/components/views/PlayerView.tsx'), 'utf-8')
  const librarySource = readFileSync(resolve(process.cwd(), 'src/renderer/components/views/LibraryView.tsx'), 'utf-8')
  const playlistSource = readFileSync(resolve(process.cwd(), 'src/renderer/components/views/PlaylistView.tsx'), 'utf-8')
  const menuSource = readFileSync(resolve(process.cwd(), 'src/renderer/components/SongContextMenu.tsx'), 'utf-8')

  it.each([
    ['PlayerView', playerSource],
    ['LibraryView', librarySource],
    ['PlaylistView', playlistSource],
  ])('%s 接入统用的歌曲操作菜单（右键 / 竖三点）', (_, source) => {
    expect(source).toContain("from '@/components/SongContextMenu'")
    expect(source).toContain('SongContextMenu')
  })

  it('歌曲操作菜单使用共享动作且完整命名为「下一首播放」', () => {
    expect(menuSource).toContain("from '@/utils/requestNextPlay'")
    expect(menuSource).toContain('requestNextPlay(song)')
    expect(menuSource).toContain('label="下一首播放"')
  })

  it('PlaylistView 将共享动作传给 SongRow', () => {
    expect(playlistSource).toContain("from '@/utils/requestNextPlay'")
    expect(playlistSource).toContain('onPlayNext={requestNextPlay}')
  })
})

describe('SongRow 下一首播放按钮', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    // ReactDOM commit 阶段会检查 HTMLIFrameElement；happy-dom 未实现时补空构造器
    if (typeof (window as unknown as { HTMLIFrameElement?: unknown }).HTMLIFrameElement === 'undefined') {
      Object.defineProperty(window, 'HTMLIFrameElement', {
        value: class HTMLIFrameElement {},
        configurable: true,
      })
    }
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    container.remove()
  })

  it('hover 后在播放与移除之间触发 onPlayNext', async () => {
    const song = makeSong('x')
    const onPlayNext = vi.fn()
    await act(async () => {
      root.render(React.createElement(
        'table',
        null,
        React.createElement(
          'tbody',
          null,
          React.createElement(SongRow, {
            song,
            index: 0,
            isActive: false,
            onPlay: vi.fn(),
            onPlayNext,
            onRemove: vi.fn(),
            onDragStart: vi.fn(),
            onDrop: vi.fn(),
          }),
        ),
      ))
    })

    const row = container.querySelector('tr')!
    await act(async () => {
      row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })

    const button = container.querySelector<HTMLButtonElement>(`button[aria-label="下一首播放 ${song.title}"]`)
    expect(button).not.toBeNull()
    const actions = Array.from(container.querySelectorAll('button')).map((item) => item.getAttribute('aria-label'))
    expect(actions).toEqual([`播放 ${song.title}`, `下一首播放 ${song.title}`, `从歌单移除 ${song.title}`])

    await act(async () => { button!.click() })
    expect(onPlayNext).toHaveBeenCalledWith(song)
  })
})
