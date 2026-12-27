/**
 * 歌曲详情「编辑歌曲」入口回退单测（P0）
 *
 * 背景：SongContextMenu 仅在音乐库 / 封面图库管理页收到局部 onEdit，
 * 播放页 / 专辑页 / 歌单页 / 全局右键均缺省，导致详情内点「编辑歌曲」静默无反应。
 * 修复：缺省时回退到 uiStore.globalEditSong，由 Shell 挂载的全局编辑面板承接；
 * 提供了局部 onEdit 时仍走局部入口，避免重复弹窗。
 */

import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { SongContextMenu } from '@/components/SongContextMenu'
import { GlobalSongEditor } from '@/components/layout/Shell'
import { useUIStore } from '@/stores/uiStore'
import { usePlaylistStore } from '@/stores/playlistStore'
import type { Song } from '@/types'

vi.mock('@/components/views/SongDetailView', () => ({
  SongDetailView: ({ song, onEdit, onClose }: {
    song: Song
    onEdit: (song: Song) => void
    onClose: () => void
  }) => React.createElement(
    'div',
    { role: 'dialog', 'aria-label': '歌曲详情' },
    React.createElement('button', { onClick: () => onEdit(song) }, '编辑歌曲'),
    React.createElement('button', { onClick: onClose }, '关闭歌曲详情'),
  ),
}))

vi.mock('@/components/views/SongDetailPanel', () => ({
  SongDetailPanel: ({ song, onClose }: { song: Song; onClose: () => void }) => React.createElement(
    'div',
    { role: 'dialog', 'aria-label': '编辑歌曲信息' },
    song.title,
    React.createElement('button', { onClick: onClose }, '取消'),
  ),
}))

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
}

function clickByLabel(label: string): void {
  const button = document.querySelector<HTMLElement>(`[aria-label="${label}"]`)
    ?? Array.from(document.querySelectorAll<HTMLElement>('button')).find((b) => b.textContent === label)
  expect(button).not.toBeNull()
  act(() => { button!.click() })
}

describe('SongContextMenu 编辑歌曲回退链路', () => {
  let container: HTMLDivElement
  let root: Root
  const onClose = vi.fn()

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    patchWindow()
    if (typeof (window as unknown as { HTMLIFrameElement?: unknown }).HTMLIFrameElement === 'undefined') {
      Object.defineProperty(window, 'HTMLIFrameElement', {
        value: class HTMLIFrameElement {},
        configurable: true,
      })
    }
    localStorage.clear()
    useUIStore.setState({ globalEditSong: null, infoMessage: null, audioError: null })
    usePlaylistStore.setState({ playlists: [], activeId: null, isLoading: false })
    onClose.mockClear()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    container.remove()
  })

  it('未传 onEdit 时，详情内「编辑歌曲」写入全局编辑目标并关闭详情/菜单', () => {
    const target = makeSong('from-player')
    act(() => {
      root.render(React.createElement(SongContextMenu, { song: target, x: 20, y: 20, onClose }))
    })

    clickByLabel('查看歌曲信息')
    expect(document.querySelector('[aria-label="歌曲详情"]')).not.toBeNull()
    clickByLabel('编辑歌曲')

    expect(useUIStore.getState().globalEditSong?.id).toBe('from-player')
    expect(document.querySelector('[aria-label="歌曲详情"]')).toBeNull()
    expect(onClose).toHaveBeenCalled()
  })

  it('已传局部 onEdit 时只走局部入口，不触发全局编辑面板', () => {
    const target = makeSong('from-library')
    const localOnEdit = vi.fn()
    act(() => {
      root.render(React.createElement(SongContextMenu, {
        song: target, x: 20, y: 20, onClose, onEdit: localOnEdit,
      }))
    })

    clickByLabel('查看歌曲信息')
    clickByLabel('编辑歌曲')

    expect(localOnEdit).toHaveBeenCalledWith(target)
    expect(useUIStore.getState().globalEditSong).toBeNull()
  })

  it('Shell 的 GlobalSongEditor 消费全局编辑目标，关闭后清空', async () => {
    const target = makeSong('from-album')
    await act(async () => {
      root.render(React.createElement(GlobalSongEditor))
    })
    expect(document.querySelector('[aria-label="编辑歌曲信息"]')).toBeNull()

    await act(async () => { useUIStore.getState().requestGlobalEdit(target) })
    expect(document.querySelector('[aria-label="编辑歌曲信息"]')?.textContent).toContain('Title from-album')

    clickByLabel('取消')
    expect(useUIStore.getState().globalEditSong).toBeNull()
    expect(document.querySelector('[aria-label="编辑歌曲信息"]')).toBeNull()
  })
})
