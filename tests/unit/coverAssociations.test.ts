/**
 * cover-associations 单元测试 —— 封面多图关联增删改查全流程
 *
 * 覆盖：批量添加（一对多 / 去重 / 专有命名）、移除（主封面回落）、设主封面、
 * 重排（遗漏补齐）、冲突检测（单图多歌共享）、歌曲删除级联（孤儿专有副本）、
 * 失效文件清理（prune）、专有副本判定边界。
 */
import { describe, it, expect } from 'vitest'
import {
  emptyIndex,
  isIndexShape,
  isDedicatedCoverFile,
  dedicatedFileName,
  addToSong,
  removeFromSong,
  setPrimary,
  reorderSong,
  cascadeRemoveSongs,
  pruneMissingFiles,
  resolveSongCovers,
  linkExistingToSong,
  findReferencingSongs,
  type CoverAssociationsIndex,
} from '../../src/main/cover-associations'

/** 构造已存在的文件集合 */
const files = (...names: string[]) => new Set(names)

describe('isDedicatedCoverFile（专有副本判定）', () => {
  it('旧单封面命名 {songId}{ext} 命中', () => {
    expect(isDedicatedCoverFile('song-1.png', 'song-1')).toBe(true)
  })
  it('批量命名 {songId}-c{seq}{ext} 命中', () => {
    expect(isDedicatedCoverFile('song-1-c3.jpg', 'song-1')).toBe(true)
  })
  it('无扩展名的纯 songId 命中', () => {
    expect(isDedicatedCoverFile('song-1', 'song-1')).toBe(true)
  })
  it('其他歌曲的专有副本 / 图库独立文件 / 相似前缀不命中', () => {
    expect(isDedicatedCoverFile('song-1.png', 'song-2')).toBe(false)
    expect(isDedicatedCoverFile('gallery-art.png', 'song-1')).toBe(false)
    // 前缀相似但非 -c 序号模式（如 song-10 属于另一首歌）
    expect(isDedicatedCoverFile('song-10.png', 'song-1')).toBe(false)
  })
})

describe('dedicatedFileName（专有命名生成）', () => {
  it('顺序递增并跳过已存在文件', () => {
    const existing = new Set(['song-1-c1.png', 'song-1-c2.png'])
    expect(dedicatedFileName('song-1', '.png', existing)).toBe('song-1-c3.png')
  })
  it('无冲突时从 c1 开始', () => {
    expect(dedicatedFileName('song-1', '.jpg', files('song-1-c1.png'))).toBe('song-1-c1.jpg')
  })
})

describe('addToSong（批量添加）', () => {
  it('一对多：同一歌曲追加多张，primary 取第一张', () => {
    const idx = emptyIndex()
    const r1 = addToSong(idx, 's1', ['a.png'], files())
    expect(r1.added).toEqual(['a.png'])
    expect(r1.index.songs.s1).toEqual({ order: ['a.png'], primary: 'a.png' })
    const r2 = addToSong(r1.index, 's1', ['b.jpg'], files())
    expect(r2.index.songs.s1).toEqual({ order: ['a.png', 'b.jpg'], primary: 'a.png' })
  })

  it('重复添加去重并记入 duplicates', () => {
    const idx = emptyIndex()
    addToSong(idx, 's1', ['a.png'], files())
    const r = addToSong(idx, 's1', ['a.png', 'b.png'], files())
    expect(r.added).toEqual(['b.png'])
    expect(r.duplicates).toEqual(['a.png'])
    expect(r.index.songs.s1.order).toEqual(['a.png', 'b.png'])
  })

  it('冲突检测：文件已关联其他歌曲时记入 sharedWith', () => {
    const idx = emptyIndex()
    addToSong(idx, 's1', ['shared.png'], files())
    const r = addToSong(idx, 's2', ['shared.png'], files())
    expect(r.sharedWith).toEqual([{ file: 'shared.png', songIds: ['s1'] }])
    // 共享允许：两首歌都能解析到该文件
    expect(resolveSongCovers(r.index, 's1', files('shared.png'))).toEqual(['shared.png'])
    expect(resolveSongCovers(r.index, 's2', files('shared.png'))).toEqual(['shared.png'])
  })

  it('既有 primary 仍有效时保持不变', () => {
    const idx = emptyIndex()
    addToSong(idx, 's1', ['a.png', 'b.png'], files())
    setPrimary(idx, 's1', 'b.png')
    const r = addToSong(idx, 's1', ['c.png'], files())
    expect(r.index.songs.s1.primary).toBe('b.png')
  })
})

