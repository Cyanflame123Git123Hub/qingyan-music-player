/**
 * ID3Parser 单元测试（判别力测试）
 *
 * 覆盖 ID3v2（v2.3 / v2.4）、FLAC Vorbis Comment 的解析路径，
 * 验证对退化实现（空解析 / 错误映射）测试会失败。
 */

import { describe, it, expect } from 'vitest'
import { parseAudioHeader, parseAudioHeaderDetailed, parseAudioTailDetailed } from '@/parsers/Id3Parser'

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

  describe('发行日期与出版方规范字段', () => {
    it('ID3v2.4 TDRC 保留年份并写入完整发行日期', () => {
      const header = makeId3v24({ TDRC: '2021-03-12T08:00:00', TPUB: '环球唱片' })
      const result = parseAudioHeader(header, '/music/a.mp3')
      expect(result.year).toBe(2021)
      expect(result.releaseDate).toBe('2021-03-12T08:00:00')
      expect(result.publisher).toBe('环球唱片')
    })

    it('ID3v2.4 TDRL 直接写入 releaseDate', () => {
      const header = makeId3v24({ TDRL: '2020-05-01' })
      expect(parseAudioHeader(header, '/music/a.mp3').releaseDate).toBe('2020-05-01')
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

  // A6/F1：新增白名单格式（APE / AIFF / DSF / MKA）在标签解析链路同样可用
  describe('新增格式（APE / AIFF / DSF / MKA）', () => {
    it('按魔数识别容器格式，而不是回退成扩展名 / 未知格式', () => {
      expect(parseAudioHeaderDetailed(fourCCBytes('MAC ', 64), '/a.ape').format).toBe('APE')
      expect(parseAudioHeaderDetailed(fourCCBytes('DSD ', 64), '/a.dsf').format).toBe('DSF (DSD)')
      expect(parseAudioHeaderDetailed(makeAiff(makeId3v23({ TIT2: 'x' })), '/a.aiff').format).toBe('AIFF')
      expect(
        parseAudioHeaderDetailed(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]), '/a.mka').format,
      ).toBe('MKA (Matroska)')
    })

    it('AIFF：解析 ID3 chunk 里的标题 / 艺术家', () => {
      const id3 = makeId3v23({ TIT2: 'AiffSong', TPE1: 'AiffArtist' })
      const result = parseAudioHeader(makeAiff(id3), '/music/a.aiff')
      expect(result.title).toBe('AiffSong')
      expect(result.artist).toBe('AiffArtist')
    })

    it('AIFF：chunk 打头不是 ID3 时按大小跳过，继续找后续 chunk', () => {
      const id3 = makeId3v23({ TIT2: 'SecondChunk' })
      const result = parseAudioHeader(makeAiff(id3, { leadingChunk: 'COMM', leadingSize: 18 }), '/a.aif')
      expect(result.title).toBe('SecondChunk')
    })

    it('DSF：按头部指针定位 ID3v2', () => {
      const id3 = makeId3v23({ TIT2: 'DsfSong', TPE1: 'DsfArtist' })
      const result = parseAudioHeader(makeDsf(id3), '/music/a.dsf')
      expect(result.title).toBe('DsfSong')
      expect(result.artist).toBe('DsfArtist')
    })

    it('DSF：指针指向已读范围之外时返回空（交给尾部回退）', () => {
      const data = makeDsf(new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0]), { id3Offset: 4096 })
      expect(parseAudioHeader(data, '/a.dsf')).toEqual({})
    })

    it('尾部 ID3v2：searchId3v2 开启时能在尾部字节里找到标签', () => {
      const id3 = makeId3v23({ TIT2: 'TailId3', TPE1: 'TailArtist' })
      const filler = new Uint8Array(200).fill(0x2a)
      const tail = new Uint8Array([...filler, ...id3])
      // 默认不搜（ID3v1/APEv2 才是标准尾部标签）
      expect(parseAudioTailDetailed(tail).fields).toEqual({})
      const res = parseAudioTailDetailed(tail, { searchId3v2: true })
      expect(res.fields.title).toBe('TailId3')
      expect(res.fields.artist).toBe('TailArtist')
    })
  })
})

/** 构造只带 4 字节魔数的假头部 */
function fourCCBytes(magic: string, size: number): Uint8Array {
  const buf = new Uint8Array(size)
  for (let i = 0; i < magic.length; i++) buf[i] = magic.charCodeAt(i)
  return buf
}

/** 构造 AIFF 头部：FORM + AIFF + 可选前置 chunk + ID3 chunk */
function makeAiff(id3: Uint8Array, options: { leadingChunk?: string; leadingSize?: number } = {}): Uint8Array {
  const parts: number[] = []
  if (options.leadingChunk) {
    const size = options.leadingSize ?? 0
    for (const c of options.leadingChunk) parts.push(c.charCodeAt(0))
    parts.push((size >>> 24) & 0xff, (size >>> 16) & 0xff, (size >>> 8) & 0xff, size & 0xff)
    for (let i = 0; i < size; i++) parts.push(0)
    if (size % 2 === 1) parts.push(0) // IFF 奇数长度补位
  }
  for (const c of 'ID3 ') parts.push(c.charCodeAt(0))
  const size = id3.length
  parts.push((size >>> 24) & 0xff, (size >>> 16) & 0xff, (size >>> 8) & 0xff, size & 0xff)
  parts.push(...id3)
  const formSize = parts.length + 4 // FORM 头之后的字节数 = type(4) + chunks
  const head: number[] = []
  for (const c of 'FORM') head.push(c.charCodeAt(0))
  head.push((formSize >>> 24) & 0xff, (formSize >>> 16) & 0xff, (formSize >>> 8) & 0xff, formSize & 0xff)
  for (const c of 'AIFF') head.push(c.charCodeAt(0))
  return new Uint8Array([...head, ...parts])
}

/** 构造 DSF 头部：28 字节头 + ID3v2（指针默认指向紧跟头部的位置） */
function makeDsf(id3: Uint8Array, options: { id3Offset?: number } = {}): Uint8Array {
  const HEADER = 28
  const id3Offset = options.id3Offset ?? HEADER
  const out = new Uint8Array(HEADER + id3.length)
  const put4 = (str: string, at: number): void => {
    for (let i = 0; i < str.length; i++) out[at + i] = str.charCodeAt(i)
  }
  const putLE64 = (value: number, at: number): void => {
    let v = value
    for (let i = 0; i < 8; i++) {
      out[at + i] = v & 0xff
      v = Math.floor(v / 256)
    }
  }
  put4('DSD ', 0)
  putLE64(HEADER, 4) // chunk size
  putLE64(out.length, 12) // file size
  putLE64(id3Offset, 20) // metadata 指针
  out.set(id3, HEADER)
  return out
}
