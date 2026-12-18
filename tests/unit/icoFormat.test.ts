/**
 * icoFormat 单元测试
 *
 * packIco / buildDibEntry 为纯函数（不依赖 electron），验证 ICO 容器二进制结构：
 * ICONDIR(6B) + ICONDIRENTRY(16B×N) + DIB（BITMAPINFOHEADER + 自下而上像素 + AND 掩码），
 * 256px 以 0 表示。
 */

import { describe, expect, it } from 'vitest'
import { buildDibEntry, packIco } from '@main/icoFormat'

/** 合法 DIB 数据：BITMAPINFOHEADER(biSize=40) + 任意像素/掩码体 */
function fakeDib(width: number, height: number, seed: number): Buffer {
  const body = Buffer.alloc(width * height * 4 + Math.ceil(width / 32) * 4 * height, seed)
  const head = Buffer.alloc(40)
  head.writeUInt32LE(40, 0)
  head.writeInt32LE(width, 4)
  head.writeInt32LE(height * 2, 8)
  return Buffer.concat([head, body])
}

describe('buildDibEntry - BGRA 位图 → 经典 DIB 条目', () => {
  it('头字段正确：biSize=40、biHeight=2×h（XOR+AND）、32bpp BI_RGB', () => {
    const w = 4
    const h = 3
    const bgra = Buffer.alloc(w * h * 4, 0xab)
    const dib = buildDibEntry(w, h, bgra)

    expect(dib.readUInt32LE(0)).toBe(40) // biSize
    expect(dib.readInt32LE(4)).toBe(w) // biWidth
    expect(dib.readInt32LE(8)).toBe(h * 2) // biHeight = XOR + AND
    expect(dib.readUInt16LE(12)).toBe(1) // biPlanes
    expect(dib.readUInt16LE(14)).toBe(32) // biBitCount
    expect(dib.readUInt32LE(16)).toBe(0) // BI_RGB
    expect(dib.readUInt32LE(20)).toBe(w * h * 4 + Math.ceil(w / 32) * 4 * h) // biSizeImage

    const expectedLen = 40 + w * h * 4 + Math.ceil(w / 32) * 4 * h
    expect(dib.length).toBe(expectedLen)
  })

  it('像素行自下而上：源首行落在 DIB 像素段末行', () => {
    const w = 2
    const h = 2
    const bgra = Buffer.alloc(w * h * 4)
    // 首行填充 0x11，次行填充 0x22
    bgra.fill(0x11, 0, w * 4)
    bgra.fill(0x22, w * 4)
    const dib = buildDibEntry(w, h, bgra)

    const xorStart = 40
    // DIB 自下而上存储：文件首字节（图像最底行）= 源末行（0x22）
    expect(dib[xorStart]).toBe(0x22)
    // 像素段末字节（图像最顶行）= 源首行（0x11）
    expect(dib[xorStart + w * h * 4 - 1]).toBe(0x11)
    // AND 掩码全 0（透明度由 alpha 字节承载）
    const maskStart = xorStart + w * h * 4
    expect(dib.subarray(maskStart).every((b) => b === 0)).toBe(true)
  })
})

describe('packIco - ICO 容器打包', () => {
  it('单张图像：ICONDIR 类型/数量正确，条目宽高与数据偏移正确', () => {
    const data = fakeDib(32, 32, 1)
    const ico = packIco([{ width: 32, height: 32, data }])

    // ICONDIR
    expect(ico.readUInt16LE(0)).toBe(0) // reserved
    expect(ico.readUInt16LE(2)).toBe(1) // type = icon
    expect(ico.readUInt16LE(4)).toBe(1) // count

    // ICONDIRENTRY[0]
    expect(ico.readUInt8(6)).toBe(32) // width
    expect(ico.readUInt8(7)).toBe(32) // height
    expect(ico.readUInt32LE(6 + 8)).toBe(data.length) // bytesInRes
    expect(ico.readUInt32LE(6 + 12)).toBe(6 + 16) // dataOffset 紧跟目录

    // 数据区保留 DIB 内容
    expect(ico.length).toBe(6 + 16 + data.length)
    expect(ico.subarray(6 + 16).compare(data)).toBe(0)
  })

  it('多张图像：条目按序排列、数据偏移依次累加', () => {
    const d1 = fakeDib(16, 16, 1)
    const d2 = fakeDib(48, 48, 2)
    const ico = packIco([
      { width: 16, height: 16, data: d1 },
      { width: 48, height: 48, data: d2 },
    ])

    expect(ico.readUInt16LE(4)).toBe(2)
    // 第二条目偏移 = 6 + 32 + d1.length
    expect(ico.readUInt32LE(6 + 16 + 12)).toBe(6 + 32 + d1.length)
    expect(ico.readUInt32LE(6 + 16 + 8)).toBe(d2.length)
    expect(ico.length).toBe(6 + 32 + d1.length + d2.length)
  })

  it('256px 尺寸在条目中记作 0（单字节字段上限 255）', () => {
    const ico = packIco([{ width: 256, height: 256, data: fakeDib(256, 256, 3) }])
    expect(ico.readUInt8(6)).toBe(0)
    expect(ico.readUInt8(7)).toBe(0)
  })

  it('非法数据（既非 DIB 也非 PNG）抛错，防止写出损坏的 ICO', () => {
    const bad = Buffer.alloc(64)
    expect(() => packIco([{ width: 32, height: 32, data: bad }])).toThrow(/DIB/)
  })

  it('空图像列表抛错', () => {
    expect(() => packIco([])).toThrow(/至少需要一张图像/)
  })
})
