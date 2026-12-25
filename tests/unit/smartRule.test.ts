/**
 * smartRule - 智能歌单规则校验 / 规范化 / 摘要单测
 */
import { describe, it, expect } from 'vitest'
import {
  sanitizeSmartRule,
  validateSmartRule,
  summarizeSmartRule,
  SmartRuleValidationError,
} from '@/utils/smartRule'
import type { SmartRule } from '@/types/playlist'
import { OTHER_FOLDER } from '@/utils/libraryFilter'

describe('sanitizeSmartRule 合法输入规范化', () => {
  it('空白字符串维度丢弃、格式去重小写、保留白名单数值', () => {
    const rule = sanitizeSmartRule({
      filter: {
        formats: ['MP3', ' flac ', 'mp3', ''],
        artist: '  周杰伦  ',
        genre: '   ',
        minYear: 2000,
        maxYear: 2024,
        minDurationSec: 60,
        maxDurationSec: 300,
        hasLyric: true,
      },
      sort: 'title',
      limit: 20,
    })
    expect(rule).toEqual({
      filter: {
        formats: ['mp3', 'flac'],
        artist: '周杰伦',
        minYear: 2000,
        maxYear: 2024,
        minDurationSec: 60,
        maxDurationSec: 300,
        hasLyric: true,
      },
      sort: 'title',
      limit: 20,
    })
  })

  it('缺省排序回落 recent，空 filter 保留为空对象', () => {
    expect(sanitizeSmartRule({ filter: {} })).toEqual({ filter: {}, sort: 'recent' })
  })

  it('丢弃未知字段（白名单）', () => {
    const rule = sanitizeSmartRule({
      filter: { genre: 'pop', hacked: 'x', __proto__x: 1 },
      sort: 'duration',
      extra: 'nope',
    } as unknown as SmartRule)
    expect(rule).toEqual({ filter: { genre: 'pop' }, sort: 'duration' })
    expect(rule.filter).not.toHaveProperty('hacked')
    expect(rule).not.toHaveProperty('extra')
  })
})

describe('sanitizeSmartRule 非法输入拒绝', () => {
  it('非对象直接拒绝', () => {
    expect(() => sanitizeSmartRule(null)).toThrow(SmartRuleValidationError)
    expect(() => sanitizeSmartRule('x')).toThrow(SmartRuleValidationError)
  })

  it('年份区间倒置 / 非整数 / 越界', () => {
    expect(() => sanitizeSmartRule({ filter: { minYear: 2024, maxYear: 2000 } })).toThrow(/年份区间无效/)
    expect(() => sanitizeSmartRule({ filter: { minYear: 2000.5 } })).toThrow(/整数/)
    expect(() => sanitizeSmartRule({ filter: { minYear: 10000 } })).toThrow(/不能大于/)
    expect(() => sanitizeSmartRule({ filter: { minYear: -1 } })).toThrow(/不能小于/)
  })

  it('时长区间倒置 / 负数 / 非数字', () => {
    expect(() => sanitizeSmartRule({ filter: { minDurationSec: 300, maxDurationSec: 60 } })).toThrow(/时长区间无效/)
    expect(() => sanitizeSmartRule({ filter: { minDurationSec: -1 } })).toThrow(/不能小于/)
    expect(() => sanitizeSmartRule({ filter: { maxDurationSec: NaN } })).toThrow(/必须为数字/)
  })

  it('发行时间区间倒置', () => {
    expect(() => sanitizeSmartRule({ filter: { minReleaseDate: 2000, maxReleaseDate: 1000 } })).toThrow(/发行时间区间无效/)
  })

  it('有歌词与无歌词互斥', () => {
    expect(() => sanitizeSmartRule({ filter: { hasLyric: true, noLyric: true } })).toThrow(/不能同时启用/)
  })

  it('上限必须为正整数', () => {
    for (const limit of [0, -1, 1.5, NaN]) {
      expect(() => sanitizeSmartRule({ filter: {}, limit })).toThrow(/正整数/)
    }
  })

  it('排序维度非法拒绝', () => {
    expect(() => sanitizeSmartRule({ filter: {}, sort: 'year' })).toThrow(/排序维度无效/)
  })

  it('validateSmartRule 返回全部错误而不抛异常', () => {
    const result = validateSmartRule({ filter: { minYear: 2024, maxYear: 2000 }, limit: 0 })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.errors.length).toBeGreaterThanOrEqual(2)
      expect(result.errors.join(' ')).toContain('年份区间无效')
      expect(result.errors.join(' ')).toContain('歌曲上限')
    }
  })
})

describe('summarizeSmartRule 摘要 chips', () => {
  it('覆盖各维度与排序 / 上限', () => {
    const chips = summarizeSmartRule({
      filter: {
        formats: ['mp3', 'flac'],
        artist: '周杰伦',
        genre: 'pop',
        folder: OTHER_FOLDER,
        minYear: 2000,
        maxYear: 2020,
        minDurationSec: 180,
        maxDurationSec: 300,
        hasLyric: true,
      },
      sort: 'duration',
      limit: 50,
    })
    expect(chips).toContain('格式：mp3 / flac')
    expect(chips).toContain('艺术家：周杰伦')
    expect(chips).toContain('流派：pop')
    expect(chips).toContain('文件夹：其他导入')
    expect(chips).toContain('年份：2000–2020')
    expect(chips).toContain('时长：3:00–5:00')
    expect(chips).toContain('有歌词')
    expect(chips).toContain('排序：时长')
    expect(chips).toContain('上限：50 首')
  })

  it('缺省规则只显示默认排序', () => {
    expect(summarizeSmartRule({ filter: {} })).toEqual(['排序：最近播放'])
  })
})
