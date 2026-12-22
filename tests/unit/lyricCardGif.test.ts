import { describe, it, expect } from 'vitest'
import sharp from 'sharp'
import { buildAdaptivePalette, encodeGif, loopFrameOrder, lzwEncode, type GifFrame } from '@/utils/lyricCardGif'
import { LYRIC_CARD_SIZES, LYRIC_CARD_SIZE_IDS, getLyricCardDimensions } from '@/utils/lyricCard'

/** 与编码器对应的最小 LZW 解码器，用于往返校验码流正确性 */
function decodeLzw(payload: Uint8Array, minCodeSize = 8): number[] {
  const bytes: number[] = []
  let i = 1
  while (i < payload.length) {
    const len = payload[i++]
    if (len === 0) break
    for (let j = 0; j < len; j++) bytes.push(payload[i++])
  }
  const clear = 1 << minCodeSize
  const end = clear + 1
  let codeSize = minCodeSize + 1
  let nextCode = end + 1
  let dict: number[][] = []
  const reset = () => {
    dict = []
    for (let k = 0; k < clear; k++) dict[k] = [k]
    dict[clear] = []
    dict[end] = []
    codeSize = minCodeSize + 1
    nextCode = end + 1
  }
  reset()
  let bitPos = 0
  const readCode = () => {
    let code = 0
    for (let b = 0; b < codeSize; b++) {
      const byte = bytes[bitPos >> 3]
      code |= (((byte ?? 0) >> (bitPos & 7)) & 1) << b
      bitPos++
    }
    return code
  }
  const out: number[] = []
  let prev: number[] | null = null
  for (let guard = 0; guard < 100000; guard++) {
    const code = readCode()
    if (code === clear) { reset(); prev = null; continue }
    if (code === end) break
    const entry: number[] = dict[code] ?? (prev ? [...prev, prev[0]] : [])
    out.push(...entry)
    if (prev && nextCode < 4096) {
      dict[nextCode++] = [...prev, entry[0]]
      if (nextCode >= (1 << codeSize) && codeSize < 12) codeSize++
    }
    prev = entry
  }
  return out
}

describe('歌词卡片比例定义', () => {
  it('覆盖 9:16 / 3:4 / 4:3 / 16:9 / 1:1 五种常见尺寸', () => {
    expect(LYRIC_CARD_SIZE_IDS).toEqual(['1:1', '9:16', '3:4', '4:3', '16:9'])
    expect(LYRIC_CARD_SIZES['9:16']).toEqual({ label: '9:16 竖屏', width: 1080, height: 1920 })
    expect(LYRIC_CARD_SIZES['3:4']).toEqual({ label: '3:4 竖版', width: 1080, height: 1440 })
    expect(LYRIC_CARD_SIZES['4:3']).toEqual({ label: '4:3 横屏', width: 1440, height: 1080 })
    expect(LYRIC_CARD_SIZES['16:9']).toEqual({ label: '16:9 宽屏', width: 1920, height: 1080 })
    expect(getLyricCardDimensions('unknown')).toEqual(LYRIC_CARD_SIZES['1:1'])
  })
})

