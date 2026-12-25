/** M2：歌词文本编码嗅探单测 */

import { describe, it, expect } from 'vitest'
import { decodeLyricBuffer } from '@main/lyrics/textDecode'

const SAMPLE = '[ti:起风了]\n[00:01.00]这一路上走走停停\n'

// Node small-icu 下 Buffer.from(..., 'gbk') 不可用，直接用 GBK 字节样本：[00:01.00]你好
const GBK_SAMPLE = new Uint8Array([
  0x5b, 0x30, 0x30, 0x3a, 0x30, 0x31, 0x2e, 0x30, 0x30, 0x5d, 0xc4, 0xe3, 0xba, 0xc3,
])

function utf16leBytes(text: string, bom = true): Uint8Array {
  const body = Buffer.from(text, 'utf16le')
  return bom ? new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), body])) : new Uint8Array(body)
}

function utf16beBytes(text: string, bom = true): Uint8Array {
  const le = Buffer.from(text, 'utf16le')
  const swapped = Buffer.alloc(le.length)
  for (let i = 0; i + 1 < le.length; i += 2) {
    swapped[i] = le[i + 1]
    swapped[i + 1] = le[i]
  }
  return bom ? new Uint8Array(Buffer.concat([Buffer.from([0xfe, 0xff]), swapped])) : new Uint8Array(swapped)
}

describe('decodeLyricBuffer', () => {
  it('UTF-8 与 UTF-8 BOM', () => {
    expect(decodeLyricBuffer(new TextEncoder().encode(SAMPLE))).toBe(SAMPLE)
    expect(decodeLyricBuffer(new Uint8Array(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(SAMPLE, 'utf-8')])))).toBe(SAMPLE)
  })

  it('UTF-16LE（含 BOM 与无 BOM 启发式）', () => {
    expect(decodeLyricBuffer(utf16leBytes(SAMPLE, true))).toBe(SAMPLE)
    expect(decodeLyricBuffer(utf16leBytes(SAMPLE, false))).toBe(SAMPLE)
  })

  it('UTF-16BE（含 BOM 与无 BOM 启发式）', () => {
    expect(decodeLyricBuffer(utf16beBytes(SAMPLE, true))).toBe(SAMPLE)
    expect(decodeLyricBuffer(utf16beBytes(SAMPLE, false))).toBe(SAMPLE)
  })

  it('GBK 中文歌词不乱码', () => {
    expect(decodeLyricBuffer(GBK_SAMPLE)).toBe('[00:01.00]你好')
  })

  it('空字节返回空串', () => {
    expect(decodeLyricBuffer(new Uint8Array(0))).toBe('')
  })
})
