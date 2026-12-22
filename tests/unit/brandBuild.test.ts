/**
 * brandBuild 合并单测（由 2 个同域测试文件机械合并，用例与断言保持不变）
 * 来源：buildBrandArgs, icoFormat
 */
import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'
import { resolve } from 'path'
import { buildDibEntry, packIco } from '@main/icoFormat'

describe('buildBrandArgs.test.ts', () => {
  const require = createRequire(import.meta.url)
  const { validateBuildAppName, parseBuildBrandArgs } = require('../../scripts/lib/brand-args.cjs') as {
    validateBuildAppName: (raw: string) => string | null
    parseBuildBrandArgs: (argv: string[], root: string) => {
      appName?: string
      iconPath?: string
      errors: string[]
    }
  }
  const { pickLargestEntry, dibFrameToRgba } = require('../../scripts/lib/ico-extract.cjs') as {
    pickLargestEntry: (buf: Buffer) => { width: number; height: number; bytes: number; imageOffset: number }
    dibFrameToRgba: (buf: Buffer, entry: { imageOffset: number }) => { width: number; height: number; rgba: Buffer }
  }

  const root = process.cwd()

  describe('安装前品牌通道参数校验', () => {
    it('合法名称通过校验（中文、空格、等号、常规 ASCII）', () => {
      expect(validateBuildAppName('星河音乐')).toBeNull()
      expect(validateBuildAppName('My Music 2.0')).toBeNull()
      expect(validateBuildAppName('A=B')).toBeNull()
      expect(validateBuildAppName('  青焰音乐日记  ')).toBeNull()
    })

    it.each([
      ['', '不能为空'],
      ['   ', '不能为空'],
      ['a'.repeat(61), '过长'],
      ['星河/音乐', '不能包含'],
      ['星河:音乐', '不能包含'],
      ['星河"音乐', '不能包含'],
      ['星河|音乐', '不能包含'],
      ['CON', '保留名'],
      ['com1.txt', '保留名'],
      ['星河音乐.', '点号结尾'],
    ])('非法名称 %j 被拒绝：%s', (name, hint) => {
      expect(validateBuildAppName(name)).toContain(hint)
    })

    it('解析 --app-name / --app-icon 并保留名称中的等号与空格', () => {
      const icon = resolve(root, 'assets/build/icon.ico')
      const parsed = parseBuildBrandArgs(
        ['--target=nsis', '--app-name=星河=音乐 Pro', `--app-icon=${icon}`],
        root,
      )
      expect(parsed.errors).toEqual([])
      expect(parsed.appName).toBe('星河=音乐 Pro')
      expect(parsed.iconPath).toBe(icon)
    })

    it('图标不存在 / 格式不支持 / 名称非法时返回明确错误且不产出参数', () => {
      const missing = parseBuildBrandArgs(['--app-name=A|B', '--app-icon=no-such-icon.ico'], root)
      expect(missing.appName).toBeUndefined()
      expect(missing.iconPath).toBeUndefined()
      expect(missing.errors).toHaveLength(2)
      expect(missing.errors[0]).toContain('不能包含')
      expect(missing.errors[1]).toContain('文件不存在')

      const badExt = parseBuildBrandArgs(['--app-icon=package.json'], root)
      expect(badExt.iconPath).toBeUndefined()
      expect(badExt.errors[0]).toContain('仅支持 .ico / .png')
    })

    it('安全：名称中的 shell 元字符不会进入参数值（仅校验拒绝或原样保留）', () => {
      const parsed = parseBuildBrandArgs(['--app-name=$(whoami)'], root)
      // 括号/美元本身不是 Windows 文件名非法字符，但由数组参数传递，不经 shell 解释
      expect(parsed.errors).toEqual([])
      expect(parsed.appName).toBe('$(whoami)')
      const quoted = parseBuildBrandArgs(['--app-name="星河音乐" && calc'], root)
      expect(quoted.errors.length).toBeGreaterThan(0)
      expect(quoted.appName).toBeUndefined()
    })
  })

  describe('ICO 帧提取（构建期自定义图标转码）', () => {
    it('识别项目自带 PNG-in-ICO 的最大帧', () => {
      const buf = require('fs').readFileSync(resolve(root, 'assets/build/icon.ico'))
      const entry = pickLargestEntry(buf)
      expect(entry.width).toBe(256)
      expect(entry.height).toBe(256)
      expect(buf.subarray(entry.imageOffset, entry.imageOffset + 8).toString('hex')).toBe('89504e470d0a1a0a')
    })

    it('正确解析经典 BMP DIB 帧为 BGRA→RGBA（B=64,G=128,R=240,A=255）', () => {
      const W = 4
      const H = 4
      const dib = Buffer.alloc(40 + W * H * 4 + 4)
      dib.writeUInt32LE(40, 0)
      dib.writeInt32LE(W, 4)
      dib.writeInt32LE(H * 2, 8)
      dib.writeUInt16LE(1, 12)
      dib.writeUInt16LE(32, 14)
      for (let i = 0; i < W * H; i++) {
        dib[40 + i * 4] = 64
        dib[40 + i * 4 + 1] = 128
        dib[40 + i * 4 + 2] = 240
        dib[40 + i * 4 + 3] = 255
      }
      const rgba = dibFrameToRgba(dib, { imageOffset: 0 })
      expect(rgba.width).toBe(W)
      expect(rgba.height).toBe(H)
      expect([...rgba.rgba.subarray(0, 4)]).toEqual([240, 128, 64, 255])
    })
  })
})

describe('icoFormat.test.ts', () => {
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
})
