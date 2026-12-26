/**
 * 封面图库删除差量更新与直达详情目标解析单测
 */
import { describe, it, expect } from 'vitest'
import type { CoverFileInfo, Song } from '@/types'
import { applyCoverDeletedLocally, mergeCoverDeleteDeltas } from '@/utils/galleryDelta'
import { resolveDetailTargets } from '@/utils/galleryDetailTargets'
import { deriveGalleryItems } from '@/components/cover-gallery/useGalleryData'

function cover(name: string): CoverFileInfo {
  return { name, path: `E:/covers/${name}`, mtime: 1, size: 100, ext: name.split('.').pop() ?? '' } as CoverFileInfo
}
function song(id: string, title: string, artist = '歌手'): Song {
  return { id, title, artist, path: `E:/music/${id}.mp3` } as Song
}

const s1 = song('s1', '夜空中最亮的星', '逃跑计划')
const s2 = song('s2', '晴天', '周杰伦')
const main = cover('夜空中最亮的星.jpg')
const alt = cover('夜空中最亮的星-alt.jpg')
const covers = [main, alt, cover('未知.png')]
const associations = {
  s1: { order: [main.name, alt.name], primary: main.name, updatedAt: 1 },
  s2: { order: [main.name], primary: main.name, updatedAt: 1 },
}

describe('applyCoverDeletedLocally', () => {
  it('移除封面文件与全部引用，主封面失效时回落到剩余首个', () => {
    const delta = applyCoverDeletedLocally(covers, associations, main.path)
    expect(delta.covers.map((c) => c.name)).toEqual([alt.name, '未知.png'])
    expect(delta.associations.s1.order).toEqual([alt.name])
    expect(delta.associations.s1.primary).toBe(alt.name)
    expect(delta.associations.s2.order).toEqual([])
    expect(delta.associations.s2.primary).toBe('')
    expect(delta.affectedSongIds).toEqual(['s1', 's2'])
    expect(associations.s1.primary).toBe(main.name) // 不修改原对象
  })

  it('删除非主封面时保留 primary 并仅剔除该引用', () => {
    const delta = applyCoverDeletedLocally(covers, associations, alt.path)
    expect(delta.associations.s1.order).toEqual([main.name])
    expect(delta.associations.s1.primary).toBe(main.name)
    expect(delta.affectedSongIds).toEqual([])
  })

  it('连续删除可合并为一次差量', () => {
    const delta = mergeCoverDeleteDeltas(covers, associations, [main.path, alt.path])
    expect(delta.covers.map((c) => c.name)).toEqual(['未知.png'])
    expect(delta.associations.s1.primary).toBe('')
    expect(delta.affectedSongIds.sort()).toEqual(['s1', 's2'])
  })
})

describe('resolveDetailTargets', () => {
  const songs = [s1, s2]

  it('单引用直跳目标歌曲', () => {
    const items = deriveGalleryItems([alt], { s1: { order: [alt.name], primary: alt.name, updatedAt: 1 } }, songs, '', 'linked')
    expect(resolveDetailTargets(items[0], songs)).toEqual({ kind: 'single', songs: [s1] })
  })

  it('多引用返回候选列表', () => {
    const items = deriveGalleryItems([main], associations, songs, '', 'linked')
    expect(resolveDetailTargets(items[0], songs)).toEqual({ kind: 'multiple', songs: [s1, s2] })
  })

  it('同名推断需确认而非冒充真关联', () => {
    const items = deriveGalleryItems([cover('晴天.jpg')], {}, songs, '', 'all')
    expect(items[0].linkState).toBe('inferred')
    expect(resolveDetailTargets(items[0], songs)).toEqual({ kind: 'inferred', songs: [s2] })
  })

  it('未关联无详情目标', () => {
    const items = deriveGalleryItems([cover('未知.png')], {}, songs, '', 'all')
    expect(resolveDetailTargets(items[0], songs)).toEqual({ kind: 'none', songs: [] })
  })
})
