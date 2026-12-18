/**
 * inferCoverPath 单元测试
 */

import { describe, it, expect } from 'vitest'
import {
  inferCoverCandidates,
  firstExistingCover,
  COVER_CANDIDATE_EXTS,
} from '@/utils/inferCoverPath'

describe('inferCoverCandidates', () => {
  it('mp3 生成按扩展名优先级排列的同名图片候选（jpg 在最前）', () => {
    const c = inferCoverCandidates('/music/01 - Artist - Title.mp3')
    expect(c[0]).toBe('/music/01 - Artist - Title.jpg')
    expect(c[c.length - 1]).toBe('/music/01 - Artist - Title.avif')
    expect(c).toHaveLength(COVER_CANDIDATE_EXTS.length)
  })

  it('flac 同样按 base 名生成候选（Windows 反斜杠路径不破坏 base）', () => {
    const c = inferCoverCandidates('C:\\Music\\track.flac')
    expect(c[0]).toBe('C:\\Music\\track.jpg')
  })

  it('非音频扩展名返回空数组', () => {
    expect(inferCoverCandidates('/music/song.txt')).toEqual([])
  })

  it('空 / 非字符串输入返回空数组', () => {
    expect(inferCoverCandidates('')).toEqual([])
    expect(inferCoverCandidates(null as unknown as string)).toEqual([])
  })
})

describe('firstExistingCover', () => {
  it('取第一个真实存在的候选（按扩展名优先级）', () => {
    const existing = new Set(['/m/a.jpg', '/m/a.png'])
    const found = firstExistingCover('/m/a.mp3', (p) => existing.has(p))
    // jpg 优先级高于 png，命中 jpg
    expect(found).toBe('/m/a.jpg')
  })

  it('高优先级不存在时落到次优先级的存在项', () => {
    const existing = new Set(['/m/a.png'])
    const found = firstExistingCover('/m/a.mp3', (p) => existing.has(p))
    expect(found).toBe('/m/a.png')
  })

  it('全部候选都不存在时返回 undefined', () => {
    const found = firstExistingCover('/m/a.mp3', () => false)
    expect(found).toBeUndefined()
  })

  it('非音频路径无候选，直接 undefined', () => {
    expect(firstExistingCover('/m/a.txt', () => true)).toBeUndefined()
  })
})
