/**
 * ID3Parser 单元测试（判别力测试）
 *
 * 覆盖 ID3v2（v2.3 / v2.4）、FLAC Vorbis Comment 的解析路径，
 * 验证对退化实现（空解析 / 错误映射）测试会失败。
 */

import { describe, it, expect } from 'vitest'
import { parseAudioHeader, parseAudioHeaderDetailed, parseAudioTailDetailed, estimateDurationFromHeader } from '@/parsers/Id3Parser'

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

// ============================================================================
// WAV / WMA / MKA / DFF 标签解析
// ============================================================================

function catU8(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let pos = 0
  for (const p of parts) {
    out.set(p, pos)
    pos += p.length
  }
  return out
}

function asciiU8(text: string): Uint8Array {
  return Uint8Array.from([...text].map((c) => c.charCodeAt(0) & 0xff))
}

function u16le(v: number): Uint8Array {
  return new Uint8Array([v & 0xff, (v >>> 8) & 0xff])
}

function u32le(v: number): Uint8Array {
  return new Uint8Array([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff])
}

function u32be(v: number): Uint8Array {
  return new Uint8Array([(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff])
}

function u64be(v: number): Uint8Array {
  return catU8(u32be(Math.floor(v / 0x100000000)), u32be(v >>> 0))
}

function u64le(v: number): Uint8Array {
  const out = new Uint8Array(8)
  let n = v
  for (let i = 0; i < 8; i++) {
    out[i] = n & 0xff
    n = Math.floor(n / 256)
  }
  return out
}

function utf16leBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length * 2)
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    out[i * 2] = code & 0xff
    out[i * 2 + 1] = (code >>> 8) & 0xff
  }
  return out
}

function riffChunk(id: string, data: Uint8Array): Uint8Array {
  const pad = data.length % 2 === 1 ? new Uint8Array(1) : new Uint8Array(0)
  return catU8(asciiU8(id), u32le(data.length), data, pad)
}

function makeWav(chunks: Uint8Array[]): Uint8Array {
  const payload = catU8(asciiU8('WAVE'), ...chunks)
  return catU8(asciiU8('RIFF'), u32le(payload.length), payload)
}

function wavInfoChunk(entries: Array<[string, string | Uint8Array]>): Uint8Array {
  const subs = entries.map(([id, value]) => {
    const bytes = typeof value === 'string' ? new TextEncoder().encode(value + '\0') : value
    return riffChunk(id, bytes)
  })
  return riffChunk('LIST', catU8(asciiU8('INFO'), ...subs))
}

const ASF_HEADER_GUID_TEST = [
  0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11, 0xa6, 0xd9, 0x00, 0xaa, 0x00, 0x62, 0xce, 0x6c,
]
const ASF_CONTENT_GUID_TEST = [
  0x33, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11, 0xa6, 0xd9, 0x00, 0xaa, 0x00, 0x62, 0xce, 0x6c,
]
const ASF_EXT_CONTENT_GUID_TEST = [
  0x40, 0xa4, 0xd0, 0xd2, 0x07, 0xe3, 0xd2, 0x11, 0x97, 0xf0, 0x00, 0xa0, 0xc9, 0x5e, 0xa8, 0x50,
]

function asfObject(guid: number[], payload: Uint8Array): Uint8Array {
  return catU8(Uint8Array.from(guid), u64le(24 + payload.length), payload)
}

function makeAsf(options: {
  content?: [string, string, string, string]
  extended?: Array<[string, number, string | number]>
}): Uint8Array {
  const objects: Uint8Array[] = []
  if (options.content) {
    const strings = options.content.map(utf16leBytes)
    const payload = catU8(
      ...[...strings.map((s) => u16le(s.length)), u16le(0)],
      ...strings,
    )
    objects.push(asfObject(ASF_CONTENT_GUID_TEST, payload))
  }
  if (options.extended) {
    const parts: Uint8Array[] = [u16le(options.extended.length)]
    for (const [name, type, value] of options.extended) {
      const nameBytes = utf16leBytes(name)
      let valueBytes: Uint8Array
      if (type === 0) valueBytes = utf16leBytes(String(value))
      else if (type === 3) valueBytes = u32le(Number(value))
      else if (type === 5) valueBytes = u16le(Number(value))
      else valueBytes = new Uint8Array(0)
      parts.push(u16le(nameBytes.length), nameBytes, u16le(type), u16le(valueBytes.length), valueBytes)
    }
    objects.push(asfObject(ASF_EXT_CONTENT_GUID_TEST, catU8(...parts)))
  }
  const payload = catU8(u32le(objects.length), new Uint8Array(2), ...objects)
  return catU8(Uint8Array.from(ASF_HEADER_GUID_TEST), u64le(30 + payload.length), payload)
}

