/**
 * LibraryFilterControls - 筛选浮层与格式多选交互单测
 *
 * 锁定：格式多选下拉通过 portal 挂到 body，仍属浮层内部——
 * 点选复选框的 mousedown 不得关闭外层筛选浮层，点击真正外部才关闭。
 */
import React, { act, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { AnchoredPopover, LibraryFilterContent } from '@/components/library/LibraryFilterControls'
import { EMPTY_FILTER, deriveFilterOptions, type LibraryFilter } from '@/utils/libraryFilter'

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

const flush = async () => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
}

function Harness({ onClose, onPatch }: {
  onClose: () => void
  onPatch: (patch: Partial<LibraryFilter>) => void
}) {
  const [open, setOpen] = useState(true)
  const [filter, setFilter] = useState<LibraryFilter>(EMPTY_FILTER)
  const anchorRef = useRef<HTMLButtonElement>(null)
  return React.createElement(
    React.Fragment,
    null,
    React.createElement('button', { ref: anchorRef, type: 'button' }, '触发'),
    React.createElement(AnchoredPopover, {
      open,
      anchorRef,
      width: 520,
      height: 280,
      ariaLabel: '音乐库筛选',
      onClose: () => { onClose(); setOpen(false) },
      children: React.createElement(LibraryFilterContent, {
        filter,
        options: deriveFilterOptions([]),
        folderOptions: [],
        activeCount: 0,
        onPatch: (patch) => {
          onPatch(patch)
          setFilter((f) => ({ ...f, ...patch }))
        },
        onReset: () => setFilter(EMPTY_FILTER),
      }),
    }),
  )
}

describe('LibraryFilterControls 筛选浮层', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    patchWindow()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    container.remove()
    document.body.innerHTML = ''
  })

  it('点击格式多选下拉中的复选框不会关闭外层筛选浮层，点击外部仍会关闭', async () => {
    const onClose = vi.fn()
    const onPatch = vi.fn()
    await act(async () => {
      root.render(React.createElement(Harness, { onClose, onPatch }))
    })
    await flush()

    const trigger = document.querySelector('button[aria-haspopup="true"]') as HTMLButtonElement | null
    expect(trigger).toBeTruthy()
    act(() => { trigger!.click() })
    await flush()

    const aacLabel = Array.from(document.querySelectorAll('label'))
      .find((l) => (l.textContent ?? '').trim().toLowerCase() === 'aac')
    const checkbox = aacLabel?.querySelector('input[type="checkbox"]') as HTMLInputElement | null
    expect(checkbox).toBeTruthy()

    // mousedown 不能被 AnchoredPopover 误判为点击外部
    act(() => { checkbox!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })
    expect(onClose).not.toHaveBeenCalled()

    act(() => { checkbox!.click() })
    expect(onPatch).toHaveBeenCalledWith({ formats: ['aac'] })
    expect(onClose).not.toHaveBeenCalled()
    expect(document.querySelector('[role="dialog"][aria-label="音乐库筛选"]')).toBeTruthy()

    // 真正的外部点击仍然关闭筛选浮层
    act(() => { document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