describe('removeFromSong（移除）', () => {
  it('移除普通封面不影响 primary', () => {
    const idx = emptyIndex()
    addToSong(idx, 's1', ['a.png', 'b.png'], files())
    const r = removeFromSong(idx, 's1', 'b.png')
    expect(r.removed).toBe(true)
    expect(r.index.songs.s1).toEqual({ order: ['a.png'], primary: 'a.png' })
  })

  it('移除主封面时回落为剩余第一张', () => {
    const idx = emptyIndex()
    addToSong(idx, 's1', ['a.png', 'b.png', 'c.png'], files())
    setPrimary(idx, 's1', 'a.png')
    const r = removeFromSong(idx, 's1', 'a.png')
    expect(r.index.songs.s1).toEqual({ order: ['b.png', 'c.png'], primary: 'b.png' })
  })

  it('移除最后一张时移除整条关联', () => {
    const idx = emptyIndex()
    addToSong(idx, 's1', ['a.png'], files())
    const r = removeFromSong(idx, 's1', 'a.png')
    expect(r.removed).toBe(true)
    expect(r.index.songs.s1).toBeUndefined()
  })

  it('移除不存在的关联返回 removed=false', () => {
    const idx = emptyIndex()
    expect(removeFromSong(idx, 's1', 'ghost.png').removed).toBe(false)
  })
})

describe('setPrimary / reorderSong（改）', () => {
  it('setPrimary：合法目标生效，非法目标返回 ok=false', () => {
    const idx = emptyIndex()
    addToSong(idx, 's1', ['a.png', 'b.png'], files())
    expect(setPrimary(idx, 's1', 'b.png').ok).toBe(true)
    expect(idx.songs.s1.primary).toBe('b.png')
    expect(setPrimary(idx, 's1', 'ghost.png').ok).toBe(false)
  })

  it('reorderSong：按传入顺序重排，primary 跟随所在位置', () => {
    const idx = emptyIndex()
    addToSong(idx, 's1', ['a.png', 'b.png', 'c.png'], files())
    const r = reorderSong(idx, 's1', ['c.png', 'a.png', 'b.png'])
    expect(r.index.songs.s1.order).toEqual(['c.png', 'a.png', 'b.png'])
    expect(r.index.songs.s1.primary).toBe('a.png')
  })

  it('reorderSong：遗漏的已关联文件自动补到尾部（不丢失）', () => {
    const idx = emptyIndex()
    addToSong(idx, 's1', ['a.png', 'b.png', 'c.png'], files())
    const r = reorderSong(idx, 's1', ['c.png'])
    expect(r.index.songs.s1.order).toEqual(['c.png', 'a.png', 'b.png'])
  })

  it('reorderSong：未知歌曲 / 全部未知文件返回 ok=false', () => {
    const idx = emptyIndex()
    addToSong(idx, 's1', ['a.png'], files())
    expect(reorderSong(idx, 'ghost', ['a.png']).ok).toBe(false)
    expect(reorderSong(idx, 's1', ['unknown.png']).ok).toBe(false)
  })
})

describe('cascadeRemoveSongs（歌曲删除级联）', () => {
  it('移除关联并回收零引用的专有副本', () => {
    let idx: CoverAssociationsIndex = emptyIndex()
    addToSong(idx, 's1', ['s1.png', 's1-c1.jpg'], files())
    const r = cascadeRemoveSongs(idx, ['s1'])
    expect(r.index.songs.s1).toBeUndefined()
    expect(r.orphanedFiles.sort()).toEqual(['s1-c1.jpg', 's1.png'])
  })

  it('被其他歌曲引用的共享文件不回收', () => {
    let idx: CoverAssociationsIndex = emptyIndex()
    // s2 的专有副本被 s1（批量添加共享名场景）同时引用
    addToSong(idx, 's1', ['shared.png'], files())
    addToSong(idx, 's2', ['s2.png', 'shared.png'], files())
    const r = cascadeRemoveSongs(idx, ['s2'])
    // s2.png 专有且零引用 → 回收；shared.png 仍被 s1 引用 → 保留
    expect(r.orphanedFiles).toEqual(['s2.png'])
    expect(r.index.songs.s1).toBeDefined()
  })

  it('图库直传的独立命名文件不作为专有副本回收', () => {
    const idx = emptyIndex()
    addToSong(idx, 's1', ['gallery-art.png'], files())
    const r = cascadeRemoveSongs(idx, ['s1'])
    expect(r.orphanedFiles).toEqual([])
    expect(r.index.songs.s1).toBeUndefined()
  })

  it('批量级联多首歌曲', () => {
    let idx: CoverAssociationsIndex = emptyIndex()
    addToSong(idx, 's1', ['s1.png'], files())
    addToSong(idx, 's2', ['s2-c1.png'], files())
    const r = cascadeRemoveSongs(idx, ['s1', 's2'])
    expect(r.orphanedFiles.sort()).toEqual(['s1.png', 's2-c1.png'])
    expect(Object.keys(r.index.songs)).toHaveLength(0)
  })
})