function ebmlIdBytes(id: number): Uint8Array {
  if (id > 0xffffff) {
    return new Uint8Array([(id >>> 24) & 0xff, (id >>> 16) & 0xff, (id >>> 8) & 0xff, id & 0xff])
  }
  return new Uint8Array([(id >>> 8) & 0xff, id & 0xff])
}

function ebmlSizeBytes(size: number): Uint8Array {
  if (size < 0x7f) return new Uint8Array([0x80 | size])
  if (size < 0x3fff) return new Uint8Array([0x40 | (size >> 8), size & 0xff])
  return new Uint8Array([
    0x10 | ((size >>> 24) & 0x0f),
    (size >>> 16) & 0xff,
    (size >>> 8) & 0xff,
    size & 0xff,
  ])
}

function ebmlEl(id: number, payload: Uint8Array): Uint8Array {
  return catU8(ebmlIdBytes(id), ebmlSizeBytes(payload.length), payload)
}

function makeMatroska(tags: Array<[string, string]>, infoTitle?: string): Uint8Array {
  const simpleTags = tags.map(([name, value]) =>
    ebmlEl(
      0x67c8,
      catU8(
        ebmlEl(0x45a3, new TextEncoder().encode(name)),
        ebmlEl(0x4487, new TextEncoder().encode(value)),
      ),
    ),
  )
  const tag = ebmlEl(0x7373, catU8(ebmlEl(0x63c0, new Uint8Array(0)), ...simpleTags))
  const tagsEl = ebmlEl(0x1254c367, tag)
  const info = infoTitle
    ? ebmlEl(0x1549a966, ebmlEl(0x7ba9, new TextEncoder().encode(infoTitle)))
    : new Uint8Array(0)
  const segment = ebmlEl(0x18538067, catU8(info, tagsEl))
  return catU8(ebmlEl(0x1a45dfa3, new Uint8Array(0)), segment)
}

function makeDffWithId3(id3: Uint8Array): Uint8Array {
  const pad = id3.length % 2 === 1 ? new Uint8Array(1) : new Uint8Array(0)
  const id3Chunk = catU8(asciiU8('ID3 '), u64be(id3.length), id3, pad)
  const body = catU8(asciiU8('DSD '), id3Chunk)
  return catU8(asciiU8('FRM8'), u64be(body.length), body)
}

