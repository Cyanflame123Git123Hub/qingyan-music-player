/**
 * icoFormat - ICO 容器打包纯函数（不依赖 electron，可被单测与 E2E 直接导入）
 *
 * 采用经典 BMP DIB 条目（Windows XP → 11 全兼容，解码尺寸无歧义）：
 *   ICONDIR(6B) + N × ICONDIRENTRY(16B) + BITMAPINFOHEADER(40B) + 像素 + AND 掩码
 * 256px 在 ICONDIRENTRY 中以 0 表示（单字节字段上限 255）。
 *
 * 注：PNG-in-ICO 虽被 Vista+ 支持，但实测 Chromium 解码路径对 PNG 条目
 * 存在尺寸报告歧义，且部分 shell API 兼容性不可控，故不用。
 */

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const BMP_DIB_HEADER_SIZE = 40

export interface IcoImageEntry {
  width: number
  height: number
  /** 图像数据：经典 DIB（BITMAPINFOHEADER 起始）或 PNG 编码（兼容写入） */
  data: Buffer
}

/**
 * 由自上而下 BGRA 原始位图构造经典 DIB 条目：
 * BITMAPINFOHEADER(40B, biHeight=2×h) + 自下而上像素行 + AND 掩码（全 0 = 不透明，
 * 透明度由 32bpp 的 alpha 字节承载）。
 */
export function buildDibEntry(width: number, height: number, bgraTopDown: Buffer): Buffer {
  const rowBytes = width * 4
  const maskRowBytes = Math.ceil(width / 32) * 4
  const xorSize = rowBytes * height
  const andSize = maskRowBytes * height

  const header = Buffer.alloc(BMP_DIB_HEADER_SIZE)
  header.writeUInt32LE(BMP_DIB_HEADER_SIZE, 0) // biSize
  header.writeInt32LE(width, 4) // biWidth
  header.writeInt32LE(height * 2, 8) // biHeight = XOR + AND 两段总高（自下而上）
  header.writeUInt16LE(1, 12) // biPlanes
  header.writeUInt16LE(32, 14) // biBitCount
  header.writeUInt32LE(0, 16) // biCompression = BI_RGB
  header.writeUInt32LE(xorSize + andSize, 20) // biSizeImage

  // XOR 像素段：ICO 像素行自下而上存储，源为自上而下 → 逐行倒序复制
  const xor = Buffer.alloc(xorSize)
  for (let y = 0; y < height; y++) {
    bgraTopDown.copy(xor, (height - 1 - y) * rowBytes, y * rowBytes, (y + 1) * rowBytes)
  }
  // AND 掩码段：全 0（1bpp，行宽 4 字节对齐）→ 不依赖掩码做透明
  const and = Buffer.alloc(andSize)

  return Buffer.concat([header, xor, and])
}

/**
 * 将图像条目打包为 ICO 容器二进制。
 * 条目数据须为 DIB（头 4 字节 = biSize 40）或 PNG（魔数校验），其余格式拒绝，
 * 防止写出损坏的 ICO。
 */
export function packIco(images: IcoImageEntry[]): Buffer {
  if (images.length === 0) {
    throw new Error('packIco: 至少需要一张图像')
  }
  const count = images.length
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0) // reserved
  header.writeUInt16LE(1, 2) // type = icon
  header.writeUInt16LE(count, 4)

  const entries = Buffer.alloc(16 * count)
  let dataOffset = 6 + 16 * count
  const datas: Buffer[] = []
  for (let i = 0; i < count; i++) {
    const img = images[i]
    const isDib =
      img.data.length >= BMP_DIB_HEADER_SIZE && img.data.readUInt32LE(0) === BMP_DIB_HEADER_SIZE
    const isPng = img.data.subarray(0, 8).equals(PNG_MAGIC)
    if (!isDib && !isPng) {
      throw new Error('packIco: 图像数据必须为 DIB 或 PNG 格式')
    }
    const off = i * 16
    // 256px 记作 0（字段只有 1 字节，最大 255）
    entries.writeUInt8(img.width >= 256 ? 0 : img.width, off)
    entries.writeUInt8(img.height >= 256 ? 0 : img.height, off + 1)
    entries.writeUInt8(0, off + 2) // 调色板色数（32bpp 条目恒为 0）
    entries.writeUInt8(0, off + 3) // reserved
    entries.writeUInt16LE(1, off + 4) // color planes
    entries.writeUInt16LE(32, off + 6) // bits per pixel
    entries.writeUInt32LE(img.data.length, off + 8)
    entries.writeUInt32LE(dataOffset, off + 12)
    datas.push(img.data)
    dataOffset += img.data.length
  }
  return Buffer.concat([header, entries, ...datas])
}
