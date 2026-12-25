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
    // generate 输出两位小数毫秒（LRC 标准粒度，如 [00:01.50]），与解析输入同口径
    expect(lrc).toContain('[00:00.00]Hello')
    expect(lrc).toContain('[00:01.50]World')
  })
})


describe('M6 增强 LRC 逐字解析', () => {
  it('解析行内 <mm:ss.xx> 字级时间戳，补全字尾 end', () => {
    const raw = '[ti:逐字]\n[00:01.00]<00:01.00>你<00:01.40>好<00:02.10>呀\n[00:03.00]下一行'
    const parsed = LyricParser.parse(raw)
    expect(parsed.metadata.title).toBe('逐字')
    expect(parsed.timed).toBe('word')
    expect(parsed.plain).toBe(false)
    expect(parsed.lines[0].text).toBe('你好呀')
    expect(parsed.lines[0].words).toEqual([
      { time: 1, end: 1.4, text: '你' },
      { time: 1.4, end: 2.1, text: '好' },
      { time: 2.1, end: 3, text: '呀' },
    ])
    expect(parsed.lines[1].end).toBeUndefined()
  })

  it('兼容行内 [mm:ss.xx] 标签', () => {
    const parsed = LyricParser.parse('[00:00.50][00:00.50]你[00:00.90]好')
    expect(parsed.timed).toBe('word')
    expect(parsed.lines[0].words?.map((w) => w.text)).toEqual(['你', '好'])
  })

  it('乱序 / 缺失时间戳按单调降级：丢弃异常标签、保留歌词文本', () => {
    const parsed = LyricParser.parse('[00:01.00]<00:01.00>你<00:00.50>好<00:00.80>呀')
    expect(parsed.lines[0].text).toBe('你好呀')
    expect(parsed.lines[0].words).toEqual([
      { time: 1, text: '你好呀' },
    ])
  })

  it('旧 LRC / 纯文本行为保持不变', () => {
    const lrc = LyricParser.parse('[00:01.00]第一行\n[00:03.00]第二行')
    expect(lrc.timed).toBe('line')
    expect(lrc.lines[0].words).toBeUndefined()
    const plain = LyricParser.parse('第一行\n第二行')
    expect(plain.timed).toBe('plain')
    expect(plain.plain).toBe(true)
    expect(plain.lines.map((l) => l.text)).toEqual(['第一行', '第二行'])
  })
})

describe('M10 LRC 序列化扩展', () => {
  it('保留元数据与注释行，round-trip 不丢', () => {
    const raw = '[ti:歌名]\n[ar:歌手]\n[al:专辑]\n[by:编辑]\n[offset:500]\n\n[00:01.00]第一行\n[00:02.50]第二行'
    const parsed = LyricParser.parse(raw)
    const out = LyricParser.generate(parsed.lines, { metadata: parsed.metadata, comments: parsed.comments })
    expect(out).toContain('[ti:歌名]')
    expect(out).toContain('[ar:歌手]')
    expect(out).toContain('[al:专辑]')
    expect(out).toContain('[by:编辑]')
    expect(out).toContain('[offset:500]')
    expect(out).toContain('[00:02.50]第二行')
    const again = LyricParser.parse(out)
    expect(again.metadata).toEqual(parsed.metadata)
    expect(again.comments).toEqual(parsed.comments)
    expect(again.lines).toEqual(parsed.lines)
  })

  it('时间戳两位小数，59.999s 不进位出 .1000', () => {
    expect(LyricParser.formatTimestamp(59.999)).toBe('01:00.00')
    expect(LyricParser.formatTimestamp(12.345)).toBe('00:12.35')
    expect(LyricParser.generate([{ time: 12.34, text: '测试' }])).toBe('[00:12.34]测试')
  })

  it('带 words 的行输出增强 LRC 且 M6 可解析', () => {
    const raw = '[00:01.00]<00:01.00>你<00:01.40>好'
    const parsed = LyricParser.parse(raw)
    const out = LyricParser.generate(parsed.lines)
    expect(out).toBe('[00:01.00]<00:01.00>你<00:01.40>好')
    expect(LyricParser.parse(out).lines[0].words).toEqual(parsed.lines[0].words)
  })
})
