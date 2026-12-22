/**
 * 歌曲全量标签分析测试
 *
 * 覆盖 ID3v2 全字段 / 自定义标签 / 数字流派、ID3v1 尾部标签、
 * 分段读取 analyzeSongAudio 与降级/错误路径。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  parseAudioHeaderDetailed,
  parseAudioTailDetailed,
  decodeId3Genre,
} from '@/parsers/Id3Parser'
import { analyzeSongAudio, formatBytes, formatDuration } from '@/utils/audioAnalysis'
import type { Song } from '@/types'

function makeId3v23(tags: Record<string, string>): Uint8Array {
  const frames: number[] = []
  for (const [frameId, value] of Object.entries(tags)) {
    const textBytes = Array.from(new TextEncoder().encode(value + '\0'))
    const frameSize = 1 + textBytes.length
    frames.push(
      frameId.charCodeAt(0), frameId.charCodeAt(1), frameId.charCodeAt(2), frameId.charCodeAt(3),
      0, 0, 0, frameSize, 0, 0, 3, ...textBytes,
    )
  }
  const tagSize = frames.length
  const syncSafe = [
    (tagSize >> 21) & 0x7f, (tagSize >> 14) & 0x7f,
    (tagSize >> 7) & 0x7f, tagSize & 0x7f,
  ]
  return new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, ...syncSafe, ...frames])
}

function makeId3v1(fields: {
  title: string; artist: string; album: string; year: string; comment: string; track?: number; genre: number
}): Uint8Array {
  const buf = new Uint8Array(128)
  const ascii = (s: string, off: number, len: number) => {
    for (let i = 0; i < Math.min(s.length, len); i++) buf[off + i] = s.charCodeAt(i) & 0xff
  }
  buf.set([0x54, 0x41, 0x47], 0) // "TAG"
  ascii(fields.title, 3, 30)
  ascii(fields.artist, 33, 30)
  ascii(fields.album, 63, 30)
  ascii(fields.year, 93, 4)
  if (fields.track !== undefined) {
    ascii(fields.comment, 97, 28)
    buf[125] = 0
    buf[126] = fields.track
  } else {
    ascii(fields.comment, 97, 30)
  }
  buf[127] = fields.genre
  return buf
}

const sampleSong: Song = {
  id: 'song-1',
  path: '/music/a.mp3',
  title: '旧标题',
  artist: '旧歌手',
  album: '旧专辑',
  duration: 210,
  bitrate: 320000,
  sampleRate: 44100,
  addedAt: 1700000000000,
  updatedAt: 1700000000000,
}

describe('全量标签解析', () => {
  it('decodeId3Genre 把数字流派转为流派名', () => {
    expect(decodeId3Genre('(17)')).toBe('Rock')
    expect(decodeId3Genre('12')).toBe('Other')
    expect(decodeId3Genre('华语流行')).toBe('华语流行')
  })

  it('ID3v2 提取全部常见字段并保留自定义标签与来源', () => {
    const data = makeId3v23({
      TIT2: '夜曲',
      TPE1: '周杰伦',
      TALB: '十一月的萧邦',
      TCON: '(17)',
      TYER: '2005',
      TCOM: '周杰伦',
      TBPM: '92',
      TCOP: '© 2005 Alfa Music',
      TXXX: 'Mood\0 melancholy',
    })
    const res = parseAudioHeaderDetailed(data, '/music/a.mp3')
    expect(res.fields.title).toBe('夜曲')
    expect(res.fields.artist).toBe('周杰伦')
    expect(res.fields.album).toBe('十一月的萧邦')
    expect(res.fields.genre).toBe('Rock')
    expect(res.fields.year).toBe(2005)
    expect(res.fields.composer).toBe('周杰伦')
    expect(res.fields.bpm).toBe(92)
    expect(res.fields.copyright).toBe('© 2005 Alfa Music')
    expect(res.fields['user:Mood']).toBe('melancholy')
    expect(res.entries.every((e) => e.source === 'ID3v2')).toBe(true)
    expect(res.entries.length).toBeGreaterThanOrEqual(9)
    expect(res.format).toContain('MP3')
  })

  it('ID3v1 尾部解析标题/艺术家/专辑/年份/曲目/数字流派', () => {
    const tail = makeId3v1({
      title: 'TailSong', artist: 'TailArtist', album: 'TailAlbum',
      year: '1998', comment: 'nice', track: 7, genre: 0,
    })
    const res = parseAudioTailDetailed(tail)
    expect(res.fields.title).toBe('TailSong')
    expect(res.fields.artist).toBe('TailArtist')
    expect(res.fields.album).toBe('TailAlbum')
    expect(res.fields.year).toBe(1998)
    expect(res.fields.comment).toBe('nice')
    expect(res.fields.track).toBe(7)
    expect(res.fields.genre).toBe('Blues')
    expect(res.entries.every((e) => e.source === 'ID3v1')).toBe(true)
  })
})

describe('analyzeSongAudio 分段分析', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { electronAPI: {} })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('优先使用 readAudioTagRegions 合并头尾标签与技术信息', async () => {
    const head = makeId3v23({ TIT2: '晴天', TPE1: '周杰伦' })
    const tail = makeId3v1({
      title: 'Qing Tian', artist: 'Jay Chou', album: 'Yeh Hui Mei',
      year: '2003', comment: 'classic', track: 1, genre: 14,
    })
    const readAudioTagRegions = vi.fn(async () => ({
      head: head.buffer.slice(head.byteOffset, head.byteOffset + head.byteLength),
      tail: tail.buffer.slice(tail.byteOffset, tail.byteOffset + tail.byteLength),
      size: 4_500_000,
      mtimeMs: 1700000000000,
    }))
    ;(window as any).electronAPI.readAudioTagRegions = readAudioTagRegions

    const result = await analyzeSongAudio(sampleSong)
    expect(readAudioTagRegions).toHaveBeenCalledWith('/music/a.mp3')
    expect(result.fields.title).toBe('晴天')
    expect(result.fields.album).toBe('Yeh Hui Mei') // 来自尾部 ID3v1 补足
    expect(result.fields.year).toBe(2003)
    expect(result.tags.some((t) => t.source === 'ID3v1')).toBe(true)
    expect(result.technical.some((t) => t.label === '文件大小' && t.value.includes('MB'))).toBe(true)
    expect(result.error).toBeUndefined()
  })

  it('无分段 IPC 时降级到 readAudioHeader(16KB)', async () => {
    const head = makeId3v23({ TIT2: '降级标题' })
    const readAudioHeader = vi.fn(async () => head.buffer.slice(head.byteOffset, head.byteOffset + head.byteLength))
    ;(window as any).electronAPI.readAudioHeader = readAudioHeader
    const result = await analyzeSongAudio(sampleSong)
    expect(readAudioHeader).toHaveBeenCalledWith('/music/a.mp3', 16384)
    expect(result.fields.title).toBe('降级标题')
    expect(result.method).toContain('降级')
  })

  it('读取不到任何字节时返回可读错误而非抛异常', async () => {
    ;(window as any).electronAPI.readAudioTagRegions = vi.fn(async () => null)
    ;(window as any).electronAPI.readAudioHeader = vi.fn(async () => null)
    const result = await analyzeSongAudio(sampleSong)
    expect(result.error).toContain('无法读取')
    expect(result.tags).toEqual([])
  })

  it('格式化工具处理空值', () => {
    expect(formatBytes(0)).toBe('—')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatDuration(0)).toBe('--:--')
    expect(formatDuration(125)).toBe('2:05')
  })
})