describe('WAV / WMA / MKA / DFF 标签解析', () => {
  it('WAV：LIST/INFO 解析标题/艺术家/专辑/流派/年份/曲目/自定义字段', () => {
    const wav = makeWav([
      wavInfoChunk([
        ['INAM', 'WavTitle'],
        ['IART', 'WavArtist'],
        ['IPRD', 'WavAlbum'],
        ['IGNR', 'Jazz'],
        ['ICRD', '2020-05-01'],
        ['ITRK', '3'],
        ['IENG', 'WavEngineer'],
        ['ICMS', 'CustomValue'],
      ]),
      riffChunk('data', new Uint8Array(16)),
    ])
    const res = parseAudioHeaderDetailed(wav, '/music/a.wav')
    expect(res.format).toBe('WAV')
    expect(res.fields.title).toBe('WavTitle')
    expect(res.fields.artist).toBe('WavArtist')
    expect(res.fields.album).toBe('WavAlbum')
    expect(res.fields.genre).toBe('Jazz')
    expect(res.fields.year).toBe(2020)
    expect(res.fields.track).toBe(3)
    expect(res.fields.encodedBy).toBe('WavEngineer')
    expect(res.fields['user:ICMS']).toBe('CustomValue')
    expect(res.entries.every((e) => e.source === 'RIFF')).toBe(true)
  })

  it('WAV：INFO 中文兼容 GB18030', () => {
    const wav = makeWav([
      wavInfoChunk([['INAM', new Uint8Array([0xc4, 0xe3, 0xba, 0xc3])]]),
      riffChunk('data', new Uint8Array(4)),
    ])
    expect(parseAudioHeader(wav, '/music/a.wav').title).toBe('你好')
  })

  it('WAV：头部 id3 chunk 按 ID3v2 解析', () => {
    const wav = makeWav([
      riffChunk('id3 ', makeId3v23({ TIT2: 'WavId3', TPE1: 'WavId3Artist' })),
      riffChunk('data', new Uint8Array(8)),
    ])
    const res = parseAudioHeaderDetailed(wav, '/music/a.wav')
    expect(res.fields.title).toBe('WavId3')
    expect(res.fields.artist).toBe('WavId3Artist')
    expect(res.entries.every((e) => e.source === 'ID3v2')).toBe(true)
  })

  it('WAV：尾部窗口扫描 LIST/INFO 与 id3 chunk 并合并', () => {
    const info = wavInfoChunk([['INAM', 'TailWavTitle'], ['IPRD', 'TailWavAlbum']])
    const id3 = riffChunk('id3 ', makeId3v23({ TPE1: 'TailWavArtist' }))
    const tail = catU8(new Uint8Array(256), info, id3)
    // 不传 filePath 不触发 WAV 尾部扫描
    expect(parseAudioTailDetailed(tail).fields).toEqual({})
    const res = parseAudioTailDetailed(tail, { filePath: '/music/a.wav' })
    expect(res.fields.title).toBe('TailWavTitle')
    expect(res.fields.album).toBe('TailWavAlbum')
    expect(res.fields.artist).toBe('TailWavArtist')
    expect(res.entries.some((e) => e.source === 'RIFF')).toBe(true)
    expect(res.entries.some((e) => e.source === 'ID3v2')).toBe(true)
  })

  it('WMA：Content Description 与 Extended Content Description 全字段解析', () => {
    const data = makeAsf({
      content: ['WmaTitle', 'WmaAuthor', '(c) Wma', 'WmaDescription'],
      extended: [
        ['WM/AlbumTitle', 0, 'WmaAlbum'],
        ['WM/AlbumArtist', 0, 'WmaAlbumArtist'],
        ['WM/Genre', 0, 'Pop'],
        ['WM/Year', 0, '2018'],
        ['WM/Track', 3, 2], // 0 起始 → 3
        ['WM/TrackNumber', 3, 7],
        ['WM/Composer', 0, 'WmaComposer'],
        ['WM/Mood', 0, 'Calm'],
        ['WM/Copyright', 0, 'DupCopyright'],
      ],
    })
    const res = parseAudioHeaderDetailed(data, '/music/a.wma')
    expect(res.format).toBe('WMA (ASF)')
    expect(res.fields.title).toBe('WmaTitle')
    expect(res.fields.artist).toBe('WmaAuthor')
    expect(res.fields.album).toBe('WmaAlbum')
    expect(res.fields.albumArtist).toBe('WmaAlbumArtist')
    expect(res.fields.genre).toBe('Pop')
    expect(res.fields.year).toBe(2018)
    expect(res.fields.track).toBe(7)
    expect(res.fields.composer).toBe('WmaComposer')
    expect(res.fields.comment).toBe('WmaDescription')
    expect(res.fields.copyright).toBe('(c) Wma')
    expect(res.fields['user:WM/Mood']).toBe('Calm')
    expect(res.entries.every((e) => e.source === 'ASF')).toBe(true)
    expect(res.entries.find((e) => e.raw === 'WM/Track')?.value).toBe(3)
  })

  it('MKA：解析 Segment Info Title 与 Tags/SimpleTag（含嵌套与覆盖）', () => {
    const data = makeMatroska(
      [
        ['TITLE', 'MkaTitle'],
        ['ARTIST', 'MkaArtist'],
        ['ALBUM', 'MkaAlbum'],
        ['ALBUM_ARTIST', 'MkaAlbumArtist'],
        ['TRACKNUMBER', '4/10'],
        ['DATE', '2019'],
        ['MOOD', 'Happy'],
      ],
      'InfoTitle',
    )
    const res = parseAudioHeaderDetailed(data, '/music/a.mka')
    expect(res.format).toBe('MKA (Matroska)')
    expect(res.fields.title).toBe('MkaTitle')
    expect(res.fields.artist).toBe('MkaArtist')
    expect(res.fields.album).toBe('MkaAlbum')
    expect(res.fields.albumArtist).toBe('MkaAlbumArtist')
    expect(res.fields.track).toBe(4)
    expect(res.fields.year).toBe(2019)
    expect(res.fields['user:MOOD']).toBe('Happy')
    expect(res.entries.every((e) => e.source === 'Matroska')).toBe(true)
  })

  it('MKA：Tags 在尾部窗口时按元素 ID 扫描解析', () => {
    const tail = catU8(
      new Uint8Array(300),
      makeMatroska([
        ['TITLE', 'MkaTailTitle'],
        ['ARTIST', 'MkaTailArtist'],
      ]),
    )
    const res = parseAudioTailDetailed(tail, { filePath: '/music/a.mka' })
    expect(res.fields.title).toBe('MkaTailTitle')
    expect(res.fields.artist).toBe('MkaTailArtist')
  })

  it('DFF：解析 FRM8 容器内的 ID3 chunk', () => {
    const dff = makeDffWithId3(makeId3v23({ TIT2: 'DffTitle', TPE1: 'DffArtist' }))
    const res = parseAudioHeaderDetailed(dff, '/music/a.dff')
    expect(res.format).toBe('DFF (DSDIFF)')
    expect(res.fields.title).toBe('DffTitle')
    expect(res.fields.artist).toBe('DffArtist')
    expect(res.entries.every((e) => e.source === 'ID3v2')).toBe(true)
  })
})

