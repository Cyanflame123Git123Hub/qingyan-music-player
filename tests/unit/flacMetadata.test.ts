/**
 * FLAC 元数据定位共享工具单测（主/渲染同口径）
 */
import { describe, it, expect } from 'vitest'
import {
  FLAC_BLOCK_PICTURE,
  FLAC_BLOCK_STREAMINFO,
  FLAC_BLOCK_VORBIS_COMMENT,
  flacStartAfterId3v2,
  forEachFlacBlock,
  id3v2TagEnd,
  isFlacAt,
  readFlacBlockHeader,
  skipLeadingId3v2ForFlac,
} from '../../src/shared/flac-metadata'

const ascii = (s: string) => new Uint8Array(Array.from(s, (c) => c.charCodeAt(0)))
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let off = 0
  for (const p of parts) { out.set(p, off); off += p.length }
  return out
}
const block = (type: number, body: Uint8Array, last = false) =>
  concat(new Uint8Array([(last ? 0x80 : 0) | type, (body.length >> 16) & 0xff, (body.length >> 8) & 0xff, body.length & 0xff]), body)

describe('FLAC 元数据定位', () => {
  it('id3v2TagEnd 按同步安全整数计算，非法版本或非 ID3 返回 0', () => {
    const tag = concat(ascii('ID3'), new Uint8Array([3, 0, 0, 0x7f, 0x7f, 0x7f, 0x7f]), new Uint8Array(10))
    // 4 字节 syncsafe 上限 = 0x0fffffff（268435455），不溢出为负数
    expect(id3v2TagEnd(tag)).toBe(10 + 0x0fffffff)
    expect(id3v2TagEnd(ascii('ID3\x01\x00\x00\x00\x00\x00\x00'))).toBe(0)
    expect(id3v2TagEnd(ascii('fLaC'))).toBe(0)
  })

  it('flacStartAfterId3v2 仅识别 ID3v2 前缀 FLAC，不误判普通 MP3', () => {
    const id3 = concat(ascii('ID3'), new Uint8Array([3, 0, 0, 0, 0, 0, 12]), new Uint8Array(12))
    const flac = concat(ascii('fLaC'), block(FLAC_BLOCK_STREAMINFO, new Uint8Array(34)), block(FLAC_BLOCK_VORBIS_COMMENT, new Uint8Array(4), true))
    expect(flacStartAfterId3v2(concat(id3, flac))).toBe(id3.length)
    expect(flacStartAfterId3v2(concat(id3, ascii('MP3DATA')))).toBe(0)
    expect(flacStartAfterId3v2(flac)).toBe(0)
    expect(isFlacAt(skipLeadingId3v2ForFlac(concat(id3, flac)), 0)).toBe(true)
    expect(skipLeadingId3v2ForFlac(concat(id3, ascii('MP3DATA')))).toEqual(concat(id3, ascii('MP3DATA')))
  })

  it('forEachFlacBlock 逐块遍历并在 visit 返回 true 时提前停止', () => {
    const flac = concat(
      ascii('fLaC'),
      block(FLAC_BLOCK_STREAMINFO, new Uint8Array(34)),
      block(FLAC_BLOCK_PICTURE, new Uint8Array(100)),
      block(FLAC_BLOCK_VORBIS_COMMENT, new Uint8Array(8), true),
    )
    const seen: number[] = []
    const truncated = forEachFlacBlock(flac, 4, (h) => { seen.push(h.type); return h.type === FLAC_BLOCK_PICTURE })
    expect(truncated).toBe(false)
    expect(seen).toEqual([FLAC_BLOCK_STREAMINFO, FLAC_BLOCK_PICTURE])
  })

  it('readFlacBlockHeader 遇到长度越界返回 null（截断信号）', () => {
    const truncated = concat(ascii('fLaC'), new Uint8Array([0x80, 0x00, 0x10, 0x00]), new Uint8Array(4))
    expect(readFlacBlockHeader(truncated, 4)).toBeNull()
    expect(forEachFlacBlock(truncated, 4, () => false)).toBe(true)
  })
})
