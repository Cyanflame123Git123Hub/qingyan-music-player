/**
 * 歌词库「去关联歌词」定位高亮生命周期守护
 *
 * 目标歌曲 ID 被消费后会触发组件重渲染；高亮必须在 1.4s 后自动清除，
 * 不能因定位 effect 重跑/cleanup 被取消。
 *
 * 注意：必须用 shouldAdvanceTime: true。纯 vi.useFakeTimers() 会劫持
 * setTimeout 并卡死 React 18 异步 act() 的并发调度（scheduler 宏任务经
 * happy-dom 任务通道投递，内部依赖 setTimeout，被劫持后永不触发），
 * await act(render) 永久挂起——是否复现取决于 React 是否走该调度路径，
 * 因此此前表现为偶发 flaky。shouldAdvanceTime 让时钟随真实时间自动推进，
 * 宏任务正常投递，advanceTimersByTime 仍可显式快进断言 1.4s 清除。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { LyricsLibraryList } from '@/components/views/LyricsLibraryList'
import { useLibraryStore } from '@/stores/libraryStore'
import { useUIStore } from '@/stores/uiStore'
import type { Song } from '@/types'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

function patchWindow(): void {
  const win = window as unknown as Record<string, unknown>
  if (typeof win.addEventListener !== 'function') win.addEventListener = () => {}
  if (typeof win.removeEventListener !== 'function') win.removeEventListener = () => {}
  if (typeof win.innerWidth !== 'number') win.innerWidth = 1024
  if (typeof win.innerHeight !== 'number') win.innerHeight = 768
  // setup.ts 的 {...window} 丢失了 HTMLIFrameElement 构造器（React 焦点判定会用到）
  if (typeof (window as unknown as { HTMLIFrameElement?: unknown }).HTMLIFrameElement === 'undefined') {
    Object.defineProperty(window, 'HTMLIFrameElement', {
      value: class HTMLIFrameElement {},
      configurable: true,
    })
  }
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

function Harness() {
  const targetSongId = useUIStore((s) => s.lyricLibraryTargetSongId)
  const List = LyricsLibraryList as unknown as React.FC<{
    linkFilter?: 'all' | 'linked' | 'missing'
    targetSongId?: string | null
  }>
  return React.createElement(List, { linkFilter: 'all', targetSongId })
}

describe('LyricsLibraryList 目标行高亮', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    patchWindow()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    if (typeof HTMLElement.prototype.scrollIntoView !== 'function') {
      HTMLElement.prototype.scrollIntoView = () => {}
    }
    const song = makeSong('a')
    useLibraryStore.setState({
      songs: new Map([[song.id, song]]),
      lyricExistence: new Map([[song.id, { status: 'has', path: '/music/a.lrc' }]]),
      refreshLyricExistence: async () => {},
    })
    useUIStore.setState({ lyricLibraryTargetSongId: 'a' })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    container.remove()
    document.body.innerHTML = ''
    useLibraryStore.setState({ songs: new Map(), lyricExistence: new Map() })
    useUIStore.setState({ lyricLibraryTargetSongId: null })
    vi.useRealTimers()
  })

  it('消费目标 ID 后高亮仍在 1.4s 后自动清除', async () => {
    await act(async () => {
      root.render(React.createElement(Harness))
    })

    const row = () => document.querySelector('tbody tr') as HTMLTableRowElement | null
    expect(row()).toBeTruthy()
    expect(row()!.style.background).toBe('var(--accent-light)')
    expect(useUIStore.getState().lyricLibraryTargetSongId).toBeNull()

    await act(async () => {
      vi.advanceTimersByTime(1400)
    })
    expect(row()!.style.background).toBe('')
  })
})
