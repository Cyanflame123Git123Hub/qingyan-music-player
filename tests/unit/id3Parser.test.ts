/**
 * ID3Parser 单元测试（判别力测试）
 *
 * 覆盖 ID3v2（v2.3 / v2.4）、FLAC Vorbis Comment 的解析路径，
 * 验证对退化实现（空解析 / 错误映射）测试会失败。
 */

import { describe, it, expect } from 'vitest'
import { parseAudioHeader } from '@/parsers/Id3Parser'

// ============================================================================
// 辅助：构造 ID3v2.3 头部（指定文本帧）
// ============================================================================

/**
 * 构造 ID3v2.3 标签头：魔数 + 版本 + 标志 + syncsafe 大小 + 各帧
 * 帧格式：ID(4) + size(4, 普通大端) + flags(2) + data
 * data 格式：encoding(1) + UTF-8 文本（以 \0 结尾）
 */
function makeId3v23(tags: Record<string, string>): Uint8Array {
  const frames: number[] = []
  for (const [frameId, value] of Object.entries(tags)) {
    const textBytes = Array.from(new TextEncoder().encode(value + '\0'))
    const frameSize = 1 + textBytes.length // encoding(1) + text
    frames.push(
      frameId.charCodeAt(0), frameId.charCodeAt(1),
      frameId.charCodeAt(2), frameId.charCodeAt(3),
      0, 0, 0, frameSize,   // v2.3: 普通大端
      0, 0,                 // flags
      3, ...textBytes,      // encoding=UTF-8(3)
    )
  }
  const tagSize = frames.length
  const syncSafe = [
    (tagSize >> 21) & 0x7f,
    (tagSize >> 14) & 0x7f,
    (tagSize >> 7) & 0x7f,
    tagSize & 0x7f,
  ]
  return new Uint8Array([
    0x49, 0x44, 0x33, // "ID3"
    3, 0,             // v2.3.0
    0,                // flags
    ...syncSafe,
    ...frames,
  ])
}

/** 构造 ID3v2.4 标签头（帧大小用 syncsafe 编码） */
function makeId3v24(tags: Record<string, string>): Uint8Array {
  const frames: number[] = []
  for (const [frameId, value] of Object.entries(tags)) {
    const textBytes = Array.from(new TextEncoder().encode(value + '\0'))
    const frameSize = 1 + textBytes.length
    const syncSafeSize = [
      (frameSize >> 21) & 0x7f,
      (frameSize >> 14) & 0x7f,
      (frameSize >> 7) & 0x7f,
      frameSize & 0x7f,
    ]
    frames.push(
      frameId.charCodeAt(0), frameId.charCodeAt(1),
      frameId.charCodeAt(2), frameId.charCodeAt(3),
      ...syncSafeSize,     // v2.4: syncsafe
      0, 0,                // flags
      3, ...textBytes,     // encoding=UTF-8(3)
    )
  }
  const tagSize = frames.length
  const syncSafe = [
    (tagSize >> 21) & 0x7f,
    (tagSize >> 14) & 0x7f,
    (tagSize >> 7) & 0x7f,
    tagSize & 0x7f,
  ]
  return new Uint8Array([
    0x49, 0x44, 0x33, // "ID3"
    4, 0,             // v2.4.0
    0,                // flags
    ...syncSafe,
    ...frames,
  ])
}

// ============================================================================
// 辅助：构造 FLAC Vorbis Comment 头部
// ============================================================================

/** 构造 FLAC 文件头（fLaC 魔数 + Vorbis Comment 块） */
function makeFlacVorbis(vendor: string, comments: Array<[string, string]>): Uint8Array {
  const encoder = new TextEncoder()

  // Vorbis Comment 块数据
  const vendorBytes = Array.from(encoder.encode(vendor))
  const commentEntries: number[] = []
  for (const [key, value] of comments) {
    const entryStr = `${key}=${value}`
    const entryBytes = Array.from(encoder.encode(entryStr))
    commentEntries.push(
      ...int32LE(entryBytes.length), // 长度（小端 4 字节）
      ...entryBytes,
    )
  }

  const numComments = comments.length
  // FLAC Vorbis Comment 块布局（无 num_pre_comments 字段）：
  //   vendor_len(uint32 LE, 偏移 0) + vendor_string(vendor_len 字节)
  //   + num_comments(uint32 LE) + 各条目
  const blockData: number[] = [
    ...int32LE(vendorBytes.length),
    ...vendorBytes,
    ...int32LE(numComments),
    ...commentEntries,
  ]

  // FLAC 块头：最后一块标志(0x80) + 块类型(0x04 = Vorbis Comment) + 块长度(24bit 大端)
  const blockLength = blockData.length
  const blockHeader: number[] = [
    0x80 | 0x04,                          // 最后一块 + Vorbis Comment 类型
    (blockLength >> 16) & 0xff,
    (blockLength >> 8) & 0xff,
    blockLength & 0xff,
  ]

  return new Uint8Array([
    0x66, 0x4c, 0x61, 0x43, // "fLaC"
    ...blockHeader,
    ...blockData,
  ])
}

/** 32 位小端整数 */
function int32LE(value: number): number[] {
  return [
    value & 0xff,
    (value >> 8) & 0xff,
    (value >> 16) & 0xff,
    (value >> 24) & 0xff,
  ]
}

// ============================================================================
// 测试
// ============================================================================

