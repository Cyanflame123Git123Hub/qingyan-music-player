/**
 * playlistStore 守卫与闭环单测
 *
 * 覆盖：智能歌单写入守卫（addSong/removeSong/moveSong/addSongs 不落库）、
 * updateSmartRule 校验与乐观更新、批量添加、setSortBy 触发重载、播放队列同源序。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { Song } from '@/types'
import type { Playlist } from '@/types/playlist'

const mocks = vi.hoisted(() => ({
  getAll: vi.fn(),
  create: vi.fn(),
  createSmart: vi.fn(),
  updateName: vi.fn(),
  updateRule: vi.fn(),
  addSong: vi.fn(),
  addSongs: vi.fn(),
  removeSong: vi.fn(),
  moveSong: vi.fn(),
  delete: vi.fn(),
  getById: vi.fn(),
}))

vi.mock('@/services/PlaylistService', () => ({
  getPlaylistService: () => mocks,
}))

import { usePlaylistStore } from '@/stores/playlistStore'
import { useLibraryStore } from '@/stores/libraryStore'
import { useAudioStore } from '@/stores/audioStore'
import { useQueueStore } from '@/stores/queueStore'

function makeSong(id: string, over: Partial<Song> = {}): Song {
  return {
    id,
    path: `E:/Music/${id}.mp3`,
    title: `Title ${id}`,
    artist: 'Artist',
    album: 'Album',
    duration: 100,
    addedAt: 1,
    updatedAt: 1,
    ...over,
  } as Song
}

const MANUAL: Playlist = {
  id: 'm1',
  name: '手动',
  songIds: ['a'],
  createdAt: 1,
  updatedAt: 1,
  version: 1,
}

const SMART: Playlist = {
  id: 's1',
  name: '智能',
  songIds: [],
  createdAt: 2,
  updatedAt: 2,
  version: 1,
  rule: { filter: {}, sort: 'title' },
}

describe('playlistStore 闭环', () => {
  beforeEach(() => {
    for (const fn of Object.values(mocks)) fn.mockReset()
    usePlaylistStore.setState({
      playlists: [MANUAL, SMART],
      activeId: null,
      isLoading: false,
      sortBy: 'createdAt',
      createFormVisible: false,
      editingId: null,
      editingName: '',
      lastConflictAt: null,
    })
    const songs = new Map<string, Song>([
      ['a', makeSong('a', { title: 'Bravo' })],
      ['b', makeSong('b', { title: 'Alpha' })],
      ['c', makeSong('c', { title: 'Charlie' })],
    ])
    useLibraryStore.setState({ songs: songs as never })
    useQueueStore.setState({ items: [], currentIndex: 0 })
  })

  it('智能歌单 addSong / removeSong / moveSong 被守卫拦下，不调用服务也不改版本', async () => {
    const song = makeSong('b')
    await usePlaylistStore.getState().addSong('s1', song)
    await usePlaylistStore.getState().removeSong('s1', 'a')
    await usePlaylistStore.getState().moveSong('s1', 'a', 0)

    expect(mocks.addSong).not.toHaveBeenCalled()
    expect(mocks.removeSong).not.toHaveBeenCalled()
    expect(mocks.moveSong).not.toHaveBeenCalled()
    const stored = usePlaylistStore.getState().playlists.find((p) => p.id === 's1')
    expect(stored?.songIds).toEqual([])
    expect(stored?.version).toBe(1)
  })

  it('智能歌单 addSongs 同样被守卫拦下', async () => {
    await usePlaylistStore.getState().addSongs('s1', [makeSong('b')])
    expect(mocks.addSongs).not.toHaveBeenCalled()
  })

  it('手动歌单 addSongs 批量写入（去重）并一次 CAS 持久化', async () => {
    mocks.addSongs.mockResolvedValue({ ...MANUAL, songIds: ['a', 'b', 'c'], version: 2 })
    await usePlaylistStore.getState().addSongs('m1', [makeSong('b'), makeSong('c'), makeSong('b')])

    expect(mocks.addSongs).toHaveBeenCalledWith('m1', ['b', 'c', 'b'], 1)
    const stored = usePlaylistStore.getState().playlists.find((p) => p.id === 'm1')
    expect(stored?.songIds).toEqual(['a', 'b', 'c'])
    expect(stored?.version).toBe(2)
  })

  it('updateSmartRule 校验并持久化规则（CAS），非法规则不调用服务', async () => {
    const nextRule = { filter: { genre: 'pop' }, sort: 'duration' as const, limit: 10 }
    mocks.updateRule.mockImplementation(async (_id: string, rule: typeof nextRule) => ({
      ...SMART,
      rule,
      version: 2,
      updatedAt: 999,
    }))

    await usePlaylistStore.getState().updateSmartRule('s1', nextRule)
    expect(mocks.updateRule).toHaveBeenCalledWith('s1', nextRule, 1)
    expect(usePlaylistStore.getState().playlists.find((p) => p.id === 's1')?.rule).toEqual(nextRule)

    await expect(
      usePlaylistStore.getState().updateSmartRule('s1', {
        filter: { minYear: 2024, maxYear: 2000 },
      }),
    ).rejects.toThrow('年份区间无效')
    expect(mocks.updateRule).toHaveBeenCalledTimes(1)
  })

  it('updateSmartRule 忽略手动歌单', async () => {
    await usePlaylistStore.getState().updateSmartRule('m1', { filter: { genre: 'pop' } })
    expect(mocks.updateRule).not.toHaveBeenCalled()
  })

  it('setSortBy 切换后触发重载（songCount 传入派生计数解析器）', async () => {
    mocks.getAll.mockResolvedValue([SMART, MANUAL])
    await usePlaylistStore.getState().setSortBy('name')
    expect(mocks.getAll).toHaveBeenLastCalledWith('name', undefined)

    await usePlaylistStore.getState().setSortBy('songCount')
    expect(mocks.getAll).toHaveBeenLastCalledWith('songCount', expect.any(Function))
    const resolver = mocks.getAll.mock.calls.at(-1)?.[1] as (p: Playlist) => number
    expect(resolver(MANUAL)).toBe(1)
    expect(resolver(SMART)).toBe(3) // 曲库 3 首，智能歌单空规则命中全曲库
  })

  it('playPlaylist 对智能歌单按规则派生（列表 = 播放队列顺序）', async () => {
    mocks.getAll.mockResolvedValue([SMART, MANUAL])
    const playSpy = vi.fn().mockResolvedValue(undefined)
    useAudioStore.setState({ play: playSpy, setSong: vi.fn() } as never)

    const allSongs = [
      makeSong('a', { title: 'Bravo' }),
      makeSong('b', { title: 'Alpha' }),
      makeSong('c', { title: 'Charlie' }),
    ]
    await usePlaylistStore.getState().playPlaylist('s1', allSongs, 0)

    const queueIds = useQueueStore.getState().items.map((item) => item.song.id)
    expect(queueIds).toEqual(['b', 'a', 'c'])
  })
})
