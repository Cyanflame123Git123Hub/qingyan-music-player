/**
 * artistCenterStore 单元测试
 *
 * 覆盖个人中心的核心判定：
 * - 锁定艺术家增删改（同名去重、空名拒绝、名称不可清空、移除时解绑目录）
 * - 专属目录增删与路径归一（Windows 盘符大小写不敏感、目录前缀边界）
 * - matchLockedDir：目录锁定 + 艺术家名称锁定双重条件
 * - applyLockedArtistToSong：仅改写锁定目录内歌曲的 artist / searchKey，
 *   其它目录歌曲不动（个人中心只汇总锁定艺术家的数据）
 */
import { describe, it, expect, beforeEach } from 'vitest'
import {
  DEFAULT_ARTIST_HOME,
  applyLockedArtistToSong,
  dirContainsPath,
  lockedArtistNameForPath,
  matchLockedDir,
  normalizeFsPath,
  useArtistCenterStore,
} from '@/stores/artistCenterStore'
import type { Song } from '@/types'

function makeSong(overrides: Partial<Song> = {}): Song {
  return {
    id: 'id-1',
    path: 'E:\\Music\\ArtistA\\a.mp3',
    title: 'a',
    artist: 'ArtistA',
    album: 'AlbumA',
    duration: 180,
    addedAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

function reset(): void {
  useArtistCenterStore.setState({
    artists: [],
    dirs: [],
    home: { ...DEFAULT_ARTIST_HOME },
    activeArtistId: null,
  })
}

describe('artistCenterStore / 艺术家', () => {
  beforeEach(reset)

  it('添加艺术家：去空格并默认锁定名称，同时设为当前查看对象', () => {
    const created = useArtistCenterStore.getState().addArtist('  青焰  ')
    expect(created).not.toBeNull()
    expect(created!.name).toBe('青焰')
    expect(created!.locked).toBe(true)
    expect(useArtistCenterStore.getState().activeArtistId).toBe(created!.id)
  })

  it('空名返回 null，同名不重复创建', () => {
    expect(useArtistCenterStore.getState().addArtist('   ')).toBeNull()
    const first = useArtistCenterStore.getState().addArtist('青焰')
    const second = useArtistCenterStore.getState().addArtist('青焰')
    expect(second!.id).toBe(first!.id)
    expect(useArtistCenterStore.getState().artists).toHaveLength(1)
  })

  it('更新名称：空串回落原名；展示名/简介清空后归一为 undefined', () => {
    const a = useArtistCenterStore.getState().addArtist('青焰')!
    useArtistCenterStore.getState().updateArtist(a.id, { name: '  ', displayName: '  ', bio: ' 简介 ' })
    let cur = useArtistCenterStore.getState().artists[0]
    expect(cur.name).toBe('青焰')
    expect(cur.displayName).toBeUndefined()
    expect(cur.bio).toBe('简介')

    useArtistCenterStore.getState().updateArtist(a.id, { displayName: '小焰' })
    cur = useArtistCenterStore.getState().artists[0]
    expect(cur.displayName).toBe('小焰')
  })

  it('移除艺术家：解绑其专属目录并清空当前查看', () => {
    const a = useArtistCenterStore.getState().addArtist('青焰')!
    useArtistCenterStore.getState().addDir('E:\\Music\\Qingyan', a.id)
    useArtistCenterStore.getState().removeArtist(a.id)
    const s = useArtistCenterStore.getState()
    expect(s.artists).toHaveLength(0)
    expect(s.dirs).toHaveLength(0)
    expect(s.activeArtistId).toBeNull()
  })
})

describe('artistCenterStore / 专属目录', () => {
  beforeEach(reset)

  it('同路径重复添加只保留一条，并更新绑定关系', () => {
    const a = useArtistCenterStore.getState().addArtist('A')!
    const b = useArtistCenterStore.getState().addArtist('B')!
    useArtistCenterStore.getState().addDir('E:\\Music\\A', a.id)
    const ok = useArtistCenterStore.getState().addDir('e:/music/a', b.id, false)
    expect(ok).toBe(true)
    const dirs = useArtistCenterStore.getState().dirs
    expect(dirs).toHaveLength(1)
    expect(dirs[0].artistId).toBe(b.id)
    expect(dirs[0].locked).toBe(false)
  })

  it('空路径拒绝添加', () => {
    const a = useArtistCenterStore.getState().addArtist('A')!
    expect(useArtistCenterStore.getState().addDir('   ', a.id)).toBe(false)
    expect(useArtistCenterStore.getState().dirs).toHaveLength(0)
  })

  it('路径归一：Windows 盘符大小写不敏感，目录前缀按分隔符边界匹配', () => {
    expect(normalizeFsPath('E:\\Music\\A')).toBe('e:/music/a')
    expect(dirContainsPath('E:\\Music\\A', 'e:/music/a/b.mp3')).toBe(true)
    // /music 不应匹配 /music2（缺分隔符）
    expect(dirContainsPath('E:\\Music', 'E:\\Music2\\b.mp3')).toBe(false)
  })
})

describe('artistCenterStore / 锁定判定与歌曲改写', () => {
  beforeEach(reset)

  it('目录未锁定 / 艺术家名称未锁定时不命中改写条件', () => {
    const a = useArtistCenterStore.getState().addArtist('青焰')!
    useArtistCenterStore.getState().addDir('E:\\Music\\Qingyan', a.id)
    const dirs = useArtistCenterStore.getState().dirs

    // 命中目录但 requireArtistLock 时还需名称锁定
    expect(matchLockedDir('E:\\Music\\Qingyan\\a.mp3', useArtistCenterStore.getState().artists, dirs)).not.toBeNull()
    useArtistCenterStore.getState().updateArtist(a.id, { locked: false })
    expect(
      matchLockedDir('E:\\Music\\Qingyan\\a.mp3', useArtistCenterStore.getState().artists, useArtistCenterStore.getState().dirs),
    ).toBeNull()
    // 统计汇总只需目录命中（不要求名称锁定）
    expect(
      matchLockedDir('E:\\Music\\Qingyan\\a.mp3', useArtistCenterStore.getState().artists, dirs, false),
    ).not.toBeNull()

    useArtistCenterStore.getState().setDirLocked('E:\\Music\\Qingyan', false)
    expect(
      matchLockedDir('E:\\Music\\Qingyan\\a.mp3', useArtistCenterStore.getState().artists, useArtistCenterStore.getState().dirs, false),
    ).toBeNull()
  })

  it('锁定目录内歌曲改写 artist 并重算 searchKey，其它目录不受影响', () => {
    const a = useArtistCenterStore.getState().addArtist('青焰')!
    useArtistCenterStore.getState().addDir('E:\\Music\\Qingyan', a.id)

    const inside = makeSong({ path: 'E:\\Music\\Qingyan\\a.mp3', artist: 'Unknown', title: 'Song', album: 'Alb' })
    expect(applyLockedArtistToSong(inside)).toBe(true)
    expect(inside.artist).toBe('青焰')
    expect(inside.searchKey).toBe('song 青焰 alb')

    // 已一致时不重复改写
    expect(applyLockedArtistToSong(inside)).toBe(false)

    const outside = makeSong({ path: 'E:\\Music\\Other\\b.mp3', artist: 'Other' })
    expect(applyLockedArtistToSong(outside)).toBe(false)
    expect(outside.artist).toBe('Other')
  })

  it('lockedArtistNameForPath 只返回锁定目录内的艺术家名', () => {
    const a = useArtistCenterStore.getState().addArtist('青焰')!
    useArtistCenterStore.getState().addDir('E:\\Music\\Qingyan', a.id)
    expect(lockedArtistNameForPath('e:/music/qingyan/sub/c.flac')).toBe('青焰')
    expect(lockedArtistNameForPath('E:\\Music\\Other\\c.flac')).toBeNull()
  })
})

describe('artistCenterStore / 主页设置', () => {
  beforeEach(reset)

  it('更新与恢复默认', () => {
    useArtistCenterStore.getState().updateHome({ title: '我的主页', showRecent: false })
    expect(useArtistCenterStore.getState().home.title).toBe('我的主页')
    expect(useArtistCenterStore.getState().home.showRecent).toBe(false)
    useArtistCenterStore.getState().resetHome()
    expect(useArtistCenterStore.getState().home).toEqual(DEFAULT_ARTIST_HOME)
  })
})
