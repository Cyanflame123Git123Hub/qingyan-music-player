/**
 * 歌曲操作菜单（竖三点 / 右键共用）与歌词聚焦单测
 *
 * 覆盖：五项菜单齐全、下一首播放走共享入队动作、查看歌词开小窗不改播放不切页、
 * 添加到歌单按歌单名展示并调用 store、无 Electron 桥时「打开文件所在位置」给出提示。
 */

import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { SongContextMenu } from '@/components/SongContextMenu'
import { useAudioStore } from '@/stores/audioStore'
import { useQueueStore } from '@/stores/queueStore'
import { useUIStore } from '@/stores/uiStore'
import { usePlaylistStore } from '@/stores/playlistStore'
import type { Song } from '@/types'
import type { Playlist } from '@/types/playlist'
import type { SmartRule } from '@/types/playlist'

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

function makePlaylist(id: string, name: string): Playlist {
  return { id, name, songIds: [], createdAt: 0, updatedAt: 0 } as unknown as Playlist
}

/**
 * tests/setup.ts 用 `{...window}` 覆盖了全局 window，原型上的 addEventListener 与
 * innerWidth/innerHeight 都丢了；菜单需要监听窗口事件并做视口夹紧，这里补齐再渲染。
 */
function patchWindow(): void {
  const win = window as unknown as Record<string, unknown>
  if (typeof win.addEventListener !== 'function') win.addEventListener = () => {}
  if (typeof win.removeEventListener !== 'function') win.removeEventListener = () => {}
  if (typeof win.innerWidth !== 'number') win.innerWidth = 1024
  if (typeof win.innerHeight !== 'number') win.innerHeight = 768
}

describe('SongContextMenu', () => {
  let container: HTMLDivElement
  let root: Root
  const onClose = vi.fn()

  const renderMenu = (song: Song) => {
    act(() => {
      root.render(React.createElement(SongContextMenu, { song, x: 20, y: 20, onClose }))
    })
  }

  const clickByLabel = (label: string) => {
    const button = document.querySelector<HTMLElement>(`[aria-label="${label}"]`)
    expect(button).not.toBeNull()
    act(() => { button!.click() })
  }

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
    useQueueStore.setState({
      items: [],
      currentIndex: 0,
      mode: 'sequential',
      history: [],
      interrupt: [],
      activeInterrupt: null,
    })
    useAudioStore.setState({ currentSong: null, isPlaying: false })
    useUIStore.setState({ infoMessage: null, audioError: null, activeTab: 'library', lyricFocusSong: null, lyricPreview: null, lyricTabOverride: null })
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

  it('渲染六项操作：下一首播放 / 添加到歌单 / 查看歌曲信息 / 查看歌词 / 查看专辑 / 打开文件所在位置', () => {
    renderMenu(makeSong('x'))
    const labels = Array.from(document.querySelectorAll('[role="menuitem"]')).map((el) => el.getAttribute('aria-label'))
    expect(labels).toEqual([
      '下一首播放',
      '添加到歌单',
      '查看歌曲信息',
      '查看歌词',
      '查看专辑',
      '打开文件所在位置',
    ])
  })

  it('点击「下一首播放」只入队并关闭菜单', () => {
    const current = makeSong('current')
    const target = makeSong('x')
    useQueueStore.getState().setQueue([current])
    useAudioStore.setState({ currentSong: current, isPlaying: true })
    renderMenu(target)

    clickByLabel('下一首播放')

    expect(useQueueStore.getState().interrupt.map((item) => item.song.id)).toEqual(['x'])
    expect(useAudioStore.getState().currentSong?.id).toBe('current')
    expect(onClose).toHaveBeenCalled()
  })

  it('点击「查看歌词」打开歌词小窗预览：不切页、不改播放，锚点为菜单位置', () => {
    const current = makeSong('current')
    const target = makeSong('x')
    useAudioStore.setState({ currentSong: current, isPlaying: true })
    renderMenu(target)

    clickByLabel('查看歌词')

    expect(useUIStore.getState().activeTab).toBe('library')
    expect(useUIStore.getState().lyricPreview).toEqual({ song: target, x: 20, y: 20 })
    expect(useUIStore.getState().lyricFocusSong).toBeNull()
    expect(useAudioStore.getState().currentSong?.id).toBe('current')
    expect(onClose).toHaveBeenCalled()
  })

  it('「添加到歌单」展开后按名称列出现有歌单并调用 store', async () => {
    const target = makeSong('x')
    usePlaylistStore.setState({ playlists: [makePlaylist('p1', '我的歌单')], activeId: null, isLoading: false })
    const addSong = vi.spyOn(usePlaylistStore.getState(), 'addSong').mockResolvedValue()
    renderMenu(target)

    clickByLabel('添加到歌单')
    const item = Array.from(document.querySelectorAll('[role="menuitem"]'))
      .find((el) => el.textContent === '我的歌单')
    expect(item).toBeTruthy()

    await act(async () => { (item as HTMLElement).click() })
    expect(addSong).toHaveBeenCalledWith('p1', target)
    expect(useUIStore.getState().infoMessage).toContain('我的歌单')
  })

  it('「添加到歌单」不列出智能歌单（只能手动加入手动歌单）', () => {
    const target = makeSong('x')
    const smart: Playlist = {
      ...makePlaylist('p2', '智能歌单'),
      rule: { filter: {} } as SmartRule,
    }
    usePlaylistStore.setState({
      playlists: [makePlaylist('p1', '手动歌单'), smart],
      activeId: null,
      isLoading: false,
    })
    renderMenu(target)

    clickByLabel('添加到歌单')
    const texts = Array.from(document.querySelectorAll('[role="menuitem"]')).map((el) => el.textContent)
    expect(texts).toContain('手动歌单')
    expect(texts).not.toContain('智能歌单')
  })

  it('仅有智能歌单时「添加到歌单」给出无法手动添加的说明', () => {
    usePlaylistStore.setState({
      playlists: [{ ...makePlaylist('p2', '智能歌单'), rule: { filter: {} } as SmartRule }],
      activeId: null,
      isLoading: false,
    })
    renderMenu(makeSong('x'))

    clickByLabel('添加到歌单')
    expect(document.body.textContent).toContain('暂无可手动添加的歌单')
  })

  it('无 Electron 桥时「打开文件所在位置」给出仅桌面可用提示', () => {
    renderMenu(makeSong('x'))
    clickByLabel('打开文件所在位置')
    expect(useUIStore.getState().infoMessage).toContain('桌面应用')
    expect(onClose).toHaveBeenCalled()
  })
})
