/**
 * 音乐库列配置（B-3）：默认不显示年份/流派，支持自定义列并持久化。
 *
 * 判别力：
 * - 若默认值改回「显示年份/流派」，「默认不包含年份与流派」会失败；
 * - 若 normalize 不去重/不校验非法值，手改 localStorage 注入的脏数据会渲染出空列；
 * - 若 resolve 不按定义顺序输出，列顺序会随用户点选顺序漂移。
 */
import { describe, it, expect } from 'vitest'
import type { Song } from '@/types'
import {
  DEFAULT_LIBRARY_COLUMNS,
  LIBRARY_COLUMN_DEFS,
  normalizeLibraryColumns,
  resolveLibraryColumns,
  toggleLibraryColumn,
} from '@/utils/libraryColumns'

/** 最小可用歌曲（只填列配置用到的字段） */
function makeSong(patch: Partial<Song> = {}): Song {
  return {
    id: 's1',
    path: 'E:/music/a.flac',
    title: '标题',
    artist: '艺术家',
    album: '专辑',
    duration: 245,
    addedAt: Date.UTC(2024, 0, 2, 3, 4, 5),
    updatedAt: 0,
    ...patch,
  } as Song
}

describe('默认列配置', () => {
  it('默认不包含年份与流派', () => {
    expect(DEFAULT_LIBRARY_COLUMNS).not.toContain('year')
    expect(DEFAULT_LIBRARY_COLUMNS).not.toContain('genre')
  })

  it('默认仅包含艺术家（专辑收进「更多」下拉，不占列宽）', () => {
    expect(DEFAULT_LIBRARY_COLUMNS).toContain('artist')
    expect(DEFAULT_LIBRARY_COLUMNS).not.toContain('album')
  })

  it('每个可选列都有定义（标签非空）', () => {
    for (const def of LIBRARY_COLUMN_DEFS) {
      expect(def.label.length).toBeGreaterThan(0)
    }
  })
})

describe('normalizeLibraryColumns', () => {
  it('非数组回落默认值', () => {
    expect(normalizeLibraryColumns(undefined)).toEqual(DEFAULT_LIBRARY_COLUMNS)
    expect(normalizeLibraryColumns('year')).toEqual(DEFAULT_LIBRARY_COLUMNS)
    expect(normalizeLibraryColumns(42)).toEqual(DEFAULT_LIBRARY_COLUMNS)
    expect(normalizeLibraryColumns(null)).toEqual(DEFAULT_LIBRARY_COLUMNS)
  })

  it('过滤非法键与重复项', () => {
    const out = normalizeLibraryColumns(['year', 'year', 'nope', 'bitrate', 7])
    expect(out).toEqual(['year', 'bitrate'])
  })

  it('空数组合法（用户只想看标题/时长）', () => {
    expect(normalizeLibraryColumns([])).toEqual([])
  })
})

describe('resolveLibraryColumns', () => {
  it('按定义顺序输出，与用户点选顺序无关', () => {
    const defs = resolveLibraryColumns(['bitrate', 'year', 'artist'])
    expect(defs.map((d) => d.key)).toEqual(['artist', 'year', 'bitrate'])
  })

  it('包含非法键时静默忽略', () => {
    const defs = resolveLibraryColumns(['genre', 'whatever' as never])
    expect(defs.map((d) => d.key)).toEqual(['genre'])
  })
})

describe('toggleLibraryColumn', () => {
  it('开启后追加、关闭后移除', () => {
    const on = toggleLibraryColumn([], 'year')
    expect(on).toEqual(['year'])
    expect(toggleLibraryColumn(on, 'year')).toEqual([])
  })

  it('结果仍按定义顺序（追加年份后不排到流派之后）', () => {
    const out = toggleLibraryColumn(['genre'], 'year')
    expect(out).toEqual(['year', 'genre'])
  })
})

describe('列取值渲染', () => {
  const song = makeSong({
    artist: '歌手',
    album: '专辑',
    year: 2019,
    genre: '流行',
    bitrate: 320000,
    sampleRate: 44100,
    fileSize: 8 * 1024 * 1024,
    releaseCompany: '某某唱片',
    copyright: '℗ 某某',
    releaseDate: Date.UTC(2020, 5, 1),
  })

  function textOf(key: string): string | null | undefined {
    const def = LIBRARY_COLUMN_DEFS.find((d) => d.key === key)
    return def?.text(song)
  }

  it('年份/流派为纯文本', () => {
    expect(textOf('year')).toBe('2019')
    expect(textOf('genre')).toBe('流行')
  })

  it('码率/采样率/文件大小走统一格式化', () => {
    expect(textOf('bitrate')).toBe('320 kbps')
    expect(textOf('sampleRate')).toBe('44.1 kHz')
    expect(textOf('fileSize')).toBe('8.00 MB')
  })

  it('发行公司/版权为纯文本', () => {
    expect(textOf('releaseCompany')).toBe('某某唱片')
    expect(textOf('copyright')).toBe('℗ 某某')
  })

  it('发行日期与加入曲库日期格式化为本地日期', () => {
    expect(textOf('releaseDate')).toBe(new Date(Date.UTC(2020, 5, 1)).toLocaleDateString('zh-CN'))
    expect(textOf('addedAt')).toBe(new Date(song.addedAt).toLocaleDateString('zh-CN'))
  })

  it('缺失字段返回空（渲染层回落「—」）', () => {
    const empty = makeSong()
    const def = LIBRARY_COLUMN_DEFS.find((d) => d.key === 'year')
    expect(def?.text(empty)).toBeFalsy()
  })
})
