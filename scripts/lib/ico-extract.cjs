/**
 * 从 .ico 容器提取最大一帧为 PNG Buffer（构建期使用，不依赖 Electron nativeImage）
 *
 * 兼容两种 ICO 帧：
 * - PNG-in-ICO（generate-ico.cjs 产物）：帧数据本身即 PNG，直接返回
 * - 经典 BMP DIB（src/main/iconPacker.ts 产物，运行时自定义图标转码结果）：
 *   解析 BITMAPINFOHEADER + 调色板 + XOR/AND 掩码，转 RGBA 后由 sharp 编码 PNG
 */

const fs = require('fs')

/** 解析 ICO 目录，返回面积最大的条目 */
function pickLargestEntry(buf) {
  if (buf.length < 6 || buf.readUInt16LE(2) !== 1) {
    throw new Error('不是有效的 ICO 文件')
  }
  const count = buf.readUInt16LE(4)
  if (count === 0) throw new Error('ICO 文件不含任何图标帧')
  let best = null
  for (let i = 0; i < count; i++) {
    const off = 6 + i * 16
    if (off + 16 > buf.length) break
    const width = buf[off] || 256
    const height = buf[off + 1] || 256
    const bytes = buf.readUInt32LE(off + 8)
    const imageOffset = buf.readUInt32LE(off + 12)
    if (imageOffset + bytes > buf.length) continue
    if (!best || width * height > best.width * best.height) {
      best = { width, height, bytes, imageOffset }
    }
  }
  if (!best) throw new Error('ICO 文件帧数据损坏')
  return best
}

/** 将单帧 BMP DIB 转 RGBA raw buffer（供 sharp 读取） */
function dibFrameToRgba(buf, entry) {
  const start = entry.imageOffset
  const headerSize = buf.readUInt32LE(start)
  if (headerSize < 40) throw new Error('不支持的 DIB 头（非 BITMAPINFOHEADER）')
  const width = buf.readInt32LE(start + 4)
  const heightFull = buf.readInt32LE(start + 8)
  const height = Math.abs(heightFull) / 2 // ICO DIB 含 XOR + AND 两幅，高度为 2×
  const bpp = buf.readUInt16LE(start + 14)
  const compression = buf.readUInt32LE(start + 16)
  if (compression !== 0) throw new Error(`不支持压缩的 DIB 帧（compression=${compression}）`)
  if (![24, 32].includes(bpp)) throw new Error(`不支持的 DIB 位深（${bpp} bpp，仅支持 24/32）`)

  const paletteOffset = start + headerSize
  const paletteEntries = bpp <= 8 ? 1 << bpp : 0
  const pixelOffset = paletteOffset + paletteEntries * 4
  const bytesPerPixel = bpp / 8
  const rowStride = Math.ceil((width * bytesPerPixel) / 4) * 4
  const rgba = Buffer.alloc(width * height * 4)
  const topDown = heightFull < 0

  for (let y = 0; y < height; y++) {
    const srcY = topDown ? y : height - 1 - y
    const srcRow = pixelOffset + srcY * rowStride
    for (let x = 0; x < width; x++) {
      const s = srcRow + x * bytesPerPixel
      const d = (y * width + x) * 4
      rgba[d] = buf[s + 2] // R
      rgba[d + 1] = buf[s + 1] // G
      rgba[d + 2] = buf[s] // B
      rgba[d + 3] = bpp === 32 ? buf[s + 3] : 255
    }
  }
  return { width, height, rgba }
}

/**
 * 提取 ICO 中最大帧并转为 PNG Buffer（供 sharp 二次缩放）
 * @param {string} icoPath
 * @param {Function} sharpFn sharp 构造函数（由调用方注入，避免本模块顶层依赖）
 * @returns {Promise<Buffer>} PNG Buffer
 */
async function extractLargestPngFromIco(icoPath, sharpFn) {
  const buf = fs.readFileSync(icoPath)
  const entry = pickLargestEntry(buf)
  const frame = buf.subarray(entry.imageOffset, entry.imageOffset + entry.bytes)
  if (frame.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return Buffer.from(frame)
  }
  const { width, height, rgba } = dibFrameToRgba(buf, entry)
  return sharpFn(rgba, { raw: { width, height, channels: 4 } }).png().toBuffer()
}

module.exports = { pickLargestEntry, dibFrameToRgba, extractLargestPngFromIco }
