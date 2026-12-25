/**
 * 封面图库搜索与三态关联筛选单测（纯函数口径）
 */
import { describe, it, expect } from 'vitest'
import type { CoverFileInfo, Song } from '@/types'
import { deriveGalleryItems, filterSongGroups, type SongGroup } from '@/components/cover-gallery/useGalleryData'

function cover(name: string): CoverFileInfo {
  return { name, path: `E:/covers/${name}`, mtime: 1, size: 100, ext: name.split('.').pop() ?? '' } as CoverFileInfo
}

function song(id: string, title: string, artist = '歌手'): Song {
  return { id, title, artist, path: `E:/music/${id}.mp3` } as Song
}

const songs = [
  song('s1', '夜空中最亮的星', '逃跑计划'),
  song('s2', '晴天', '周杰伦'),
]
const associations = {
  s1: { order: ['夜空中最亮的星.jpg'], primary: '夜空中最亮的星.jpg', updatedAt: 1 },
}
const covers = [
  cover('夜空中最亮的星.jpg'),
  cover('晴天.jpg'),
  cover('未知封面.png'),
]

describe('deriveGalleryItems', () => {
  it('默认已关联仅返回关联索引真值，排除同名推断与未关联', () => {
    const items = deriveGalleryItems(covers, associations, songs, '', 'linked')
    expect(items.map((i) => i.baseName)).toEqual(['夜空中最亮的星'])
    expect(items[0].linkState).toBe('linked')
  })

  it('未关联仅返回既无索引引用也无同名推断的封面', () => {
    const items = deriveGalleryItems(covers, associations, songs, '', 'unlinked')
    expect(items.map((i) => i.baseName)).toEqual(['未知封面'])
    expect(items[0].linkState).toBe('unlinked')
  })

  it('全部包含已关联 / 同名推断 / 未关联三态', () => {
    const items = deriveGalleryItems(covers, associations, songs, '', 'all')
    expect(items.map((i) => i.linkState)).toEqual(['linked', 'inferred', 'unlinked'])
  })

  it('搜索支持封面文件名、关联歌曲名与歌手（大小写不敏感）', () => {
    expect(deriveGalleryItems(covers, associations, songs, '逃跑', 'all').map((i) => i.baseName))
      .toEqual(['夜空中最亮的星'])
    expect(deriveGalleryItems(covers, associations, songs, '晴天', 'all').map((i) => i.baseName))
      .toEqual(['晴天'])
    expect(deriveGalleryItems(covers, associations, songs, 'PNG', 'all').map((i) => i.baseName))
      .toEqual(['未知封面'])
  })
})

describe('filterSongGroups', () => {
  const groups: SongGroup[] = [
    { songId: 's1', song: songs[0], covers: [cover('夜空中最亮的星.jpg')], primary: '夜空中最亮的星.jpg' },
    { songId: 's2', song: songs[1], covers: [cover('晴天.jpg')], primary: '晴天.jpg' },
  ]

  it('未关联态在时间轴恒为空', () => {
    expect(filterSongGroups(groups, '', 'unlinked')).toEqual([])
  })

  it('按歌曲名/歌手/封面名搜索分组', () => {
    expect(filterSongGroups(groups, '周杰伦', 'linked').map((g) => g.songId)).toEqual(['s2'])
    expect(filterSongGroups(groups, '夜空', 'linked').map((g) => g.songId)).toEqual(['s1'])
  })
})