describe('pruneMissingFiles（失效文件清理）', () => {
  it('剔除缺失文件并回落主封面', () => {
    const idx = emptyIndex()
    addToSong(idx, 's1', ['a.png', 'b.png', 'c.png'], files())
    setPrimary(idx, 's1', 'a.png')
    const r = pruneMissingFiles(idx, files('b.png', 'c.png'))
    expect(r.pruned).toEqual(['a.png'])
    expect(r.index.songs.s1).toEqual({ order: ['b.png', 'c.png'], primary: 'b.png' })
  })

  it('全部缺失时移除整条关联', () => {
    const idx = emptyIndex()
    addToSong(idx, 's1', ['a.png'], files())
    const r = pruneMissingFiles(idx, files())
    expect(r.pruned).toEqual(['a.png'])
    expect(r.index.songs.s1).toBeUndefined()
  })

  it('无缺失时不改动索引', () => {
    const idx = emptyIndex()
    addToSong(idx, 's1', ['a.png'], files('a.png'))
    const before = JSON.stringify(idx)
    const r = pruneMissingFiles(idx, files('a.png'))
    expect(r.pruned).toEqual([])
    expect(JSON.stringify(r.index)).toBe(before)
  })
})

describe('resolveSongCovers（查询）与 isIndexShape（载入防线）', () => {
  it('resolveSongCovers：按 order 序返回存在文件', () => {
    const idx = emptyIndex()
    addToSong(idx, 's1', ['b.png', 'a.png'], files())
    expect(resolveSongCovers(idx, 's1', files('a.png', 'b.png'))).toEqual(['b.png', 'a.png'])
    // 磁盘缺失的被过滤
    expect(resolveSongCovers(idx, 's1', files('b.png'))).toEqual(['b.png'])
    expect(resolveSongCovers(idx, 'ghost', files('a.png'))).toEqual([])
  })

  it('isIndexShape：合法索引通过，畸形数据拒绝', () => {
    const good = emptyIndex()
    addToSong(good, 's1', ['a.png'], files())
    expect(isIndexShape(good)).toBe(true)
    expect(isIndexShape(null)).toBe(false)
    expect(isIndexShape({ version: 2, songs: {} })).toBe(false)
    expect(isIndexShape({ version: 1, songs: { s1: { order: 'not-array', primary: '' } } })).toBe(false)
    expect(isIndexShape({ version: 1, songs: { s1: { order: [42], primary: '' } } })).toBe(false)
  })
})

describe('linkExistingToSong（图库 → 歌曲，共享引用不复制）', () => {
  it('关联图库已有文件：登记成功并自动设为主封面', () => {
    const idx = emptyIndex()
    const r = linkExistingToSong(idx, 's1', ['gallery-a.png', 'gallery-b.jpg'], files('gallery-a.png', 'gallery-b.jpg'))
    expect(r.added).toEqual(['gallery-a.png', 'gallery-b.jpg'])
    expect(r.missing).toEqual([])
    expect(r.index.songs.s1).toEqual({ order: ['gallery-a.png', 'gallery-b.jpg'], primary: 'gallery-a.png' })
  })

  it('磁盘不存在的文件名记入 missing 且不登记', () => {
    const idx = emptyIndex()
    const r = linkExistingToSong(idx, 's1', ['gone.png', 'ok.png'], files('ok.png'))
    expect(r.added).toEqual(['ok.png'])
    expect(r.missing).toEqual(['gone.png'])
    expect(r.index.songs.s1).toEqual({ order: ['ok.png'], primary: 'ok.png' })
  })

  it('重复关联同一文件记入 duplicates，主封面保持不变', () => {
    const idx = emptyIndex()
    linkExistingToSong(idx, 's1', ['a.png'], files('a.png'))
    setPrimary(idx, 's1', 'a.png')
    const r = linkExistingToSong(idx, 's1', ['a.png', 'b.png'], files('a.png', 'b.png'))
    expect(r.duplicates).toEqual(['a.png'])
    expect(r.added).toEqual(['b.png'])
    expect(r.index.songs.s1).toEqual({ order: ['a.png', 'b.png'], primary: 'a.png' })
  })

  it('同一文件关联到多首歌曲时上报共享引用（文件只登记一次，不复制）', () => {
    const idx = emptyIndex()
    linkExistingToSong(idx, 's1', ['shared.png'], files('shared.png'))
    const r = linkExistingToSong(idx, 's2', ['shared.png'], files('shared.png'))
    expect(r.added).toEqual(['shared.png'])
    expect(r.sharedWith).toEqual([{ file: 'shared.png', songIds: ['s1'] }])
    expect(findReferencingSongs(r.index, 'shared.png')).toEqual(['s1', 's2'])
  })
})
