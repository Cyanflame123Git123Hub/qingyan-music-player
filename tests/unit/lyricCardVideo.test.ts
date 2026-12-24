/**
 * 歌词卡片视频导出（E）纯函数部分
 *
 * 判别力：
 * - 动图仅 1:1 的约束由 UI 承担，这里保证编码选择与金句起点计算正确；
 * - 若起点按「文本首次出现」取，副歌重复时会用到错误的行（时间轴对不上）；
 * - 若 MIME 选择不按优先级，可能选到不支持音频的编码，短视频会丢原声。
 */
import { describe, it, expect } from 'vitest'
import {
  LIVE_PHOTO_DURATION_MS,
  QUOTE_VIDEO_DURATION_MS,
  pickSupportedVideoMime,
  resolveQuoteStartSeconds,
} from '@/utils/lyricCardVideo'
import type { LyricLine } from '@/parsers/LyricParser'

describe('pickSupportedVideoMime', () => {
  it('优先选择带音频的 vp9 编码', () => {
    expect(pickSupportedVideoMime(() => true)).toBe('video/webm;codecs=vp9,opus')
  })

  it('仅支持无音频编码时回落', () => {
    const supported = new Set(['video/webm'])
    expect(pickSupportedVideoMime((m) => supported.has(m))).toBe('video/webm')
  })

  it('全都不支持时返回 null（调用方提示不可用）', () => {
    expect(pickSupportedVideoMime(() => false)).toBeNull()
  })
})

describe('resolveQuoteStartSeconds', () => {
  const lines: LyricLine[] = [
    { time: 0, text: '前奏' },
    { time: 12.345, text: '第一句' },
    { time: 30.5, text: '副歌' },
    { time: 61.02, text: '副歌' },
  ]

  it('按选中的行号取时间（同一句重复时取到正确那次）', () => {
    expect(resolveQuoteStartSeconds(lines, [3])).toBe(61.02)
  })

  it('多个候选行号时取第一个有效值', () => {
    expect(resolveQuoteStartSeconds(lines, [1, 2])).toBe(12.345)
  })

  it('越界或无有效行号时回到 0', () => {
    expect(resolveQuoteStartSeconds(lines, [99])).toBe(0)
    expect(resolveQuoteStartSeconds([], [0])).toBe(0)
  })
})

describe('时长常量', () => {
  it('实况图短、短视频更长（用于 UI 文案与进度）', () => {
    expect(LIVE_PHOTO_DURATION_MS).toBeGreaterThan(0)
    expect(QUOTE_VIDEO_DURATION_MS).toBeGreaterThan(LIVE_PHOTO_DURATION_MS)
  })
})
