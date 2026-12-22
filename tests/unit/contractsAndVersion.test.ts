/**
 * contractsAndVersion 合并单测（由 3 个同域测试文件机械合并，用例与断言保持不变）
 * 来源：version, libraryFixtures, preload-api-consistency
 */
import { describe, it, expect, vi } from 'vitest'
import { createRequire } from 'module'
import { MusicLibrary } from '@/services/MusicLibrary'
import type { Song } from '@/types'
import cleanSnapshot from '../fixtures/library/clean.snapshot.json'
import dirtySnapshot from '../fixtures/library/dirty.snapshot.json'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import * as ts from 'typescript'

describe('version.test.ts', () => {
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
})

describe('libraryFixtures.test.ts', () => {
  /** 五类校验规则（与 MusicLibrary.validate / 校验脚本一致） */
  const RULE_TYPES = ['orphan', 'dup', 'stale_duration', 'missing_meta', 'broken_cover'] as const
  type RuleType = (typeof RULE_TYPES)[number]

  /** fixture 的 _meta 块（见 scripts/verify-library-integrity.cjs 头部说明） */
  interface FixtureMeta {
    description?: string
    usage?: string
    existingFiles?: string[]
    expect?: Partial<Record<RuleType, number>>
  }

  interface FixtureSnapshot {
    _meta?: FixtureMeta
    songs: unknown[]
    artists?: unknown[]
    albums?: unknown[]
  }

  type StatEntry = { exists: boolean; mtimeMs: number; size: number; missing: boolean }

  /** 按 _meta.existingFiles 构造 statFiles 替身：仅列表内路径「存在」 */
  function mockStatFilesFromFixture(existingFiles: string[]): void {
    const existing = new Set(existingFiles)
    ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = {
      readAudioHeader: vi.fn(async () => null),
      statFiles: vi.fn(async (paths: string[]) => {
        const map = new Map<string, StatEntry>()
        for (const p of paths) {
          map.set(
            p,
            existing.has(p)
              ? { exists: true, mtimeMs: 1, size: 1, missing: false }
              : { exists: false, mtimeMs: 0, size: 0, missing: true },
          )
        }
        return map
      }),
    }
  }

  const FIXTURES: Array<[string, FixtureSnapshot]> = [
    ['clean.snapshot.json', cleanSnapshot as FixtureSnapshot],
    ['dirty.snapshot.json', dirtySnapshot as FixtureSnapshot],
  ]

  describe.each(FIXTURES)('曲库完整性 fixture：%s', (_name, fixture) => {
    it('validate() 各规则检出计数与 _meta.expect 一致', async () => {
      mockStatFilesFromFixture(fixture._meta?.existingFiles ?? [])
      const library = new MusicLibrary()
      const result = await library.validate(fixture.songs as unknown as Song[])

      const counts: Partial<Record<RuleType, number>> = {}
      for (const issue of result.issues) {
        counts[issue.type] = (counts[issue.type] ?? 0) + 1
      }
      for (const type of RULE_TYPES) {
        expect(counts[type] ?? 0, `规则 ${type} 检出数`).toBe(fixture._meta?.expect?.[type] ?? 0)
      }
    })

    it('快照结构符合 LibrarySnapshot 契约（generatedAt/appVersion/songs/artists/albums）', () => {
      const raw = fixture as unknown as Record<string, unknown>
      expect(typeof raw.generatedAt).toBe('string')
      expect(typeof raw.appVersion).toBe('string')
      expect(Array.isArray(raw.songs)).toBe(true)
      expect(Array.isArray(raw.artists)).toBe(true)
      expect(Array.isArray(raw.albums)).toBe(true)
    })
  })
})

describe('preload-api-consistency.test.ts', () => {
  function loadSource(relPath: string): ts.SourceFile {
    const file = resolve(process.cwd(), relPath)
    return ts.createSourceFile(file, readFileSync(file, 'utf-8'), ts.ScriptTarget.Latest, true)
  }

  /** 解析 preload 实际暴露给 window.electronAPI 的方法名 */
  function getExposedKeys(): string[] {
    const source = loadSource('src/preload/index.ts')
    const keys: string[] = []
    const visit = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'exposeInMainWorld'
      ) {
        const api = node.arguments[1]
        if (api && ts.isObjectLiteralExpression(api)) {
          for (const prop of api.properties) {
            if (!prop.name || !ts.isIdentifier(prop.name)) {
              throw new Error('preload 暴露的 API 键名必须为标识符')
            }
            keys.push(prop.name.text)
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
    if (keys.length === 0) throw new Error('未在 preload 中找到 exposeInMainWorld 调用')
    return keys.sort()
  }

  /** 解析 ElectronAPI 接口声明的成员名 */
  function getDeclaredKeys(): string[] {
    const source = loadSource('src/renderer/types/api.ts')
    const iface = source.statements.find(
      (node): node is ts.InterfaceDeclaration =>
        ts.isInterfaceDeclaration(node) && node.name.text === 'ElectronAPI'
    )
    if (!iface) throw new Error('未在 api.ts 中找到 ElectronAPI 接口')
    const keys = iface.members.map((member) => {
      if (!member.name || !ts.isIdentifier(member.name)) {
        throw new Error('ElectronAPI 成员名必须为标识符')
      }
      return member.name.text
    })
    return keys.sort()
  }

  describe('preload ↔ ElectronAPI 一致性', () => {
    it('preload 暴露的方法集合应与 ElectronAPI 声明完全一致', () => {
      const exposed = getExposedKeys()
      const declared = getDeclaredKeys()

      // 暴露但未声明
      expect(exposed.filter((key) => !declared.includes(key))).toEqual([])
      // 声明但未暴露
      expect(declared.filter((key) => !exposed.includes(key))).toEqual([])
      expect(exposed).toEqual(declared)
    })
  })
})
