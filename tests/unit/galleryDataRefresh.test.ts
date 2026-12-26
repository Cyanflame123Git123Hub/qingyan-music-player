/**
 * 图库数据刷新合并守护
 *
 * 200ms 合并窗口内多个 Hook 实例（或快速重挂载的新实例）调用 refresh 时，
 * 抓取结果必须同步到所有活跃实例，不能只写回首个调用者的组件状态。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { useGalleryData } from '@/components/cover-gallery/useGalleryData'
import type { CoverFileInfo } from '@/types'

const mocks = vi.hoisted(() => ({ fetchGalleryData: vi.fn() }))

vi.mock('@/components/cover-gallery/galleryService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/cover-gallery/galleryService')>()
  return { ...actual, fetchGalleryData: mocks.fetchGalleryData }
})

vi.mock('@/stores/libraryStore', async () => {
  const { create } = await import('zustand')
  const useLibraryStore = create(() => ({
    songs: new Map(),
    loadLibrary: async () => {},
    updateSong: async () => {},
  }))
  return { useLibraryStore }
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

type GalleryData = ReturnType<typeof useGalleryData>

function Probe({ id, onData }: { id: string; onData: (id: string, data: GalleryData) => void }) {
  const data = useGalleryData(async () => {}, 'linked', '')
  onData(id, data)
  return React.createElement('div', {
    'data-probe': id,
    'data-loading': String(data.loading),
    'data-count': String(data.covers.length),
  })
}

describe('useGalleryData 合并刷新', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    patchWindow()
    mocks.fetchGalleryData.mockReset()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    container.remove()
    document.body.innerHTML = ''
  })

  it('200ms 合并窗口内多个实例共享一次抓取并全部更新状态', async () => {
    const cover = { name: 'a.jpg', path: '/covers/a.jpg', mtime: 1, size: 10, ext: 'jpg' } as CoverFileInfo
    let resolveFetch: (value: [CoverFileInfo[], Record<string, never>]) => void = () => {}
    mocks.fetchGalleryData.mockReturnValue(new Promise((resolve) => { resolveFetch = resolve }))
    const states = new Map<string, GalleryData>()

    await act(async () => {
      root.render(React.createElement(React.Fragment, null,
        React.createElement(Probe, { id: 'a', onData: (id, data) => states.set(id, data) }),
        React.createElement(Probe, { id: 'b', onData: (id, data) => states.set(id, data) }),
      ))
    })
    // 等挂载 setTimeout(0) 与 loadLibrary().then(refresh()) 进入 200ms 合并窗口
    await act(async () => { await new Promise((r) => setTimeout(r, 40)) })
    expect(mocks.fetchGalleryData).not.toHaveBeenCalled()
    await act(async () => { await new Promise((r) => setTimeout(r, 300)) })
    expect(mocks.fetchGalleryData).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveFetch([[cover], {}])
      await Promise.resolve()
    })

    for (const id of ['a', 'b']) {
      expect(states.get(id)!.loading).toBe(false)
      expect(states.get(id)!.covers).toHaveLength(1)
    }
  })
})