describe('第二批扩容格式（M4B / AIF / AIFC / OGA / WV / TAK / TTA / MPC / CAF / AC3 / DTS）', () => {
  it('按魔数识别新容器，而不是回退成扩展名', () => {
    expect(parseAudioHeaderDetailed(fourCCBytes('wvpk', 64), '/a.wv').format).toBe('WV (WavPack)')
    expect(parseAudioHeaderDetailed(fourCCBytes('MPCK', 64), '/a.mpc').format).toBe('MPC (Musepack)')
    expect(parseAudioHeaderDetailed(fourCCBytes('tBaK', 64), '/a.tak').format).toBe('TAK')
    expect(parseAudioHeaderDetailed(fourCCBytes('TTA1', 64), '/a.tta').format).toBe('TTA')
    expect(parseAudioHeaderDetailed(fourCCBytes('caff', 64), '/a.caf').format).toBe('CAF')
    expect(
      parseAudioHeaderDetailed(catU8(new Uint8Array([0x0b, 0x77]), new Uint8Array(62)), '/a.ac3').format,
    ).toBe('AC3')
    expect(
      parseAudioHeaderDetailed(
        catU8(new Uint8Array([0x7f, 0xfe, 0x80, 0x01]), new Uint8Array(60)),
        '/a.dts',
      ).format,
    ).toBe('DTS')
  })

  it('APEv2 尾部标签：按 footer 的 tagSize 定位 items（WV / MPC / TAK 共用）', () => {
    const tag = makeApeV2([
      ['Title', 'ApeTitle'],
      ['Artist', 'ApeArtist'],
      ['Album', 'ApeAlbum'],
      ['Year', '2020'],
      ['Track', '3'],
      ['Mood', 'Calm'],
    ])
    for (const ext of ['.wv', '.mpc', '.tak']) {
      const res = parseAudioTailDetailed(tag, { filePath: `/music/a${ext}` })
      expect(res.fields.title).toBe('ApeTitle')
      expect(res.fields.artist).toBe('ApeArtist')
      expect(res.fields.album).toBe('ApeAlbum')
      expect(res.fields.year).toBe(2020)
      expect(res.fields.track).toBe('3')
      expect(res.fields['user:Mood']).toBe('Calm')
      expect(res.entries.every((e) => e.source === 'APEv2')).toBe(true)
    }
  })

  it('APEv2 位于 ID3v1 之前时同样能定位页脚并解析', () => {
    const tag = makeApeV2([['Title', 'ApeBeforeV1'], ['Artist', 'ApeArtist']], {
      id3v1Title: 'OldTitle',
    })
    const res = parseAudioTailDetailed(tag, { filePath: '/music/a.wv' })
    expect(res.fields.title).toBe('ApeBeforeV1')
    expect(res.entries.some((e) => e.source === 'ID3v1')).toBe(true)
    expect(res.entries.some((e) => e.source === 'APEv2')).toBe(true)
  })

  it('APEv2 的二进制项（封面 flags bit1）被跳过，不影响文本项', () => {
    const enc = new TextEncoder()
    const items: number[] = []
    // 第一个项：二进制封面
    const cover = [1, 2, 3, 4]
    items.push(cover.length, 0, 0, 0, 0x02, 0, 0, 0)
    for (const b of enc.encode('Cover Art (Front)')) items.push(b)
    items.push(0, ...cover)
    // 第二个项：UTF-8 标题
    const title = enc.encode('AfterBinary')
    items.push(title.length, 0, 0, 0, 0, 0, 0, 0)
    for (const b of enc.encode('Title')) items.push(b)
    items.push(0, ...title)
    const itemsBytes = new Uint8Array(items)
    const footer = new Uint8Array(32)
    footer.set(enc.encode('APETAGEX'), 0)
    footer[8] = 0xd0; footer[9] = 0x07
    const tagSize = itemsBytes.length + 32
    footer[12] = tagSize & 0xff; footer[13] = (tagSize >>> 8) & 0xff
    footer[16] = 2
    const res = parseAudioTailDetailed(catU8(itemsBytes, footer), { filePath: '/music/a.wv' })
    expect(res.fields.title).toBe('AfterBinary')
    expect(Object.keys(res.fields).some((k) => k.toLowerCase().includes('cover'))).toBe(false)
  })
})

