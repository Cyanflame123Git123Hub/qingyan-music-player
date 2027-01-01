/**
 * 内嵌封面解析器单元测试（src/shared/embedded-cover.ts）
 *
 * 用合成字节构造各容器的最小合法结构，覆盖：
 * ID3v2.2/2.3/2.4 APIC/PIC、FLAC PICTURE、MP4 covr（前置 / 后置 moov）、
 * WMA WM/Picture、APEv2（头部 / 尾部，含 ID3v1 前置）、尾部 ID3v2、
 * WAV / AIFF / DFF / DSF 容器内的 ID3 chunk，以及损坏 / 非图片载荷的兜底。
 */

import { describe, it, expect } from 'vitest'
import { extractEmbeddedCover, extractEmbeddedCoverFromTail } from '../../src/shared/embedded-cover'

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x02])
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])

// ---------------------------------------------------------------------------
// 字节构造工具
// ---------------------------------------------------------------------------

function bytes(...vals: number[]): Uint8Array {
  return new Uint8Array(vals)
}

function cat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0)
  const out = new Uint8Array(total)
  let off = 0
  for (const p of parts) {
    out.set(p, off)
    off += p.length
  }
  return out
}

function ascii(s: string): Uint8Array {
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff
  return out
}

function utf16le(s: string): Uint8Array {
  const out = new Uint8Array(s.length * 2)
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    out[i * 2] = c & 0xff
    out[i * 2 + 1] = (c >> 8) & 0xff
  }
  return out
}

