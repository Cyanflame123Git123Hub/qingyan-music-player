/**
 * LyricParser 单元测试
 */

import { describe, it, expect } from 'vitest'
import { LyricParser } from '@/parsers/LyricParser'

const SAMPLE_LRC = `
[ti:测试歌曲]
[ar:测试艺术家]
[al:测试专辑]
[by:编辑器]

[00:00.00]第一行歌词
[00:01.50]第二行歌词
[00:03.00]第三行歌词
[00:05.00]
`.trim()

describe('LyricParser', () => {
  it('should parse LRC metadata', () => {
    const { metadata } = LyricParser.parse(SAMPLE_LRC)
    expect(metadata.title).toBe('测试歌曲')
    expect(metadata.artist).toBe('测试艺术家')
    expect(metadata.album).toBe('测试专辑')
    expect(metadata.by).toBe('编辑器')
  })

  it('should parse lyric lines with time', () => {
    const { lines } = LyricParser.parse(SAMPLE_LRC)
    expect(lines).toHaveLength(3)
    expect(lines[0].time).toBe(0)
    expect(lines[0].text).toBe('第一行歌词')
    expect(lines[1].time).toBe(1.5)
    expect(lines[2].time).toBe(3)
  })

  it('should return null for time before any lyric', () => {
    const { lines } = LyricParser.parse(SAMPLE_LRC)
    expect(LyricParser.getCurrentLyric(lines, -1)).toBeNull()
  })

  it('should find correct lyric at given time', () => {
    const { lines } = LyricParser.parse(SAMPLE_LRC)
    expect(LyricParser.getCurrentLyric(lines, 0.5)?.text).toBe('第一行歌词')
    expect(LyricParser.getCurrentLyric(lines, 1.5)?.text).toBe('第二行歌词')
    expect(LyricParser.getCurrentLyric(lines, 4)?.text).toBe('第三行歌词')
  })

  it('should generate LRC from lines', () => {
    const lines = [
      { time: 0, text: 'Hello' },
      { time: 1.5, text: 'World' },
    ]
    const lrc = LyricParser.generate(lines)
    expect(lrc).toContain('[00:00.000]Hello')
    expect(lrc).toContain('[00:01.500]World')
  })
})