/** 构造 APEv2 尾部标签（items + footer）；可选在标签后追加 ID3v1 */
function makeApeV2(
  items: Array<[string, string]>,
  options: { id3v1Title?: string } = {},
): Uint8Array {
  const enc = new TextEncoder()
  const parts: number[] = []
  for (const [key, value] of items) {
    const kb = enc.encode(key)
    const vb = enc.encode(value)
    const n = vb.length
    parts.push(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff)
    parts.push(0, 0, 0, 0) // flags：UTF-8 文本
    for (const b of kb) parts.push(b)
    parts.push(0)
    for (const b of vb) parts.push(b)
  }
  const itemsBytes = new Uint8Array(parts)
  const footer = new Uint8Array(32)
  footer.set(enc.encode('APETAGEX'), 0)
  footer[8] = 0xd0
  footer[9] = 0x07 // version 2000（小端）
  const tagSize = itemsBytes.length + 32 // 包含 items 与 footer，不含 header
  footer[12] = tagSize & 0xff
  footer[13] = (tagSize >>> 8) & 0xff
  footer[14] = (tagSize >>> 16) & 0xff
  footer[15] = (tagSize >>> 24) & 0xff
  const count = items.length
  footer[16] = count & 0xff
  footer[17] = (count >>> 8) & 0xff
  const tag = catU8(itemsBytes, footer)
  if (!options.id3v1Title) return tag
  const v1 = new Uint8Array(128)
  v1.set(enc.encode('TAG'), 0)
  v1.set(enc.encode(options.id3v1Title).subarray(0, 30), 3)
  return catU8(tag, v1)
}