function be32(n: number): Uint8Array {
  return bytes((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff)
}

function le32(n: number): Uint8Array {
  return bytes(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff)
}

function be64(n: number): Uint8Array {
  const out = new Uint8Array(8)
  let v = n
  for (let i = 7; i >= 0; i--) {
    out[i] = v & 0xff
    v = Math.floor(v / 256)
  }
  return out
}

function le16(n: number): Uint8Array {
  return bytes(n & 0xff, (n >>> 8) & 0xff)
}

function syncsafe32(n: number): Uint8Array {
  return bytes((n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f)
}

// ---------------------------------------------------------------------------
// ID3v2 构造
// ---------------------------------------------------------------------------

function id3Frame(id: string, data: Uint8Array, version = 3): Uint8Array {
  const header = new Uint8Array(10)
  header.set(ascii(id), 0)
  if (version === 4) {
    header.set(syncsafe32(data.length), 4)
  } else {
    header.set(be32(data.length), 4)
  }
  return cat(header, data)
}

function id3v2Tag(frames: Uint8Array[], version = 3): Uint8Array {
  const body = cat(...frames)
  return cat(bytes(0x49, 0x44, 0x33, version, 0, 0), syncsafe32(body.length), body)
}

function apicFrame(
  image: Uint8Array,
  opts: { mime?: string; picType?: number; desc?: string; encoding?: number } = {},
): Uint8Array {
  const mime = opts.mime ?? 'image/jpeg'
  const picType = opts.picType ?? 3
  const desc = opts.desc ?? ''
  const encoding = opts.encoding ?? 0
  if (encoding === 1) {
    return id3Frame(
      'APIC',
      cat(
        bytes(1),
        ascii(mime),
        bytes(0),
        bytes(picType),
        bytes(0xff, 0xfe), // UTF-16LE BOM
        utf16le(desc),
        bytes(0, 0),
        image,
      ),
    )
  }
  return id3Frame(
    'APIC',
    cat(bytes(0), ascii(mime), bytes(0), bytes(picType), ascii(desc), bytes(0), image),
  )
}

/** ID3v2.2 PIC 帧（6 字节帧头） */
function picFrameV22(format: string, image: Uint8Array, picType = 3): Uint8Array {
  const data = cat(bytes(0), ascii(format), bytes(picType), bytes(0), image)
  const header = new Uint8Array(6)
  header.set(ascii('PIC'), 0)
  header[3] = (data.length >> 16) & 0xff
  header[4] = (data.length >> 8) & 0xff
  header[5] = data.length & 0xff
  return cat(header, data)
}

// ---------------------------------------------------------------------------
// 其他容器构造
// ---------------------------------------------------------------------------

function flacPictureBlock(
  image: Uint8Array,
  opts: { mime?: string; picType?: number; desc?: string } = {},
): Uint8Array {
  const mime = ascii(opts.mime ?? 'image/png')
  const desc = ascii(opts.desc ?? '')
  return cat(
    be32(opts.picType ?? 3),
    be32(mime.length),
    mime,
    be32(desc.length),
    desc,
    be32(500), be32(500), be32(24), be32(0), // width / height / depth / colors
    be32(image.length),
    image,
  )
}

function flacFile(picture: Uint8Array, paddingBytes = 0): Uint8Array {
  // STREAMINFO（type 0）占位 34 字节 + 可选 PADDING（type 1）+ PICTURE（type 6, last）
  const streamInfo = cat(bytes(0), bytes(0, 0, 34), new Uint8Array(34))
  const padding = paddingBytes > 0
    ? cat(bytes(0x01), bytes((paddingBytes >> 16) & 0xff, (paddingBytes >> 8) & 0xff, paddingBytes & 0xff), new Uint8Array(paddingBytes))
    : new Uint8Array(0)
  const picHeader = cat(
    bytes(0x80 | 6),
    bytes((picture.length >> 16) & 0xff, (picture.length >> 8) & 0xff, picture.length & 0xff),
  )
  return cat(ascii('fLaC'), streamInfo, padding, picHeader, picture)
}

function atom(type: string, payload: Uint8Array): Uint8Array {
  return cat(be32(8 + payload.length), ascii(type), payload)
}

function mp4WithCovr(cover: Uint8Array, dataKind = 13): Uint8Array {
  const dataAtom = atom('data', cat(be32(dataKind), be32(0), cover))
  const covr = atom('covr', dataAtom)
  const ilst = atom('ilst', covr)
  const meta = atom('meta', cat(bytes(0, 0, 0, 0), ilst))
  const udta = atom('udta', meta)
  const moov = atom('moov', udta)
  const ftyp = atom('ftyp', cat(ascii('M4A '), be32(0), ascii('isom')))
  return cat(ftyp, moov)
}

const ASF_HEADER_GUID = bytes(
  0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11, 0xa6, 0xd9, 0x00, 0xaa, 0x00, 0x62, 0xce, 0x6c,
)
const ASF_EXT_GUID = bytes(
  0x40, 0xa4, 0xd0, 0xd2, 0x07, 0xe3, 0xd2, 0x11, 0x97, 0xf0, 0x00, 0xa0, 0xc9, 0x5e, 0xa8, 0x50,
)

function asfFile(pictureValue: Uint8Array, name = 'WM/Picture'): Uint8Array {
  const desc = cat(
    le16(1), // descriptor count
    le16(name.length * 2),
    utf16le(name),
    le16(1), // value type = byte array
    le16(pictureValue.length),
    pictureValue,
  )
  const extObject = cat(ASF_EXT_GUID, le64(24 + desc.length), desc)
  const headerSize = 30 + extObject.length
  return cat(
    ASF_HEADER_GUID,
    le64(headerSize),
    le32(1), // object count
    bytes(0, 0), // reserved
    extObject,
  )
}

function le64(n: number): Uint8Array {
  const out = new Uint8Array(8)
  let v = n
  for (let i = 0; i < 8; i++) {
    out[i] = v & 0xff
    v = Math.floor(v / 256)
  }
  return out
}

function wmPictureValue(image: Uint8Array, picType = 3, mime = 'image/jpeg', desc = ''): Uint8Array {
  return cat(
    bytes(picType),
    le32(image.length),
    utf16le(mime),
    bytes(0, 0),
    utf16le(desc),
    bytes(0, 0),
    image,
  )
}

function apeItem(key: string, value: Uint8Array, flags = 0x2): Uint8Array {
  return cat(le32(value.length), le32(flags), ascii(key), bytes(0), value)
}

function apeTag(items: Uint8Array[], opts: { header?: boolean; footer?: boolean; version?: number } = {}): Uint8Array {
  const itemsBytes = cat(...items)
  const tagSize = itemsBytes.length + 32
  const version = opts.version ?? 2000
  const header = (): Uint8Array =>
    cat(ascii('APETAGEX'), le32(version), le32(tagSize), le32(items.length), le32(0), new Uint8Array(8))
  const footer = (): Uint8Array =>
    cat(ascii('APETAGEX'), le32(version), le32(tagSize), le32(items.length), le32(0), new Uint8Array(8))
  return cat(opts.header ? header() : new Uint8Array(0), itemsBytes, opts.footer ? footer() : new Uint8Array(0))
}

function riffChunk(id: string, body: Uint8Array): Uint8Array {
  const pad = body.length & 1 ? bytes(0) : new Uint8Array(0)
  return cat(ascii(id), le32(body.length), body, pad)
}

function wavFile(id3Tag: Uint8Array, dataLen = 64): Uint8Array {
  const fmt = riffChunk('fmt ', new Uint8Array(16))
  const data = riffChunk('data', new Uint8Array(dataLen))
  const id3 = riffChunk('id3 ', id3Tag)
  const body = cat(ascii('WAVE'), fmt, data, id3)
  return cat(ascii('RIFF'), le32(body.length), body)
}

function aiffFile(id3Tag: Uint8Array, ssndLen = 64): Uint8Array {
  const comm = cat(ascii('COMM'), be32(18), new Uint8Array(18))
  const ssnd = cat(ascii('SSND'), be32(ssndLen), new Uint8Array(ssndLen), new Uint8Array(ssndLen & 1))
  const id3Body = cat(ascii('ID3 '), be32(id3Tag.length), id3Tag, id3Tag.length & 1 ? bytes(0) : new Uint8Array(0))
  const body = cat(ascii('AIFF'), comm, ssnd, id3Body)
  return cat(ascii('FORM'), be32(body.length), body)
}

function dffFile(id3Tag: Uint8Array): Uint8Array {
  const prop = cat(ascii('PROP'), be64(4), ascii('SND '))
  const dsd = cat(ascii('DSD '), be64(64), new Uint8Array(64))
  const id3 = cat(ascii('ID3 '), be64(id3Tag.length), id3Tag, id3Tag.length & 1 ? bytes(0) : new Uint8Array(0))
  const body = cat(ascii('DSD '), prop, dsd, id3)
  return cat(ascii('FRM8'), be64(body.length), body)
}

function dsfFile(id3Tag: Uint8Array, pointer = 64): Uint8Array {
  const header = cat(
    ascii('DSD '),
    le64(28),
    le64(pointer + id3Tag.length),
    le64(pointer), // offset 20: ID3v2 指针
  )
  const pad = new Uint8Array(pointer - header.length)
  return cat(header, pad, id3Tag)
}

// ---------------------------------------------------------------------------
// 测试
// ---------------------------------------------------------------------------

describe('embedded-cover 解析器', () => {
  describe('ID3v2 APIC / PIC', () => {
    it('ID3v2.3 APIC 解析出 JPEG 封面、MIME、来源与描述', () => {
      const tag = id3v2Tag([
        id3Frame('TIT2', cat(bytes(0), ascii('Song'))),
        apicFrame(JPEG, { desc: 'front cover' }),
      ])
      const cover = extractEmbeddedCover(tag, '/music/a.mp3')
      expect(cover).not.toBeNull()
      expect(cover!.source).toBe('ID3v2')
      expect(cover!.mime).toBe('image/jpeg')
      expect(cover!.ext).toBe('jpg')
      expect(cover!.description).toBe('front cover')
      expect(Array.from(cover!.data)).toEqual(Array.from(JPEG))
    })

    it('ID3v2.4 使用 syncsafe 帧长度也能解析（PNG）', () => {
      const tag = id3v2Tag([apicFrame(PNG, { mime: 'image/png', picType: 3 })], 4)
      const cover = extractEmbeddedCover(tag, '/music/a.mp3')
      expect(cover?.ext).toBe('png')
      expect(cover?.mime).toBe('image/png')
      expect(Array.from(cover!.data)).toEqual(Array.from(PNG))
    })

    it('ID3v2.2 PIC 帧（3 字节格式标识）可解析', () => {
      const body = picFrameV22('JPG', JPEG)
      const header = cat(bytes(0x49, 0x44, 0x33, 2, 0, 0), syncsafe32(body.length))
      const cover = extractEmbeddedCover(cat(header, body), '/music/a.mp3')
      expect(cover?.mime).toBe('image/jpeg')
      expect(Array.from(cover!.data)).toEqual(Array.from(JPEG))
    })

    it('同一标签多张封面时优先正面封面（picType=3）', () => {
      const tag = id3v2Tag([
        apicFrame(PNG, { mime: 'image/png', picType: 0 }),
        apicFrame(JPEG, { mime: 'image/jpeg', picType: 3 }),
      ])
      const cover = extractEmbeddedCover(tag, '/music/a.mp3')
      expect(cover?.ext).toBe('jpg')
    })

    it('UTF-16 描述（encoding=1）不会让图片起点错位', () => {
      const tag = id3v2Tag([apicFrame(JPEG, { encoding: 1, desc: '封面' })])
      const cover = extractEmbeddedCover(tag, '/music/a.mp3')
      expect(cover).not.toBeNull()
      expect(Array.from(cover!.data)).toEqual(Array.from(JPEG))
      expect(cover!.description).toBe('封面')
    })

    it('截断的 APIC 帧（图片字节未完整读入）返回 null', () => {
      const tag = id3v2Tag([apicFrame(JPEG)])
      const truncated = tag.subarray(0, tag.length - 4)
      expect(extractEmbeddedCover(truncated, '/music/a.mp3')).toBeNull()
    })
  })

  describe('FLAC PICTURE', () => {
    it('解析 FLAC PICTURE 块并按其声明的 MIME 回退识别', () => {
      const pic = flacPictureBlock(PNG, { mime: 'image/png', desc: 'cover' })
      const cover = extractEmbeddedCover(flacFile(pic), '/music/a.flac')
      expect(cover?.source).toBe('FLAC')
      expect(cover?.mime).toBe('image/png')
      expect(Array.from(cover!.data)).toEqual(Array.from(PNG))
    })

    it('PICTURE 块在较大 PADDING 之后仍能解析', () => {
      const pic = flacPictureBlock(JPEG, { mime: 'image/jpeg' })
      const cover = extractEmbeddedCover(flacFile(pic, 4096), '/music/a.flac')
      expect(cover?.ext).toBe('jpg')
    })
  })

  describe('MP4 covr', () => {
    it('解析 moov → udta → meta → ilst → covr → data（JPEG）', () => {
      const cover = extractEmbeddedCover(mp4WithCovr(JPEG, 13), '/music/a.m4a')
      expect(cover?.source).toBe('MP4')
      expect(cover?.mime).toBe('image/jpeg')
      expect(Array.from(cover!.data)).toEqual(Array.from(JPEG))
    })

    it('真 PNG 字节即使声明为 JPEG（type=13）也按魔数判定为 png', () => {
      const cover = extractEmbeddedCover(mp4WithCovr(PNG, 13), '/music/a.m4a')
      expect(cover?.mime).toBe('image/png')
      expect(cover?.ext).toBe('png')
    })

    it('moov 后置时 extractEmbeddedCoverFromTail 可按魔数定位并解析', () => {
      const ftyp = atom('ftyp', cat(ascii('M4A '), be32(0), ascii('isom')))
      const mdat = atom('mdat', new Uint8Array(2048))
      const full = mp4WithCovr(JPEG)
      // 从完整 MP4 中截出 moov atom（含 4 字节 size），模拟 moov 后置布局
      const moovIdx = findAscii(full, 'moov')
      const moovPart = full.subarray(moovIdx - 4)
      const tail = cat(ftyp, mdat, moovPart)
      expect(findAscii(tail, 'ftyp')).toBe(4)
      const cover = extractEmbeddedCoverFromTail(tail, '/music/a.m4a')
      expect(cover?.source).toBe('MP4')
      expect(Array.from(cover!.data)).toEqual(Array.from(JPEG))
    })
  })

  describe('WMA WM/Picture', () => {
    it('解析 ASF 扩展内容描述中的 WM/Picture', () => {
      const value = wmPictureValue(JPEG, 3, 'image/jpeg', 'front')
      const cover = extractEmbeddedCover(asfFile(value), '/music/a.wma')
      expect(cover?.source).toBe('ASF')
      expect(cover?.mime).toBe('image/jpeg')
      expect(cover?.description).toBe('front')
      expect(Array.from(cover!.data)).toEqual(Array.from(JPEG))
    })

    it('多张 WM/Picture 时优先 picType=3', () => {
      const back = wmPictureValue(PNG, 4, 'image/png')
      const front = wmPictureValue(JPEG, 3, 'image/jpeg')
      const desc = cat(
        le16(2),
        le16(20), utf16le('WM/Picture'), le16(1), le16(back.length), back,
        le16(20), utf16le('WM/Picture'), le16(1), le16(front.length), front,
      )
      const extObject = cat(ASF_EXT_GUID, le64(24 + desc.length), desc)
      const file = cat(
        ASF_HEADER_GUID,
        le64(30 + extObject.length),
        le32(1),
        bytes(0, 0),
        extObject,
      )
      const cover = extractEmbeddedCover(file, '/music/a.wma')
      expect(cover?.ext).toBe('jpg')
    })
  })

  describe('APEv2 Cover Art', () => {
    const coverValue = (name = 'front.jpg') => cat(ascii(name), bytes(0), JPEG)

    it('头部 APEv2（APETAGEX header + items + footer）可解析 Cover Art (Front)', () => {
      const tag = apeTag(
        [apeItem('Title', ascii('Song')), apeItem('Cover Art (Front)', coverValue())],
        { header: true, footer: true },
      )
      const cover = extractEmbeddedCover(tag, '/music/a.ape')
      expect(cover?.source).toBe('APEv2')
      expect(cover?.ext).toBe('jpg')
      expect(Array.from(cover!.data)).toEqual(Array.from(JPEG))
    })

    it('尾部 APEv2 可解析（Cover Art (Front) / (Back) 均识别，正面优先）', () => {
      const tag = apeTag(
        [
          apeItem('Cover Art (Back)', cat(ascii('back.png'), bytes(0), PNG)),
          apeItem('Cover Art (Front)', coverValue()),
        ],
        { footer: true },
      )
      const cover = extractEmbeddedCoverFromTail(tag, '/music/a.wv')
      expect(cover?.ext).toBe('jpg')
      expect(Array.from(cover!.data)).toEqual(Array.from(JPEG))
    })

    it('APEv2 尾部标签后紧跟 ID3v1 时仍能定位 footer', () => {
      const tag = apeTag([apeItem('Cover Art (Front)', coverValue())], { footer: true })
      const id3v1 = new Uint8Array(128)
      id3v1.set(ascii('TAG'), 0)
      const cover = extractEmbeddedCoverFromTail(cat(tag, id3v1), '/music/a.ape')
      expect(cover?.source).toBe('APEv2')
      expect(cover?.ext).toBe('jpg')
    })
  })

  describe('尾部 ID3v2 与容器内 ID3 chunk', () => {
    const tag = id3v2Tag([apicFrame(JPEG)])

    it('extractEmbeddedCoverFromTail 从尾部数据中找到 ID3v2 封面（DSF / AIFF 场景）', () => {
      const tail = cat(new Uint8Array(256), tag)
      const cover = extractEmbeddedCoverFromTail(tail, '/music/a.dsf')
      expect(cover?.source).toBe('ID3v2')
      expect(Array.from(cover!.data)).toEqual(Array.from(JPEG))
    })

    it('WAV 的 id3 chunk 可解析（头部窗口内）', () => {
      const cover = extractEmbeddedCover(wavFile(tag), '/music/a.wav')
      expect(cover?.source).toBe('ID3v2')
      expect(cover?.ext).toBe('jpg')
    })

    it('AIFF 的 ID3 chunk 可解析', () => {
      const cover = extractEmbeddedCover(aiffFile(tag), '/music/a.aiff')
      expect(Array.from(cover!.data)).toEqual(Array.from(JPEG))
    })

    it('DFF 的 ID3 chunk 可解析', () => {
      const cover = extractEmbeddedCover(dffFile(tag), '/music/a.dff')
      expect(Array.from(cover!.data)).toEqual(Array.from(JPEG))
    })

    it('DSF 按头部 ID3 指针定位标签', () => {
      const cover = extractEmbeddedCover(dsfFile(tag), '/music/a.dsf')
      expect(Array.from(cover!.data)).toEqual(Array.from(JPEG))
    })
  })

  describe('兜底与边界', () => {
    it('无封面的普通音频数据返回 null', () => {
      const junk = cat(ascii('ID3'), bytes(3, 0, 0, 0, 0, 0, 0), new Uint8Array(128))
      expect(extractEmbeddedCover(junk, '/music/a.mp3')).toBeNull()
    })

    it('APIC 载荷不是可识别位图时返回 null（不写坏封面）', () => {
      const tag = id3v2Tag([apicFrame(ascii('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), { mime: 'image/svg+xml' })])
      expect(extractEmbeddedCover(tag, '/music/a.mp3')).toBeNull()
    })

    it('空数据 / 过短数据返回 null', () => {
      expect(extractEmbeddedCover(new Uint8Array(0), '/music/a.mp3')).toBeNull()
      expect(extractEmbeddedCover(bytes(1, 2, 3), '/music/a.mp3')).toBeNull()
      expect(extractEmbeddedCoverFromTail(bytes(1, 2, 3), '/music/a.mp3')).toBeNull()
    })
  })
})

/** 在字节数组中查找 ASCII 子串首次出现位置（测试辅助） */
function findAscii(data: Uint8Array, text: string): number {
  const pat = ascii(text)
  for (let i = 0; i + pat.length <= data.length; i++) {
    let ok = true
    for (let j = 0; j < pat.length; j++) {
      if (data[i + j] !== pat[j]) { ok = false; break }
    }
    if (ok) return i
  }
  return -1
}
