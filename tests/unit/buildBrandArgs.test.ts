import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'
import { resolve } from 'path'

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