describe('尾部标签门控回归：MP4 魔数误命中与 WAV INFO/id3 优先级', () => {
  it('AIFF / DSF 尾部 ID3v2 不被音频数据中的 ilst / moov 魔数抢占', () => {
    const tag = makeId3v23({ TIT2: 'TailTitle', TPE1: 'TailArtist', TALB: 'TailAlbum' })
    for (const [ext, magic] of [['aiff', 'ilst'], ['dsf', 'moov']] as const) {
      const noise = new Uint8Array(4096).fill(0x41)
      noise.set(catU8(asciiU8(magic), u32le(32), asciiU8('xxxx')), 1024)
      const res = parseAudioTailDetailed(catU8(noise, tag), {
        searchId3v2: true,
        filePath: `/music/a.${ext}`,
      })
      expect(res.fields.title).toBe('TailTitle')
      expect(res.fields.artist).toBe('TailArtist')
      expect(res.fields.album).toBe('TailAlbum')
      expect(Object.keys(res.fields).filter((k) => k.startsWith('user:'))).toEqual([])
    }
  })

  it('WAV 尾部 LIST/INFO 与 id3 chunk 共存时 ID3v2 优先（fields 与 entries 口径一致）', () => {
    const info = wavInfoChunk([['INAM', 'InfoTitle'], ['IART', 'InfoArtist']])
    const id3 = riffChunk('id3 ', makeId3v23({ TIT2: 'Id3Title', TPE1: 'Id3Artist' }))
    const res = parseAudioTailDetailed(catU8(new Uint8Array(256), info, id3), {
      searchId3v2: true,
      filePath: '/music/a.wav',
    })
    expect(res.fields.title).toBe('Id3Title')
    expect(res.fields.artist).toBe('Id3Artist')
    const firstWins: Record<string, string | number> = {}
    for (const e of res.entries) if (!(e.field in firstWins)) firstWins[e.field] = e.value
    expect(firstWins.title).toBe('Id3Title')
    expect(firstWins.artist).toBe('Id3Artist')
  })
})

// ============================================================================
// FLAC 非标准头布局 / 多块遍历 / Vorbis 映射增强
// ============================================================================

