/**
 * version.cjs 纯函数单测
 *
 * scripts/lib/version.cjs 是无副作用的版本解析/bump/比较工具，
 * 直接 require 引用断言其纯函数行为（不读真实 package.json / git）。
 *
 * 注意：vitest 默认以 ESM 加载测试，require 通过 createRequire 取得。
 */
import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const {
  parseVersion,
  formatVersion,
  bumpVersion,
  nextPrerelease,
  isVersionString,
  compareVersion,
} = require('../../scripts/lib/version.cjs')

describe('parseVersion', () => {
  it('解析稳定版 X.Y.Z', () => {
    expect(parseVersion('2.0.0')).toEqual({ major: 2, minor: 0, patch: 0, prerelease: null })
  })

  it('解析 prerelease 后缀', () => {
    expect(parseVersion('2.0.0-alpha')).toEqual({ major: 2, minor: 0, patch: 0, prerelease: 'alpha' })
    expect(parseVersion('2.0.0-alpha.1')).toEqual({ major: 2, minor: 0, patch: 0, prerelease: 'alpha.1' })
  })

  it('允许前导/尾随空白', () => {
    expect(parseVersion('  1.2.3 ')).toEqual({ major: 1, minor: 2, patch: 3, prerelease: null })
  })

  it('非法输入抛 RangeError', () => {
    expect(() => parseVersion('abc')).toThrow(RangeError)
    expect(() => parseVersion('1.2')).toThrow(RangeError)
    expect(() => parseVersion('')).toThrow(RangeError)
    expect(() => parseVersion(null)).toThrow(RangeError)
    expect(() => parseVersion(42)).toThrow(RangeError)
  })
})

describe('isVersionString', () => {
  it('接受合法版本', () => {
    expect(isVersionString('2.0.0')).toBe(true)
    expect(isVersionString('2.0.0-alpha')).toBe(true)
    expect(isVersionString('10.20.30-rc.1')).toBe(true)
  })

  it('拒绝非法输入', () => {
    expect(isVersionString('2.0')).toBe(false)
    // 前后空白会被 trim 后判定，仍为合法
    expect(isVersionString(' 2.0.0 ')).toBe(true)
    expect(isVersionString('v2.0.0')).toBe(false) // 带 v 前缀非法（标签形态，非版本形态）
    expect(isVersionString('')).toBe(false)
    expect(isVersionString(null)).toBe(false)
    expect(isVersionString(3)).toBe(false)
  })
})

describe('formatVersion', () => {
  it('格式化核心与 prerelease', () => {
    expect(formatVersion({ major: 2, minor: 0, patch: 0, prerelease: null })).toBe('2.0.0')
    expect(formatVersion({ major: 2, minor: 0, patch: 0, prerelease: 'alpha.1' })).toBe('2.0.0-alpha.1')
  })
})

describe('bumpVersion', () => {
  it('patch bump 进位且丢弃 prerelease', () => {
    expect(bumpVersion('2.0.0', 'patch')).toBe('2.0.1')
    expect(bumpVersion('2.0.0-alpha', 'patch')).toBe('2.0.1') // 干净发布
  })

  it('minor bump 重置 patch', () => {
    expect(bumpVersion('2.3.7', 'minor')).toBe('2.4.0')
  })

  it('major bump 重置 minor+patch', () => {
    expect(bumpVersion('2.3.7', 'major')).toBe('3.0.0')
  })

  it('非法 part 抛错', () => {
    expect(() => bumpVersion('1.0.0', 'nope')).toThrow(RangeError)
  })
})

describe('nextPrerelease', () => {
  it('无后缀 -> -tag.0', () => {
    expect(nextPrerelease('2.0.0')).toBe('2.0.0-alpha.0')
    expect(nextPrerelease('2.0.0', 'rc')).toBe('2.0.0-rc.0')
  })

  it('末段为数字则 +1', () => {
    expect(nextPrerelease('2.0.0-alpha.0')).toBe('2.0.0-alpha.1')
    expect(nextPrerelease('2.0.0-alpha.3')).toBe('2.0.0-alpha.4')
  })

  it('末段非数字则整体追加 .1', () => {
    expect(nextPrerelease('2.0.0-alpha')).toBe('2.0.0-alpha.1')
  })
})

describe('compareVersion', () => {
  it('按 major/minor/patch 核心比较', () => {
    expect(compareVersion('1.0.0', '2.0.0')).toBe(-1)
    expect(compareVersion('2.0.0', '1.0.0')).toBe(1)
    expect(compareVersion('1.2.0', '1.2.0')).toBe(0)
  })

  it('核心相同：prerelease 排在稳定版之前', () => {
    expect(compareVersion('1.0.0-alpha', '1.0.0')).toBe(-1)
    expect(compareVersion('1.0.0', '1.0.0-alpha')).toBe(1)
  })
})
