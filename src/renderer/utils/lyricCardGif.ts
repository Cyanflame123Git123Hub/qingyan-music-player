/**
 * lyricCardGif - 歌词动图卡 GIF89a 编码（纯 JS，零第三方依赖）
 *
 * 把若干帧 RGBA 像素编码成循环播放的 GIF dataURL。帧由 renderLyricCard
 * 复用可视化效果逐帧渲染得到，因此动图卡与静态卡片共用同一套排版与配色。
 * 为保证导出速度与体积，导出前按宽度等比缩小（默认 400px）并用 6×6×6 调色板量化。
 */

/** 6×6×6 全局调色板（216 色） */
const LEVELS = 6
const PALETTE_SIZE = 1 << 8 // GIF 码长 8bit，色表 256 项（216 有效 + 黑补齐）
const PALETTE = (() => {
  const colors = new Uint8Array(PALETTE_SIZE * 3)
  let idx = 0
  for (let r = 0; r < LEVELS; r++) {
    for (let g = 0; g < LEVELS; g++) {
      for (let b = 0; b < LEVELS; b++) {
        colors[idx * 3] = Math.round((r * 255) / (LEVELS - 1))
        colors[idx * 3 + 1] = Math.round((g * 255) / (LEVELS - 1))
        colors[idx * 3 + 2] = Math.round((b * 255) / (LEVELS - 1))
        idx++
      }
    }
  }
  return colors
})()

function quantize(v: number): number {
  return Math.min(LEVELS - 1, Math.max(0, Math.round((v / 255) * (LEVELS - 1))))
}

/** RGBA → 调色板索引（忽略 alpha，卡片背景恒不透明） */
function toIndexedPixels(rgba: Uint8ClampedArray): Uint8Array {
  const count = rgba.length / 4
  const out = new Uint8Array(count)
  for (let i = 0; i < count; i++) {
    const p = i * 4
    out[i] = quantize(rgba[p]) * LEVELS * LEVELS + quantize(rgba[p + 1]) * LEVELS + quantize(rgba[p + 2])
  }
  return out
}

/** 标准 GIF LZW 压缩，输出子块（含长度前缀与 0 结束符） */
export function lzwEncode(indices: Uint8Array, minCodeSize = 8): Uint8Array {
  const clearCode = 1 << minCodeSize
  const endCode = clearCode + 1
  let codeSize = minCodeSize + 1
  let nextCode = endCode + 1
  const dict = new Map<number, number>()
  const bytes: number[] = []
  let bitBuf = 0
  let bitCount = 0

  const emit = (code: number) => {
    bitBuf |= code << bitCount
    bitCount += codeSize
    while (bitCount >= 8) {
      bytes.push(bitBuf & 0xff)
      bitBuf >>>= 8
      bitCount -= 8
    }
  }

  emit(clearCode)
  if (indices.length > 0) {
    let prefix = indices[0]
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i]
      const key = (prefix << 8) | k
      const found = dict.get(key)
      if (found !== undefined) {
        prefix = found
        continue
      }
      emit(prefix)
      if (nextCode < 4096) {
        dict.set(key, nextCode++)
        if (nextCode > (1 << codeSize) && codeSize < 12) codeSize++
      } else {
        emit(clearCode)
        dict.clear()
        nextCode = endCode + 1
        codeSize = minCodeSize + 1
      }
      prefix = k
    }
    emit(prefix)
  }
  emit(endCode)
  if (bitCount > 0) bytes.push(bitBuf & 0xff)

  const out: number[] = [minCodeSize]
  for (let i = 0; i < bytes.length; i += 255) {
    const len = Math.min(255, bytes.length - i)
    out.push(len)
    for (let j = 0; j < len; j++) out.push(bytes[i + j])
  }
  out.push(0)
  return new Uint8Array(out)
}

export interface GifFrame {
  width: number
  height: number
  rgba: Uint8ClampedArray
}

/** 将 RGBA 帧序列编码为无限循环 GIF89a dataURL */
export function encodeGif(frames: GifFrame[], delayCs = 10): string {
  if (frames.length === 0) return ''
  const { width, height } = frames[0]
  if (width <= 0 || height <= 0 || width > 65535 || height > 65535) return ''
  const chunks: Uint8Array[] = []

  // Header + Logical Screen Descriptor（全局色表 256 项）
  chunks.push(new Uint8Array([
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, // GIF89a
    width & 0xff, (width >> 8) & 0xff,
    height & 0xff, (height >> 8) & 0xff,
    0xf7, 0, 0, // GCT flag=1, color res=7, size=7(256)
  ]))
  chunks.push(PALETTE)
  // Netscape 2.0 循环扩展（loop count = 0 表示无限循环）
  chunks.push(new Uint8Array([
    0x21, 0xff, 0x0b,
    0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30,
    0x03, 0x01, 0x00, 0x00, 0x00,
  ]))

  for (const frame of frames) {
    if (frame.width !== width || frame.height !== height) continue
    // Graphic Control Extension：disposal=2（恢复背景），delay 单位 1/100s
    chunks.push(new Uint8Array([
      0x21, 0xf9, 0x04, 0x08,
      delayCs & 0xff, (delayCs >> 8) & 0xff,
      0x00, 0x00,
    ]))
    // Image Descriptor
    chunks.push(new Uint8Array([
      0x2c,
      0, 0, 0, 0,
      width & 0xff, (width >> 8) & 0xff,
      height & 0xff, (height >> 8) & 0xff,
      0x00,
    ]))
    chunks.push(lzwEncode(toIndexedPixels(frame.rgba), 8))
  }
  chunks.push(new Uint8Array([0x3b]))

  const total = chunks.reduce((n, c) => n + c.length, 0)
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    bytes.set(c, offset)
    offset += c.length
  }
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return `data:image/gif;base64,${btoa(bin)}`
}

/** 从 PNG dataURL 逐帧构造动图卡（复用 renderLyricCard 的 animatedFrame 相位） */
export async function buildLyricCardGif(
  renderFrame: (frame: number) => string,
  frameCount = 20,
  maxWidth = 400,
  delayCs = 10,
): Promise<string> {
  const frames: GifFrame[] = []
  let w = 0
  let h = 0
  let canvas: HTMLCanvasElement | null = null
  let ctx: CanvasRenderingContext2D | null = null

  for (let f = 0; f < frameCount; f++) {
    const url = renderFrame(f)
    if (!url) return ''
    const img = new Image()
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new Error('frame decode failed'))
      img.src = url
    })
    if (!canvas) {
      const scale = Math.min(1, maxWidth / img.width)
      w = Math.max(1, Math.round(img.width * scale))
      h = Math.max(1, Math.round(img.height * scale))
      canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) return ''
    }
    ctx!.clearRect(0, 0, w, h)
    ctx!.drawImage(img, 0, 0, w, h)
    frames.push({ width: w, height: h, rgba: ctx!.getImageData(0, 0, w, h).data })
  }
  return encodeGif(frames, delayCs)
}
