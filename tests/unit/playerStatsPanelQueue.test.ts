/**
 * PlayerStatsPanel 起播队列回归测试
 *
 * 回归根因（切歌失败审核）：统计面板 playByPath 曾以 `setQueue([song], 0)`
 * 退化为单曲队列——从「最近 7 天播放 / 播放次数」面板起播后，顺序模式下
 * peekNext/peekPrev 永远为 null，播放栏「下一首/上一首」只弹边界 Toast 无法切歌，
 * 而普通列表/歌单入口用全量队列则正常，表现为「部分情况下切歌不成功」。
 *
 * 本测试真实挂载面板 → 点击统计行起播 → 断言队列是全库（而非单曲）且索引对准被点歌曲。
 */

import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { PlayerStatsPanel } from '@/components/views/PlayerStatsPanel'
import { useDiaryStore, todayKey } from '@/stores/diaryStore'
import { useLibraryStore } from '@/stores/libraryStore'
import { useAudioStore } from '@/stores/audioStore'
import { useQueueStore } from '@/stores/queueStore'
import type { Song } from '@/types'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

function makeSong(id: string, path: string): Song {
  return {
    id,
    path,
    title: `Title ${id}`,
    artist: `Artist ${id}`,
    album: `Album ${id}`,
    duration: 100,
    addedAt: 0,
    updatedAt: 0,
  }
}

describe('PlayerStatsPanel 起播使用全库队列', () => {
  let container: HTMLDivElement
  let root: Root
  const songs = [makeSong('a', '/m/a.mp3'), makeSong('b', '/m/b.mp3'), makeSong('c', '/m/c.mp3')]

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    // happy-dom 未实现 HTMLIFrameElement，React 18 commit 阶段会访问它（同 settingsGovernancePanel 测试）
    if (typeof (window as unknown as { HTMLIFrameElement?: unknown }).HTMLIFrameElement === 'undefined') {
      Object.defineProperty(window, 'HTMLIFrameElement', {
        value: class HTMLIFrameElement {},
        configurable: true,
      })
    }
    localStorage.clear()
    // 库：3 首；日记：今天听过了 b（让统计面板渲染出可点行）
    useLibraryStore.setState({ songs: new Map(songs.map((s) => [s.id, s])) })
    const key = todayKey()
    useDiaryStore.setState({
      dailyRecords: {
        [key]: {
          date: key,
          playCount: 1,
          totalListenSeconds: 60,
          songs: [
            { path: '/m/b.mp3', title: 'Title b', artist: 'Artist b', album: 'Album b', duration: 100, playCount: 1, lastPlayedAt: Date.now() },
          ],
          lastPlayedAt: Date.now(),
        },
      },
    })
    useAudioStore.setState({ currentSong: null, isPlaying: false })
    useQueueStore.setState({ items: [], currentIndex: 0, history: [], mode: 'sequential' })

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root.render(React.createElement(PlayerStatsPanel))
    })
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    vi.restoreAllMocks()
  })

  it('点击统计行起播：队列是全库 3 首（非单曲）且索引对准被点歌曲', async () => {
    // mock 掉 play()：避免 happy-dom 下真实 load() 挂起 fallback 定时器，本用例只验队列
    vi.spyOn(useAudioStore.getState(), 'play').mockImplementation(async () => {})

    const row = container.querySelector('[role="button"][aria-label="播放 Title b"]')
    expect(row, '统计面板应渲染出可点击的歌曲行').not.toBeNull()
    await act(async () => {
      row!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    const qs = useQueueStore.getState()
    // 根因断言：队列必须是全库（3 首）而非 [song] 单曲——单曲队列让顺序模式切歌全灭
    expect(qs.items).toHaveLength(3)
    expect(qs.currentIndex).toBe(1)
    expect(qs.items[qs.currentIndex].song.id).toBe('b')
    expect(useAudioStore.getState().currentSong?.id).toBe('b')
    // 全库队列下 peek 可用：顺序模式 next/prev 均有目标
    expect(qs.peekNext()?.song.id).toBe('c')
    expect(qs.peekPrev()?.song.id).toBe('a')
  })
})
