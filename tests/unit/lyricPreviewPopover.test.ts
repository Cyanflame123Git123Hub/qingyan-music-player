/**
 * LyricPreviewPopover - 歌词小窗单测（L7）
 *
 * 覆盖：有歌词渲染只读歌词行；无歌词空态 + 「去关联歌词」引导；
 * 「在歌词页打开」聚焦该曲并切歌词页；Esc / 外部点击关闭；打开期间不切页。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { LyricPreviewPopover } from '@/components/LyricPreviewPopover'
import { useUIStore } from '@/stores/uiStore'
import { clearLyricCache } from '@/services/LyricCache'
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

const flush = async () => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
}

describe('LyricPreviewPopover', () => {
  let container: HTMLDivElement
  let root: Root
  const statFiles = vi.fn()
  const readLyricFile = vi.fn()

  const render = () => {
    act(() => { root.render(React.createElement(LyricPreviewPopover)) })
  }

  const clickButton = (name: RegExp) => {
    const btn = Array.from(document.querySelectorAll('button')).find((b) => name.test(b.textContent ?? ''))
    expect(btn).toBeTruthy()
    act(() => { btn!.click() })
  }

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    patchWindow()
    localStorage.clear()
    clearLyricCache()
    statFiles.mockReset()
    readLyricFile.mockReset()
    ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = {
      statFiles,
      readLyricFile,
    }
    useUIStore.setState({
      activeTab: 'library',
      lyricFocusSong: null,
      lyricPreview: null,
      lyricTabOverride: null,
      lyricLibraryTargetSongId: null,
    })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    container.remove()
    document.body.innerHTML = ''
  })

  it('有歌词：只读渲染歌词行且不改 activeTab', async () => {
    const song = makeSong('a')
    statFiles.mockImplementation(async (paths: string[]) => new Map(paths.map((p) => [p, { exists: p === '/music/a.lrc', size: 20 }])))
    readLyricFile.mockResolvedValue('[00:01.00]第一句\n[00:03.00]第二句')
    useUIStore.setState({ lyricPreview: { song, x: 300, y: 200 } })

    render()
    await flush()

    expect(document.body.textContent).toContain('第一句')
    expect(document.body.textContent).toContain('第二句')
    expect(document.body.textContent).not.toContain('去关联歌词')
    expect(useUIStore.getState().activeTab).toBe('library')
  })

  it('「在歌词页打开」：聚焦该曲、切歌词页并清空小窗', async () => {
    const song = makeSong('b')
    statFiles.mockImplementation(async (paths: string[]) => new Map(paths.map((p) => [p, { exists: p === '/music/b.lrc' }])))
    readLyricFile.mockResolvedValue('[00:01.00]歌词')
    useUIStore.setState({ lyricPreview: { song, x: 300, y: 200 } })
    render()
    await flush()

    clickButton(/在歌词页打开/)

    const ui = useUIStore.getState()
    expect(ui.activeTab).toBe('lyrics')
    expect(ui.lyricFocusSong?.id).toBe('b')
    expect(ui.lyricTabOverride).toBe('lyrics')
    expect(ui.lyricPreview).toBeNull()
  })

  it('无歌词：空态 + 「去关联歌词」跳歌词库并清空聚焦', async () => {
    const song = makeSong('c')
    statFiles.mockImplementation(async (paths: string[]) => new Map(paths.map((p) => [p, { exists: false }])))
    useUIStore.setState({ lyricPreview: { song, x: 300, y: 200 }, lyricFocusSong: song })
    render()
    await flush()

    expect(document.body.textContent).toContain('暂无歌词')
    clickButton(/去关联歌词/)

    const ui = useUIStore.getState()
    expect(ui.activeTab).toBe('lyrics')
    expect(ui.lyricTabOverride).toBe('library')
    expect(ui.lyricLibraryTargetSongId).toBe('c')
    expect(ui.lyricFocusSong).toBeNull()
    expect(ui.lyricPreview).toBeNull()
  })

  it('Esc 与外部点击均可关闭小窗', async () => {
    const song = makeSong('d')
    statFiles.mockImplementation(async (paths: string[]) => new Map(paths.map((p) => [p, { exists: false }])))
    useUIStore.setState({ lyricPreview: { song, x: 300, y: 200 } })
    render()
    await flush()

    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(useUIStore.getState().lyricPreview).toBeNull()

    // 重新打开后点击外部关闭
    act(() => { useUIStore.setState({ lyricPreview: { song, x: 300, y: 200 } }) })
    await flush()
    act(() => {
      const outside = document.createElement('div')
      document.body.appendChild(outside)
      outside.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    })
    expect(useUIStore.getState().lyricPreview).toBeNull()
  })
})
