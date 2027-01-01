/**
 * 主进程内嵌封面提取与缓存测试（src/main/embedded-cover.ts）
 *
 * 使用真实临时文件覆盖各容器的定向读取路径：
 * 大 ID3v2 标签扩展读取、FLAC 大 PADDING 后 PICTURE、MP4 moov 后置、
 * APEv2 尾部标签、WAV data 之后的 id3 chunk、DSF 指针跳转，
 * 以及缓存复用 / 源文件更新后失效 / 无封面空标记 / 级联清理。
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, statSync, utimesSync, readdirSync, mkdirSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import {
  extractEmbeddedCoverToCache,
  removeEmbeddedCoverCache,
  EMBEDDED_COVER_SUBDIR,
} from '@main/embedded-cover'

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x02])
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])

function bytes(...vals: number[]): Uint8Array {
  return new Uint8Array(vals)
}
function cat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0)
  const out = new Uint8Array(total)
  let off = 0
  for (const p of parts) { out.set(p, off); off += p.length }
  return out
}
function ascii(s: string): Uint8Array {
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff
  return out
}
function be32(n: number): Uint8Array {
  return bytes((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff)
}
function le32(n: number): Uint8Array {
  return bytes(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff)
}
function le64(n: number): Uint8Array {
  const out = new Uint8Array(8)
  let v = n
  for (let i = 0; i < 8; i++) { out[i] = v & 0xff; v = Math.floor(v / 256) }
  return out
}
function syncsafe32(n: number): Uint8Array {
  return bytes((n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f)
}
function id3Frame(id: string, data: Uint8Array): Uint8Array {
  return cat(ascii(id), be32(data.length), bytes(0, 0), data)
}
function id3v2Tag(frames: Uint8Array[]): Uint8Array {
  const body = cat(...frames)
  return cat(bytes(0x49, 0x44, 0x33, 3, 0, 0), syncsafe32(body.length), body)
}
function apicFrame(image: Uint8Array, mime = 'image/jpeg', picType = 3): Uint8Array {
  return id3Frame('APIC', cat(bytes(0), ascii(mime), bytes(0), bytes(picType), bytes(0), image))
}
function atom(type: string, payload: Uint8Array): Uint8Array {
  return cat(be32(8 + payload.length), ascii(type), payload)
}
function flacPictureBlock(image: Uint8Array): Uint8Array {
  const mime = ascii('image/png')
  return cat(be32(3), be32(mime.length), mime, be32(0), be32(1), be32(1), be32(24), be32(0), be32(image.length), image)
}
function riffChunk(id: string, body: Uint8Array): Uint8Array {
  const pad = body.length & 1 ? bytes(0) : new Uint8Array(0)
  return cat(ascii(id), le32(body.length), body, pad)
}

let root = ''
let coversDir = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'qy-embedded-cover-'))
  coversDir = join(root, 'covers')
  mkdirSync(coversDir, { recursive: true })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function writeAudio(name: string, data: Uint8Array): string {
  const full = join(root, name)
  writeFileSync(full, data)
  return full
}

function embeddedDir(): string {
  return join(coversDir, EMBEDDED_COVER_SUBDIR)
}

describe('主进程内嵌封面提取与缓存', () => {
  it('大 ID3v2 标签（封面位于 64KB 之后）按 tagSize 扩展读取并落盘缓存', async () => {
    const tag = id3v2Tag([
      id3Frame('PRIV', new Uint8Array(70 * 1024)),
      apicFrame(JPEG),
    ])
    const file = writeAudio('big-tag.mp3', cat(tag, new Uint8Array(1024)))
    const result = await extractEmbeddedCoverToCache(file, 'song_big', coversDir)
    expect(result).toBe(join(embeddedDir(), 'song_big.jpg'))
    expect(existsSync(result!)).toBe(true)
    expect(Array.from(readFileSync(result!))).toEqual(Array.from(JPEG))
  })

  it('FLAC 的 PICTURE 块位于 64KB 之后（大 PADDING）仍能提取', async () => {
    const padding = new Uint8Array(70 * 1024)
    const pic = flacPictureBlock(PNG)
    const flac = cat(
      ascii('fLaC'),
      bytes(0x00), bytes(0, 0, 34), new Uint8Array(34), // STREAMINFO
      bytes(0x01), bytes((padding.length >> 16) & 0xff, (padding.length >> 8) & 0xff, padding.length & 0xff), padding,
      bytes(0x80 | 6), bytes((pic.length >> 16) & 0xff, (pic.length >> 8) & 0xff, pic.length & 0xff), pic,
    )
    const file = writeAudio('large.flac', flac)
    const result = await extractEmbeddedCoverToCache(file, 'song_flac', coversDir)
    expect(result).toBe(join(embeddedDir(), 'song_flac.png'))
    expect(Array.from(readFileSync(result!))).toEqual(Array.from(PNG))
  })

  it('MP4 moov 后置（mdat 占 100KB）按顶层 atom 定位 moov 并提取 covr', async () => {
    const dataAtom = atom('data', cat(be32(13), be32(0), JPEG))
    const moov = atom('moov', atom('udta', atom('meta', cat(bytes(0, 0, 0, 0), atom('ilst', atom('covr', dataAtom))))))
    const mp4 = cat(
      atom('ftyp', cat(ascii('M4A '), be32(0), ascii('isom'))),
      atom('mdat', new Uint8Array(100 * 1024)),
      moov,
    )
    const file = writeAudio('tail-moov.m4a', mp4)
    const result = await extractEmbeddedCoverToCache(file, 'song_m4a', coversDir)
    expect(result).toBe(join(embeddedDir(), 'song_m4a.jpg'))
    expect(Array.from(readFileSync(result!))).toEqual(Array.from(JPEG))
  })

  it('APEv2 尾部标签（WavPack）按 footer tagSize 精确读取 Cover Art (Front)', async () => {
    const value = cat(ascii('front.jpg'), bytes(0), JPEG)
    const item = cat(le32(value.length), le32(2), ascii('Cover Art (Front)'), bytes(0), value)
    const tagSize = item.length + 32
    const footer = cat(ascii('APETAGEX'), le32(2000), le32(tagSize), le32(1), le32(0), new Uint8Array(8))
    const file = writeAudio('song.wv', cat(ascii('wvpk'), new Uint8Array(100 * 1024), item, footer))
    const result = await extractEmbeddedCoverToCache(file, 'song_wv', coversDir)
    expect(result).toBe(join(embeddedDir(), 'song_wv.jpg'))
    expect(Array.from(readFileSync(result!))).toEqual(Array.from(JPEG))
  })

  it('WAV 的 id3 chunk 位于大 data chunk 之后时按 chunk 头 seek 定位', async () => {
    const id3 = riffChunk('id3 ', id3v2Tag([apicFrame(JPEG)]))
    const body = cat(
      ascii('WAVE'),
      riffChunk('fmt ', new Uint8Array(16)),
      riffChunk('data', new Uint8Array(100 * 1024)),
      id3,
    )
    const file = writeAudio('tail-tag.wav', cat(ascii('RIFF'), le32(body.length), body))
    const result = await extractEmbeddedCoverToCache(file, 'song_wav', coversDir)
    expect(result).toBe(join(embeddedDir(), 'song_wav.jpg'))
    expect(Array.from(readFileSync(result!))).toEqual(Array.from(JPEG))
  })

  it('DSF 按头部 offset 20 的 ID3 指针跳转读取尾部标签封面', async () => {
    const tag = id3v2Tag([apicFrame(JPEG)])
    const pointer = 70 * 1024
    const header = cat(ascii('DSD '), le64(28), le64(pointer + tag.length), le64(pointer))
    const file = writeAudio('pointer.dsf', cat(header, new Uint8Array(pointer - header.length), tag))
    const result = await extractEmbeddedCoverToCache(file, 'song_dsf', coversDir)
    expect(result).toBe(join(embeddedDir(), 'song_dsf.jpg'))
    expect(Array.from(readFileSync(result!))).toEqual(Array.from(JPEG))
  })

  it('无内嵌封面时返回 null 并写入 .none 空标记；重复调用仍返回 null', async () => {
    const file = writeAudio('plain.mp3', id3v2Tag([id3Frame('TIT2', cat(bytes(3), ascii('No Cover')))]))
    expect(await extractEmbeddedCoverToCache(file, 'song_none', coversDir)).toBeNull()
    expect(existsSync(join(embeddedDir(), 'song_none.none'))).toBe(true)
    expect(await extractEmbeddedCoverToCache(file, 'song_none', coversDir)).toBeNull()
    // 不应留下图片文件
    expect(readdirSync(embeddedDir()).filter((n) => n.startsWith('song_none.'))).toEqual(['song_none.none'])
  })

  it('缓存命中直接复用；源文件更新（mtime 变新）后缓存失效并重新提取', async () => {
    const file = writeAudio('cache.mp3', id3v2Tag([apicFrame(JPEG)]))
    const first = await extractEmbeddedCoverToCache(file, 'song_cache', coversDir)
    expect(first).toContain('song_cache.jpg')
    const firstMtime = statSync(file).mtime

    // 源文件内容换成 PNG 但 mtime 保持不变 → 应命中旧缓存（仍是 JPEG）
    writeFileSync(file, id3v2Tag([apicFrame(PNG, 'image/png')]))
    utimesSync(file, firstMtime, firstMtime)
    const second = await extractEmbeddedCoverToCache(file, 'song_cache', coversDir)
    expect(second).toBe(first)
    expect(Array.from(readFileSync(second!))).toEqual(Array.from(JPEG))

    // 源文件 mtime 更新 → 缓存失效，重新提取为 PNG（旧 jpg 缓存被清理）
    const future = new Date(Date.now() + 5000)
    utimesSync(file, future, future)
    const third = await extractEmbeddedCoverToCache(file, 'song_cache', coversDir)
    expect(third).toBe(join(embeddedDir(), 'song_cache.png'))
    expect(Array.from(readFileSync(third!))).toEqual(Array.from(PNG))
    expect(existsSync(join(embeddedDir(), 'song_cache.jpg'))).toBe(false)
  })

  it('非法 songId 或缺失文件返回 null', async () => {
    const file = writeAudio('ok.mp3', id3v2Tag([apicFrame(JPEG)]))
    expect(await extractEmbeddedCoverToCache(file, '../evil', coversDir)).toBeNull()
    expect(await extractEmbeddedCoverToCache(file, 'a/b', coversDir)).toBeNull()
    expect(await extractEmbeddedCoverToCache(join(root, 'missing.mp3'), 'song_x', coversDir)).toBeNull()
  })

  it('removeEmbeddedCoverCache 只清理指定 songId 的缓存（含空标记）', async () => {
    const file = writeAudio('multi.mp3', id3v2Tag([apicFrame(JPEG)]))
    await extractEmbeddedCoverToCache(file, 'song_a', coversDir)
    await extractEmbeddedCoverToCache(file, 'song_b', coversDir)
    const noCover = writeAudio('nocover.mp3', id3v2Tag([]))
    await extractEmbeddedCoverToCache(noCover, 'song_c', coversDir)
    expect(readdirSync(embeddedDir()).sort()).toEqual(['song_a.jpg', 'song_b.jpg', 'song_c.none'])
    await removeEmbeddedCoverCache(['song_a', 'song_c', '../evil'], coversDir)
    expect(readdirSync(embeddedDir())).toEqual(['song_b.jpg'])
  })
})

describe('FLAC 按块 seek 与负缓存语义', () => {
  it('ID3v2 前缀 FLAC + 大 PADDING 后的 PICTURE 块仍能提取', async () => {
    const padding = new Uint8Array(70 * 1024)
    const pic = flacPictureBlock(JPEG)
    const flac = cat(
      ascii('fLaC'),
      bytes(0x00), bytes(0, 0, 34), new Uint8Array(34),
      bytes(0x01), bytes((padding.length >> 16) & 0xff, (padding.length >> 8) & 0xff, padding.length & 0xff), padding,
      bytes(0x80 | 6), bytes((pic.length >> 16) & 0xff, (pic.length >> 8) & 0xff, pic.length & 0xff), pic,
    )
    const tagged = cat(id3v2Tag([]), flac)
    const file = writeAudio('id3-prefixed.flac', tagged)
    const result = await extractEmbeddedCoverToCache(file, 'song_id3flac', coversDir)
    expect(result).toBe(join(embeddedDir(), 'song_id3flac.jpg'))
    expect(Array.from(readFileSync(result!))).toEqual(Array.from(JPEG))
  })

  it('PICTURE 超过 4MB 仍按块头 seek 提取（不落入 4MB 盲读上限与 .none 负缓存）', async () => {
    const bigImage = cat(
      JPEG,
      new Uint8Array(4 * 1024 * 1024 + 64 * 1024),
      bytes(0xff, 0xd9),
    )
    const pic = flacPictureBlock(bigImage)
    const flac = cat(
      ascii('fLaC'),
      bytes(0x00), bytes(0, 0, 34), new Uint8Array(34),
      bytes(0x80 | 6), bytes((pic.length >> 16) & 0xff, (pic.length >> 8) & 0xff, pic.length & 0xff), pic,
    )
    const file = writeAudio('bigpic.flac', flac)
    const result = await extractEmbeddedCoverToCache(file, 'song_bigpic', coversDir)
    expect(result).toBe(join(embeddedDir(), 'song_bigpic.jpg'))
    expect(statSync(result!).size).toBe(bigImage.length)
    expect(existsSync(join(embeddedDir(), 'song_bigpic.none'))).toBe(false)
  })

  it('元数据块截断时不写 .none 负缓存，补齐后可重试提取', async () => {
    const pic = flacPictureBlock(PNG)
    const full = cat(
      ascii('fLaC'),
      bytes(0x00), bytes(0, 0, 34), new Uint8Array(34),
      bytes(0x80 | 6), bytes((pic.length >> 16) & 0xff, (pic.length >> 8) & 0xff, pic.length & 0xff), pic,
    )
    const file = writeAudio('truncated.flac', full.subarray(0, full.length - 16))
    expect(await extractEmbeddedCoverToCache(file, 'song_retry', coversDir)).toBeNull()
    expect(existsSync(join(embeddedDir(), 'song_retry.none'))).toBe(false)

    writeFileSync(file, full)
    const result = await extractEmbeddedCoverToCache(file, 'song_retry', coversDir)
    expect(result).toBe(join(embeddedDir(), 'song_retry.png'))
    expect(Array.from(readFileSync(result!))).toEqual(Array.from(PNG))
  })
})
