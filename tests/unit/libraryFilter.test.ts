/**
 * libraryFilter 文件夹维度测试
 *
 * 覆盖新增的「按音乐文件夹筛选」：
 * - 路径前缀边界（/music 不匹配 /music2）
 * - Windows 盘符大小写与反斜杠归一
 * - 未归属任何文件夹的「其他导入」桶
 * - 筛选计数（isFilterActive / activeFilterCount）
 * - deriveFolderOptions 归组计数（嵌套文件夹不重复计数）
 */

import { describe, it, expect } from 'vitest'
import type { Song } from '@/types'
import {
  EMPTY_FILTER,
  OTHER_FOLDER,
  activeFilterCount,
  deriveFolderOptions,
  filterSongs,
  isFilterActive,
} from '@/utils/libraryFilter'

function song(path: string, extra: Partial<Song> = {}): Song {
  return {
    id: path,
    path,
    title: path,
    artist: 'Artist',
    album: 'Album',
    duration: 100,
    addedAt: 0,
    updatedAt: 0,
    ...extra,
  }
}

describe('libraryFilter 文件夹维度', () => {
  it('按文件夹前缀筛选：/music 不会误匹配 /music2', () => {
    const songs = [
      song('/music/a.mp3'),
      song('/music/sub/b.mp3'),
      song('/music2/c.mp3'),
    ]
    const out = filterSongs(songs, { folder: '/music' })
    expect(out.map((s) => s.path)).toEqual(['/music/a.mp3', '/music/sub/b.mp3'])
  })

  it('Windows 路径：盘符大小写与反斜杠归一后仍能匹配', () => {
    const songs = [
      song('E:\\Music\\a.mp3'),
      song('e:\\music\\sub\\b.flac'),
      song('E:\\Other\\c.mp3'),
    ]
    const out = filterSongs(songs, { folder: 'e:/music' })
    expect(out.map((s) => s.path)).toEqual(['E:\\Music\\a.mp3', 'e:\\music\\sub\\b.flac'])
  })

  it('「其他导入」桶只保留不在任何配置文件夹内的歌曲', () => {
    const songs = [song('/lib/a.mp3'), song('/import/b.mp3'), song('D:\\外部\\c.mp3')]
    const out = filterSongs(songs, { folder: OTHER_FOLDER }, ['/lib'])
    expect(out.map((s) => s.path)).toEqual(['/import/b.mp3', 'D:\\外部\\c.mp3'])
  })

  it('文件夹参与筛选激活判断与计数', () => {
    expect(isFilterActive(EMPTY_FILTER)).toBe(false)
    expect(isFilterActive({ folder: '/music' })).toBe(true)
    expect(activeFilterCount({ folder: '/music' })).toBe(1)
    expect(activeFilterCount({ folder: '/music', artist: 'A' })).toBe(2)
  })

  it('文件夹与其它维度是 AND 关系', () => {
    const songs = [
      song('/music/a.mp3', { artist: 'Adele' }),
      song('/music/b.mp3', { artist: 'Bob' }),
      song('/other/c.mp3', { artist: 'Adele' }),
    ]
    const out = filterSongs(songs, { folder: '/music', artist: 'adele' })
    expect(out.map((s) => s.path)).toEqual(['/music/a.mp3'])
  })

  it('deriveFolderOptions 按配置顺序统计计数，未归属归「其他导入」', () => {
    const songs = [
      song('/m1/a.mp3'),
      song('/m1/sub/b.mp3'),
      song('/m2/c.mp3'),
      song('/import/d.mp3'),
    ]
    const options = deriveFolderOptions(songs, ['/m2', '/m1'])
    expect(options).toEqual([
      { folder: '/m2', label: '/m2', count: 1 },
      { folder: '/m1', label: '/m1', count: 2 },
      { folder: OTHER_FOLDER, label: '其他导入', count: 1 },
    ])
  })

  it('嵌套文件夹按先出现者归属，不重复计数', () => {
    const songs = [song('/music/a.mp3'), song('/music/sub/b.mp3')]
    const options = deriveFolderOptions(songs, ['/music/sub', '/music'])
    expect(options).toEqual([
      { folder: '/music/sub', label: '/music/sub', count: 1 },
      { folder: '/music', label: '/music', count: 1 },
    ])
  })

  it('没有歌曲的文件夹不出现在选项里', () => {
    const options = deriveFolderOptions([song('/a/x.mp3')], ['/a', '/empty'])
    expect(options.map((o) => o.folder)).toEqual(['/a'])
  })
})