describe('歌词动图卡 GIF89a 编码', () => {
  it('LZW 码流可无损往返（含重复串触发字典增长）', () => {
    const pattern = new Uint8Array(1200)
    for (let i = 0; i < pattern.length; i++) pattern[i] = (i * 7) % 216
    for (let i = 0; i < 400; i++) pattern[i] = 42
    expect(decodeLzw(lzwEncode(pattern, 8))).toEqual(Array.from(pattern))
  })

  it('输出合法 GIF89a 头、全局色表、Netscape 循环扩展与帧数据', () => {
    const frame: GifFrame = { width: 4, height: 3, rgba: new Uint8ClampedArray(4 * 3 * 4).fill(255) }
    const url = encodeGif([frame, frame], 10)
    expect(url.startsWith('data:image/gif;base64,')).toBe(true)
    const buf = Buffer.from(url.slice('data:image/gif;base64,'.length), 'base64')
    expect(buf.subarray(0, 6).toString('ascii')).toBe('GIF89a')
    expect(buf.readUInt16LE(6)).toBe(4)
    expect(buf.readUInt16LE(8)).toBe(3)
    expect(buf[10]).toBe(0xf7) // 全局色表 256 项
    expect(buf.subarray(13, 13 + 768).length).toBe(768)
    expect(buf.includes(Buffer.from('NETSCAPE2.0', 'ascii'))).toBe(true)
    // 两个 Graphic Control Extension + 两个 Image Descriptor + Trailer
    expect(buf.filter((b) => b === 0x2c).length).toBeGreaterThanOrEqual(2)
    expect(buf[buf.length - 1]).toBe(0x3b)
  })

  it('生成的 GIF 可被真实图像解码器正确解析（帧数与像素）', async () => {
    const rgba = new Uint8ClampedArray(4 * 3 * 4)
    for (let i = 0; i < 4 * 3; i++) {
      rgba[i * 4] = 255 // R
      rgba[i * 4 + 1] = 0
      rgba[i * 4 + 2] = 0
      rgba[i * 4 + 3] = 255
    }
    const url = encodeGif([{ width: 4, height: 3, rgba }, { width: 4, height: 3, rgba }], 10)
    const buf = Buffer.from(url.slice('data:image/gif;base64,'.length), 'base64')
    const meta = await sharp(buf, { animated: true }).metadata()
    expect(meta.format).toBe('gif')
    expect(meta.width).toBe(4)
    expect(meta.pageHeight).toBe(3)
    expect(meta.pages).toBe(2)
    const { data } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    expect([...data.subarray(0, 4)]).toEqual([255, 0, 0, 255])
  })

  it('空帧或非法尺寸返回空', () => {
    expect(encodeGif([])).toBe('')
    expect(encodeGif([{ width: 0, height: 10, rgba: new Uint8ClampedArray(0) }])).toBe('')
  })
})

describe('歌词动图卡效果优化（自适应调色板 / 无缝循环）', () => {
  it('自适应调色板保留渐变细节：真解码后平均误差远小于固定 6×6×6 色立方', async () => {
    const w = 64
    const h = 4
    const rgba = new Uint8ClampedArray(w * h * 4)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = (y * w + x) * 4
        rgba[p] = Math.round((x / (w - 1)) * 200) + 20
        rgba[p + 1] = Math.round((y / (h - 1)) * 60) + 40
        rgba[p + 2] = Math.round((x / (w - 1)) * 40) + 100
        rgba[p + 3] = 255
      }
    }
    const url = encodeGif([{ width: w, height: h, rgba }], 10)
    const buf = Buffer.from(url.slice('data:image/gif;base64,'.length), 'base64')
    const { data } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    let maxErr = 0
    let sumErr = 0
    for (let i = 0; i < w * h; i++) {
      for (let c = 0; c < 3; c++) {
        const err = Math.abs(data[i * 4 + c] - rgba[i * 4 + c])
        if (err > maxErr) maxErr = err
        sumErr += err
      }
    }
    expect(maxErr).toBeLessThan(24)
    expect(sumErr / (w * h * 3)).toBeLessThan(8)
  })

  it('buildAdaptivePalette 输出 256 色表并覆盖画面主色', () => {
    const rgba = new Uint8ClampedArray(4 * 2 * 4)
    for (let i = 0; i < 8; i++) {
      const white = i % 2 === 0
      rgba[i * 4] = white ? 255 : 0
      rgba[i * 4 + 1] = white ? 255 : 0
      rgba[i * 4 + 2] = white ? 255 : 0
      rgba[i * 4 + 3] = 255
    }
    const palette = buildAdaptivePalette([{ width: 4, height: 2, rgba }])
    expect(palette.length).toBe(768)
    const colors = new Set<string>()
    for (let i = 0; i < 256; i++) colors.add(`${palette[i * 3]},${palette[i * 3 + 1]},${palette[i * 3 + 2]}`)
    expect(colors.has('255,255,255')).toBe(true)
    expect(colors.has('0,0,0')).toBe(true)
  })

  it('loopFrameOrder：正放 + 倒放（不重复首尾）构成无缝循环', () => {
    expect(loopFrameOrder(4, true)).toEqual([0, 1, 2, 3, 2, 1])
    expect(loopFrameOrder(4, false)).toEqual([0, 1, 2, 3])
    expect(loopFrameOrder(1, true)).toEqual([0])
    expect(loopFrameOrder(0, true)).toEqual([])
  })
})
