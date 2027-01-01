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
  estimateDurationFromHeader,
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
    ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI.readAudioTagRegions =
      readAudioTagRegions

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
    ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI.readAudioHeader =
      readAudioHeader
    const result = await analyzeSongAudio(sampleSong)
    expect(readAudioHeader).toHaveBeenCalledWith('/music/a.mp3', 16384)
    expect(result.fields.title).toBe('降级标题')
    expect(result.method).toContain('降级')
  })

  it('读取不到任何字节时返回可读错误而非抛异常', async () => {
    const stubApi = window as unknown as { electronAPI: Record<string, unknown> }
    stubApi.electronAPI.readAudioTagRegions = vi.fn(async () => null)
    stubApi.electronAPI.readAudioHeader = vi.fn(async () => null)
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

// ---------------------------------------------------------------------------
// 标签读取健壮性回归：大封面截断 / MP4 ilst 解码 / moov 后置 / 64 位 box / 尾部 ID3v2
// ---------------------------------------------------------------------------

function cat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let pos = 0
  for (const p of parts) {
    out.set(p, pos)
    pos += p.length
  }
  return out
}

/** 构造一个 MP4 box：size(4, BE) + type(4) + payload */
function atom(type: string, payload: Uint8Array): Uint8Array {
  const size = 8 + payload.length
  const head = new Uint8Array(8)
  head[0] = (size >>> 24) & 0xff
  head[1] = (size >>> 16) & 0xff
  head[2] = (size >>> 8) & 0xff
  head[3] = size & 0xff
  for (let i = 0; i < 4; i++) head[4 + i] = type.charCodeAt(i) & 0xff
  return cat(head, payload)
}

/** 构造一个 64 位 largesize 的 box（size 字段为 1，实测含头总长度写在 offset+8） */
function atom64(type: string, payload: Uint8Array): Uint8Array {
  const total = 16 + payload.length
  const head = new Uint8Array(16)
  head[3] = 1
  for (let i = 0; i < 4; i++) head[4 + i] = type.charCodeAt(i) & 0xff
  head[8] = 0
  head[9] = 0
  head[10] = 0
  head[11] = 0
  head[12] = (total >>> 24) & 0xff
  head[13] = (total >>> 16) & 0xff
  head[14] = (total >>> 8) & 0xff
  head[15] = total & 0xff
  return cat(head, payload)
}

/** 标准 ilst 标签子 atom：type 原子包裹 data 原子（version/flags + 类型 + UTF-8 文本） */
function mp4TagAtom(type: string, text: string): Uint8Array {
  const data = atom('data', cat(Uint8Array.from([0, 0, 0, 1]), new TextEncoder().encode(text)))
  return atom(type, data)
}

/** 标准 moov → udta → meta → ilst 结构 */
function mp4Moov(tags: Record<string, string>): Uint8Array {
  const ilst = atom('ilst', cat(...Object.entries(tags).map(([type, text]) => mp4TagAtom(type, text))))
  const meta = atom('meta', cat(Uint8Array.from([0, 0, 0, 0]), ilst))
  return atom('moov', atom('udta', meta))
}

describe('标签读取健壮性回归', () => {
  it('ID3v2 标签体超过 16KB 被截断时，前部文本帧仍能解析', () => {
    // 文本帧在前、超大 APIC 封面帧在后；完整标签体 > 16KB
    const base = makeId3v23({ TIT2: '截断标题', TPE1: '截断歌手', TALB: '截断专辑' })
    const coverSize = 40_000
    const apic = new Uint8Array(10 + coverSize)
    apic.set([0x41, 0x50, 0x49, 0x43], 0) // "APIC"
    apic[6] = (coverSize >>> 8) & 0xff
    apic[7] = coverSize & 0xff
    const frames = cat(base.subarray(10), apic)
    const header = base.slice(0, 10)
    const tagSize = frames.length
    header[6] = (tagSize >>> 21) & 0x7f
    header[7] = (tagSize >>> 14) & 0x7f
    header[8] = (tagSize >>> 7) & 0x7f
    header[9] = tagSize & 0x7f
    const full = cat(header, frames)
    expect(full.length).toBeGreaterThan(16384)

    // 截断到旧上限 16KB：旧实现因 10 + tagSize > data.length 整包放弃
    const truncated = full.slice(0, 16384)
    const res = parseAudioHeaderDetailed(truncated, '/music/a.mp3')
    expect(res.fields.title).toBe('截断标题')
    expect(res.fields.artist).toBe('截断歌手')
    expect(res.fields.album).toBe('截断专辑')

    // 完整读取时同样正常
    const ok = parseAudioHeaderDetailed(full, '/music/a.mp3')
    expect(ok.fields.title).toBe('截断标题')
  })

  it('M4A 标准 ilst 结构解出真实标签（不得退化为字面量 data）', () => {
    const data = cat(atom('ftyp', cat(new Uint8Array(4))), mp4Moov({ '\xa9nam': '七里香', '\xa9ART': '周杰伦' }))
    const res = parseAudioHeaderDetailed(data, '/music/a.m4a')
    expect(res.fields.title).toBe('七里香')
    expect(res.fields.artist).toBe('周杰伦')
  })

  it('moov 后置的 M4A 能从尾部窗口解析出标签', () => {
    const padding = new Uint8Array(512)
    const tail = cat(padding, mp4Moov({ '\xa9nam': '尾置标题', '\xa9alb': '尾置专辑' }))
    const res = parseAudioTailDetailed(tail)
    expect(res.fields.title).toBe('尾置标题')
    expect(res.fields.album).toBe('尾置专辑')
  })

  it('64 位 largesize 的 mdat 不会破坏后续 moov 解析', () => {
    const data = cat(
      atom('ftyp', cat(new Uint8Array(4))),
      atom64('mdat', new Uint8Array(32)),
      mp4Moov({ '\xa9nam': '大文件标题' }),
    )
    const res = parseAudioHeaderDetailed(data, '/music/a.m4a')
    expect(res.fields.title).toBe('大文件标题')
  })

  it('analyzeSongAudio 对尾部 ID3v2（DSF）开启魔数回溯，详情页与扫描同口径', async () => {
    vi.stubGlobal('window', { electronAPI: {} })
    try {
      const head = new Uint8Array(64)
      head.set([0x44, 0x53, 0x44, 0x20], 0) // "DSD "
      const id3 = makeId3v23({ TIT2: '尾部标题', TPE1: '尾部歌手' })
      const tail = cat(new Uint8Array(64), id3)
      ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI.readAudioTagRegions =
        vi.fn(async () => ({
          head: head.buffer.slice(head.byteOffset, head.byteOffset + head.byteLength),
          tail: tail.buffer.slice(tail.byteOffset, tail.byteOffset + tail.byteLength),
          size: 1_000_000,
          mtimeMs: 1700000000000,
        }))
      const result = await analyzeSongAudio({ ...sampleSong, path: '/music/a.dsf' })
      expect(result.fields.title).toBe('尾部标题')
      expect(result.fields.artist).toBe('尾部歌手')
      expect(result.format).toContain('DSF')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

// ---------------------------------------------------------------------------
// 头部时长估算（estimateDurationFromHeader）：FLAC / AIFF / DSF / DFF
// ---------------------------------------------------------------------------

function writeU32BE(buf: Uint8Array, off: number, v: number): void {
  buf[off] = (v >>> 24) & 0xff
  buf[off + 1] = (v >>> 16) & 0xff
  buf[off + 2] = (v >>> 8) & 0xff
  buf[off + 3] = v & 0xff
}

function writeU32LE(buf: Uint8Array, off: number, v: number): void {
  buf[off] = v & 0xff
  buf[off + 1] = (v >>> 8) & 0xff
  buf[off + 2] = (v >>> 16) & 0xff
  buf[off + 3] = (v >>> 24) & 0xff
}

function asciiBytes(text: string): Uint8Array {
  return Uint8Array.from([...text].map((c) => c.charCodeAt(0) & 0xff))
}

function makeFlacHeader(sampleRate: number, totalSamples: number): Uint8Array {
  const b = new Uint8Array(42)
  b.set(asciiBytes('fLaC'), 0)
  b[4] = 0x80 // 最后一个 metadata block，类型 0（STREAMINFO）
  b[7] = 34
  b[18] = (sampleRate >>> 12) & 0xff
  b[19] = (sampleRate >>> 4) & 0xff
  b[20] = ((sampleRate & 0x0f) << 4) | (1 << 1) | 15
  b[21] = Math.floor(totalSamples / 0x100000000) & 0x0f
  b[22] = (totalSamples >>> 24) & 0xff
  b[23] = (totalSamples >>> 16) & 0xff
  b[24] = (totalSamples >>> 8) & 0xff
  b[25] = totalSamples & 0xff
  return b
}

function makeAiffHeader(frames: number): Uint8Array {
  const b = new Uint8Array(12 + 8 + 18)
  b.set(asciiBytes('FORM'), 0)
  writeU32BE(b, 4, 30)
  b.set(asciiBytes('AIFF'), 8)
  b.set(asciiBytes('COMM'), 12)
  writeU32BE(b, 16, 18)
  b[20] = 0
  b[21] = 2 // 2 声道
  writeU32BE(b, 22, frames)
  b[26] = 0
  b[27] = 16 // 16 bit
  // 80 位扩展精度：44100 = 0x400E × 0xAC44000000000000
  b[28] = 0x40
  b[29] = 0x0e
  b[30] = 0xac
  b[31] = 0x44
  return b
}

function makeDsfHeader(sampleRate: number, sampleCount: number): Uint8Array {
  const b = new Uint8Array(80)
  b.set(asciiBytes('DSD '), 0)
  b.set(asciiBytes('fmt '), 28)
  writeU32LE(b, 56, sampleRate)
  writeU32LE(b, 64, sampleCount >>> 0)
  writeU32LE(b, 68, Math.floor(sampleCount / 0x100000000))
  return b
}

function makeDffHeader(sampleRate: number, channels: number, dataBytes: number): Uint8Array {
  const u64be = (v: number): Uint8Array => {
    const out = new Uint8Array(8)
    writeU32BE(out, 0, Math.floor(v / 0x100000000))
    writeU32BE(out, 4, v >>> 0)
    return out
  }
  const chunk = (id: string, payload: Uint8Array): Uint8Array =>
    cat(asciiBytes(id), u64be(payload.length), payload)
  const fsChunk = chunk('FS  ', (() => {
    const p = new Uint8Array(4)
    writeU32BE(p, 0, sampleRate)
    return p
  })())
  const chnlPayload = new Uint8Array(2 + 4 * channels)
  chnlPayload[1] = channels
  const chnlChunk = chunk('CHNL', chnlPayload)
  const sndPayload = cat(asciiBytes('SND '), fsChunk, chnlChunk)
  const propChunk = chunk('PROP', sndPayload)
  // 顶层 DSD 数据块只写声明长度，模拟「头部只读到元数据、音频数据在窗口外」
  const dataChunkHead = cat(asciiBytes('DSD '), u64be(dataBytes))
  const body = cat(asciiBytes('DSD '), propChunk, dataChunkHead)
  return cat(asciiBytes('FRM8'), u64be(body.length), body)
}

describe('头部时长估算（estimateDurationFromHeader）', () => {
  it('FLAC：STREAMINFO 采样数 / 采样率', () => {
    const d = estimateDurationFromHeader(makeFlacHeader(44100, 441000))
    expect(d).toBeCloseTo(10, 6)
  })

  it('AIFF：COMM 采样帧数 / 80 位采样率', () => {
    const d = estimateDurationFromHeader(makeAiffHeader(441000))
    expect(d).toBeCloseTo(10, 6)
  })

  it('DSF：fmt 采样率与 64 位采样数', () => {
    const d = estimateDurationFromHeader(makeDsfHeader(2822400, 28_224_000))
    expect(d).toBeCloseTo(10, 6)
  })

  it('DFF：FRM8/PROP(FS, CHNL) 与 DSD 数据长度（1 bit/样本）', () => {
    // 2 声道 2822400 Hz 下 10 秒 = 2822400 * 10 / 8 * 2 字节
    const d = estimateDurationFromHeader(makeDffHeader(2822400, 2, 7_056_000))
    expect(d).toBeCloseTo(10, 6)
  })

  it('无法识别的数据返回 null（交给 mpv 兜底）', () => {
    expect(estimateDurationFromHeader(new Uint8Array(32))).toBeNull()
    expect(estimateDurationFromHeader(asciiBytes('OggS\0\0\0\0\0\0\0\0'))).toBeNull()
  })
})