describe('parseAudioHeader', () => {
  describe('非音频扩展名', () => {
    it('未知扩展名返回空对象', () => {
      expect(parseAudioHeader(new Uint8Array([1, 2, 3]), '/a/x.xyz')).toEqual({})
    })
  })

  describe('ID3v2.3 文本帧（判别力）', () => {
    it('正确解析 TIT2/TPE1/TALB/TYER/TCON', () => {
      const header = makeId3v23({
        TIT2: 'Hello',
        TPE1: 'Adele',
        TALB: '25',
        TYER: '2015',
        TCON: 'Pop',
      })
      const result = parseAudioHeader(header, '/music/a.mp3')
      expect(result.title).toBe('Hello')
      expect(result.artist).toBe('Adele')
      expect(result.album).toBe('25')
      expect(result.year).toBe(2015)
      expect(result.genre).toBe('Pop')
    })

    it('TYER 解析为数字而非字符串', () => {
      const header = makeId3v23({ TYER: '2020' })
      const result = parseAudioHeader(header, '/music/a.mp3')
      expect(result.year).toBe(2020)
      expect(typeof result.year).toBe('number')
    })

    it('空值帧不写入结果', () => {
      // 编码字节 + 空字符串 + \0
      const frames: number[] = [
        ...'TIT2'.split('').map((c) => c.charCodeAt(0)),
        0, 0, 0, 2, // frameSize = 2 (encoding + \0)
        0, 0,
        3, 0, // encoding=UTF-8, empty text
      ]
      const tagSize = frames.length
      const syncSafe = [
        (tagSize >> 21) & 0x7f,
        (tagSize >> 14) & 0x7f,
        (tagSize >> 7) & 0x7f,
        tagSize & 0x7f,
      ]
      const header = new Uint8Array([
        0x49, 0x44, 0x33,
        3, 0, 0,
        ...syncSafe,
        ...frames,
      ])
      const result = parseAudioHeader(header, '/music/a.mp3')
      expect(result.title).toBeUndefined()
    })
  })

  describe('ID3v2.4 同步安全整数（判别力）', () => {
    it('正确解析 v2.4 帧（syncsafe 大小）', () => {
      const header = makeId3v24({ TIT2: 'Hello', TPE1: 'Artist' })
      const result = parseAudioHeader(header, '/music/a.mp3')
      expect(result.title).toBe('Hello')
      expect(result.artist).toBe('Artist')
    })

    it('v2.4 帧大小在 128+ 时正确解析（syncsafe vs 大端差异）', () => {
      // 构造一个帧大小为 200 的 v2.4 帧（syncsafe: [0,0,3,144]）
      const textBytes = Array.from(new TextEncoder().encode('x'.repeat(196) + '\0'))
      const frameSize = 1 + textBytes.length // = 197
      const syncSafeSize = [
        0, 0,
        (frameSize >> 7) & 0x7f,
        frameSize & 0x7f,
      ]
      const frames: number[] = [
        ...'TIT2'.split('').map((c) => c.charCodeAt(0)),
        ...syncSafeSize,
        0, 0,
        3, ...textBytes,
      ]
      const tagSize = frames.length
      const tagSyncSafe = [
        0, 0,
        (tagSize >> 7) & 0x7f,
        tagSize & 0x7f,
      ]
      const header = new Uint8Array([
        0x49, 0x44, 0x33,
        4, 0, 0,
        ...tagSyncSafe,
        ...frames,
      ])
      const result = parseAudioHeader(header, '/music/a.mp3')
      expect(result.title).toBe('x'.repeat(196))
    })
  })

  describe('ID3v2 魔数 / 边界检查', () => {
    it('数据不足 10 字节返回空', () => {
      expect(parseAudioHeader(new Uint8Array([1, 2, 3]), '/a.mp3')).toEqual({})
    })

    it('魔数非 ID3 返回空', () => {
      const data = new Uint8Array(64)
      data[0] = 0x50
      expect(parseAudioHeader(data, '/a.mp3')).toEqual({})
    })

    it('ID3 版本 1（不支持）返回空', () => {
      const data = new Uint8Array(64)
      data[0] = 0x49; data[1] = 0x44; data[2] = 0x33
      data[3] = 1 // v1
      expect(parseAudioHeader(data, '/a.mp3')).toEqual({})
    })
  })

  describe('FLAC Vorbis Comment（判别力）', () => {
    it('正确解析 TITLE/ARTIST/ALBUM/GENRE/DATE', () => {
      const header = makeFlacVorbis('test-vendor', [
        ['TITLE', 'Song'],
        ['ARTIST', 'Band'],
        ['ALBUM', 'Album'],
        ['GENRE', 'Rock'],
        ['DATE', '2024'],
      ])
      const result = parseAudioHeader(header, '/music/a.flac')
      expect(result.title).toBe('Song')
      expect(result.artist).toBe('Band')
      expect(result.album).toBe('Album')
      expect(result.genre).toBe('Rock')
      expect(result.year).toBe(2024)
    })

    it('DATE 解析为数字', () => {
      const header = makeFlacVorbis('v', [['DATE', '1999']])
      const result = parseAudioHeader(header, '/a.flac')
      expect(result.year).toBe(1999)
      expect(typeof result.year).toBe('number')
    })

    it('小写键名也被识别（toUpperCase）', () => {
      const header = makeFlacVorbis('v', [['title', 'X']])
      const result = parseAudioHeader(header, '/a.flac')
      expect(result.title).toBe('X')
    })

    it('魔数非 fLaC 返回空', () => {
      expect(parseAudioHeader(new Uint8Array([0, 1, 2, 3]), '/a.flac')).toEqual({})
    })

    it('空厂商 + 无 comment 返回空', () => {
      const header = makeFlacVorbis('', [])
      const result = parseAudioHeader(header, '/a.flac')
      expect(result).toEqual({})
    })
  })
})