describe('FLAC 鲁棒性与 Vorbis 映射', () => {
  const asciiU8 = (s: string) => new Uint8Array(Array.from(s, (c) => c.charCodeAt(0)))
  const catU8 = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
    let off = 0
    for (const p of parts) { out.set(p, off); off += p.length }
    return out
  }
  const flacBlock = (type: number, body: Uint8Array, last = false) =>
    catU8(new Uint8Array([(last ? 0x80 : 0) | type, (body.length >> 16) & 0xff, (body.length >> 8) & 0xff, body.length & 0xff]), body)
  const streamInfo = () => {
    // STREAMINFO body 偏移 10..17 为 20bit 采样率 / 3bit 声道 / 5bit 位深 / 36bit 总采样数，
    // 对应 fLaC 起始的偏移 18..25
    const d = new Uint8Array(34)
    d[10] = 10; d[11] = 196; d[12] = 0x42 // 44100Hz / 2ch / 16bit
    d[13] = 0; d[14] = 0x00; d[15] = 0x01; d[16] = 0x58; d[17] = 0x88 // 88200 (0x15888) samples → 2s
    return d
  }

  it('ID3v2 前缀 FLAC：识别 FLAC、Vorbis 标签优先且 ID3 补空缺，时长可估算', () => {
    const vorbis = makeFlacVorbis('libFLAC', [['TITLE', 'VorbisTitle'], ['ARTIST', 'VorbisArtist']])
    const flac = catU8(asciiU8('fLaC'), flacBlock(0, streamInfo()), flacBlock(4, vorbis.subarray(8), true))
    const id3 = makeId3v23({ TIT2: 'Id3Title', TALB: 'Id3Album' })
    const data = catU8(id3, flac)
    const res = parseAudioHeaderDetailed(data, '/music/prefixed.flac')
    expect(res.format).toBe('FLAC')
    expect(res.fields.title).toBe('VorbisTitle')
    expect(res.fields.artist).toBe('VorbisArtist')
    expect(res.fields.album).toBe('Id3Album')
    expect(estimateDurationFromHeader(data)).toBeCloseTo(2, 3)
  })

  it('STREAMINFO + 20KB PADDING + VORBIS_COMMENT（16KB 之外）仍解析出完整字段', () => {
    const vorbis = makeFlacVorbis('libFLAC', [['TITLE', 'LateTitle'], ['ARTIST', 'LateArtist']])
    const data = catU8(
      asciiU8('fLaC'),
      flacBlock(0, streamInfo()),
      flacBlock(1, new Uint8Array(20 * 1024)),
      flacBlock(4, vorbis.subarray(8), true),
    )
    const res = parseAudioHeaderDetailed(data, '/music/late.flac')
    expect(res.fields.title).toBe('LateTitle')
    expect(res.fields.artist).toBe('LateArtist')
  })

  it('Vorbis 完整日期、重复艺术家、track/disc 总数与 ALBUM ARTIST 映射', () => {
    const vorbis = makeFlacVorbis('libFLAC', [
      ['TITLE', 'TrackTitle'],
      ['ARTIST', 'Artist A'],
      ['ARTIST', 'Artist B'],
      ['ALBUM ARTIST', 'AlbumArtist'],
      ['DATE', '2024-05-01'],
      ['TRACKNUMBER', '3/12'],
      ['DISCNUMBER', '1/2'],
      ['BPM', '128'],
    ])
    const res = parseAudioHeaderDetailed(vorbis, '/music/map.flac')
    expect(res.fields.title).toBe('TrackTitle')
    expect(res.fields.artist).toBe('Artist A; Artist B')
    expect(res.fields.albumArtist).toBe('AlbumArtist')
    expect(res.fields.year).toBe(2024)
    expect(res.fields.releaseDate).toBe('2024-05-01')
    expect(res.fields.track).toBe(3)
    expect(res.fields.trackTotal).toBe(12)
    expect(res.fields.disc).toBe(1)
    expect(res.fields.discTotal).toBe(2)
    expect(res.fields.bpm).toBe(128)
    // 明细中仍逐条保留原始 ARTIST
    expect(res.entries.filter((e) => e.raw === 'ARTIST').map((e) => e.value)).toEqual(['Artist A', 'Artist B'])
  })

  it('VORBIS_COMMENT 块被截断时不吞半截标签', () => {
    const vorbis = makeFlacVorbis('libFLAC', [['TITLE', 'ShouldNotParse'], ['ARTIST', 'X']])
    // 块头声明 200 字节但缓冲只给 20 字节：块体截断，不应解析半截标签
    const data = catU8(
      asciiU8('fLaC'),
      new Uint8Array([0x84, 0x00, 0x00, 200]),
      vorbis.subarray(8, 28),
    )
    const res = parseAudioHeaderDetailed(data, '/music/truncated.flac')
    expect(res.fields.title).toBeUndefined()
  })
})

describe('多值艺术家合并（含逗号的单一名称）', () => {
  it('Earth, Wind & Fire 与第二个 ARTIST 合并不被逗号拆坏', () => {
    const vorbis = makeFlacVorbis('libFLAC', [
      ['TITLE', 'September'],
      ['ARTIST', 'Earth, Wind & Fire'],
      ['ARTIST', 'Sérgio Mendes'],
      ['GENRE', 'Funk, Soul'],
      ['GENRE', 'Disco'],
    ])
    const res = parseAudioHeaderDetailed(vorbis, '/music/comma.flac')
    expect(res.fields.artist).toBe('Earth, Wind & Fire; Sérgio Mendes')
    expect(res.fields.genre).toBe('Funk, Soul; Disco')
    // 明细逐条保留原始标签
    expect(res.entries.filter((e) => e.raw === 'ARTIST').map((e) => e.value))
      .toEqual(['Earth, Wind & Fire', 'Sérgio Mendes'])
  })

  it('重复相同艺术家只保留一份', () => {
    const vorbis = makeFlacVorbis('libFLAC', [
      ['ARTIST', 'Earth, Wind & Fire'],
      ['ARTIST', 'Earth, Wind & Fire'],
    ])
    const res = parseAudioHeaderDetailed(vorbis, '/music/dup.flac')
    expect(res.fields.artist).toBe('Earth, Wind & Fire')
    expect(res.entries.filter((e) => e.raw === 'ARTIST')).toHaveLength(1)
  })
})
