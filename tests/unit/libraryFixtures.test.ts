/**
 * fixture 驱动的曲库完整性校验测试
 *
 * 加载 tests/fixtures/library/*.snapshot.json（与 scripts/verify-library-integrity.cjs
 * 共享同一份数据），用 fixture 的 _meta.existingFiles 构造 statFiles 模拟存在性视图，
 * 断言 MusicLibrary.validate() 检出的各规则计数与 _meta.expect 声明一致。
 *
 * 新增 fixture 时只需在下方列表登记，无需改动断言逻辑。
 */

import { describe, it, expect, vi } from 'vitest'
import { MusicLibrary } from '@/services/MusicLibrary'
import type { Song } from '@/types'
import cleanSnapshot from '../fixtures/library/clean.snapshot.json'
import dirtySnapshot from '../fixtures/library/dirty.snapshot.json'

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
