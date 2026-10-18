/**
 * inferLyricPath 单元测试
 */

import { describe, it, expect } from 'vitest'
import { inferLyricPath } from '@/utils/inferLyricPath'

describe('inferLyricPath', () => {
  it('should return .lrc path for mp3', () => {
    expect(inferLyricPath('/music/song.mp3')).toBe('/music/song.lrc')
  })

  it('should return .lrc path for flac', () => {
    expect(inferLyricPath('C:\\Music\\track.flac')).toBe('C:\\Music\\track.lrc')
  })

  it('should return undefined for non-audio extension', () => {
    expect(inferLyricPath('/music/song.txt')).toBeUndefined()
  })

  it('should return undefined for null input', () => {
    expect(inferLyricPath(null as any)).toBeUndefined()
  })
})
