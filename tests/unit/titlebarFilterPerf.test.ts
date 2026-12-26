/**
 * Titlebar 筛选选项按需派生守护
 *
 * - 非极简模式：常驻 Titlebar 不应订阅曲库派生筛选/文件夹选项
 * - 极简模式：标题栏与其它调用方共享同一份派生结果（同快照只算一次）
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { Titlebar } from '@/components/layout/Titlebar'
import { useLibraryFilterOptions } from '@/components/library/LibraryFilterControls'
import { useSettingsStore } from '@/stores/settingsStore'
import { useLibraryStore } from '@/stores/libraryStore'
import { useUIStore } from '@/stores/uiStore'
import { deriveFilterOptions, EMPTY_FILTER } from '@/utils/libraryFilter'
import type { Song } from '@/types'

vi.mock('@/utils/libraryFilter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/libraryFilter')>()
  return { ...actual, deriveFilterOptions: vi.fn(actual.deriveFilterOptions) }
})

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

function patchWindow(): void {
  const win = window as unknown as Record<string, unknown>
  if (typeof win.addEventListener !== 'function') win.addEventListener = () => {}
  if (typeof win.removeEventListener !== 'function') win.removeEventListener = () => {}
  if (typeof win.innerWidth !== 'number') win.innerWidth = 1024
  if (typeof win.innerHeight !== 'number') win.innerHeight = 768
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

function Probe() {
  useLibraryFilterOptions()
  return null
}

describe('Titlebar 筛选选项按需派生', () => {
  let container: HTMLDivElement
  let root: Root
  const deriveMock = vi.mocked(deriveFilterOptions)

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    patchWindow()
    deriveMock.mockClear()
    useLibraryStore.setState({
      songs: new Map([['a', makeSong('a')], ['b', makeSong('b')]]),
    })
    useUIStore.setState({ libraryFilter: EMPTY_FILTER })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    container.remove()
    document.body.innerHTML = ''
    useSettingsStore.setState({ simpleMode: false })
    useLibraryStore.setState({ songs: new Map() })
  })

  it('常规模式不触发全库筛选选项派生', async () => {
    useSettingsStore.setState({ simpleMode: false })
    await act(async () => {
      root.render(React.createElement(Titlebar))
    })
    expect(deriveMock).not.toHaveBeenCalled()
  })

  it('极简模式才派生，且与其它调用方共享同一次计算', async () => {
    useSettingsStore.setState({ simpleMode: true })
    await act(async () => {
      root.render(React.createElement(React.Fragment, null,
        React.createElement(Titlebar),
        React.createElement(Probe),
      ))
    })
    expect(deriveMock).toHaveBeenCalledTimes(1)
  })
})
