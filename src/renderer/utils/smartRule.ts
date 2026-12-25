/**
 * smartRule - 智能歌单规则校验 / 规范化 / 摘要（纯函数，可单测）
 *
 * 单一真源：服务层落库（PlaylistService）、备份导入（backupSchema）、
 * 编辑器预览与歌单头部摘要全部复用本模块，避免规则口径漂移。
 *
 * 校验约束（非法输入抛 SmartRuleValidationError，errors 集合中文原因）：
 * - filter 仅保留白名单字段，未知字段丢弃；字符串去空白、空串视为不过滤
 * - 年份须为 0–9999 整数；时长 / 发行时间为非负有限数；上下界不可倒置
 * - 「有歌词」与「无歌词」互斥；上限须为正整数
 * - 排序只接受 recent / title / duration / artist，缺省回落 recent
 */

import type { SmartRule, SmartSortKey } from '@/types/playlist'
import { OTHER_FOLDER, type LibraryFilter } from '@/utils/libraryFilter'
import { formatDuration } from '@/utils/helpers'

export const SMART_SORT_KEYS: readonly SmartSortKey[] = ['recent', 'title', 'duration', 'artist']

export const SMART_SORT_LABELS: Record<SmartSortKey, string> = {
  recent: '最近播放',
  title: '标题',
  duration: '时长',
  artist: '艺术家',
}

/** 规则校验失败：message 为首条原因，errors 为全部原因 */
export class SmartRuleValidationError extends Error {
  readonly errors: string[]

  constructor(errors: string[]) {
    super(errors[0] ?? '智能歌单规则无效')
    this.name = 'SmartRuleValidationError'
    this.errors = errors
  }
}

const STRING_FILTER_KEYS = [
  { key: 'artist', label: '艺术家' },
  { key: 'genre', label: '流派' },
  { key: 'releaseCompany', label: '发行公司' },
  { key: 'releasePlatform', label: '发行平台' },
  { key: 'folder', label: '文件夹' },
] as const

interface NumberFilterSpec {
  key: 'minYear' | 'maxYear' | 'minDurationSec' | 'maxDurationSec' | 'minReleaseDate' | 'maxReleaseDate'
  label: string
  integer?: boolean
  min?: number
  max?: number
}

const NUMBER_FILTER_KEYS: readonly NumberFilterSpec[] = [
  { key: 'minYear', label: '年份下限', integer: true, min: 0, max: 9999 },
  { key: 'maxYear', label: '年份上限', integer: true, min: 0, max: 9999 },
  { key: 'minDurationSec', label: '时长下限', min: 0 },
  { key: 'maxDurationSec', label: '时长上限', min: 0 },
  { key: 'minReleaseDate', label: '发行时间下限', min: 0 },
  { key: 'maxReleaseDate', label: '发行时间上限', min: 0 },
]

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 校验并规范化智能规则；非法输入抛 SmartRuleValidationError */
export function sanitizeSmartRule(input: unknown): SmartRule {
  const errors: string[] = []
  if (!isPlainObject(input)) {
    throw new SmartRuleValidationError(['智能规则必须为对象'])
  }

  const rawFilter = input.filter
  if (rawFilter !== undefined && !isPlainObject(rawFilter)) {
    errors.push('筛选条件必须为对象')
  }
  const src: Record<string, unknown> = isPlainObject(rawFilter) ? rawFilter : {}
  const filter: LibraryFilter = {}

  // 格式：字符串数组，去空白 + 小写 + 去重
  if (src.formats !== undefined) {
    if (!Array.isArray(src.formats)) {
      errors.push('格式筛选必须为数组')
    } else if (src.formats.some((x) => typeof x !== 'string')) {
      errors.push('格式筛选项必须为字符串')
    } else {
      const formats = Array.from(
        new Set(
          (src.formats as string[])
            .map((x) => x.trim().toLowerCase())
            .filter((x) => x !== ''),
        ),
      )
      if (formats.length > 0) filter.formats = formats
    }
  }

  // 字符串维度（子串匹配）
  for (const { key, label } of STRING_FILTER_KEYS) {
    const value = src[key]
    if (value === undefined || value === null) continue
    if (typeof value !== 'string') {
      errors.push(`${label}必须为字符串`)
      continue
    }
    const trimmed = value.trim()
    if (trimmed !== '') filter[key] = trimmed
  }

  // 数值维度
  const numeric = filter as Record<string, unknown>
  for (const { key, label, integer, min, max } of NUMBER_FILTER_KEYS) {
    const value = src[key]
    if (value === undefined || value === null) continue
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      errors.push(`${label}必须为数字`)
      continue
    }
    if (integer && !Number.isInteger(value)) {
      errors.push(`${label}必须为整数`)
      continue
    }
    if (min !== undefined && value < min) {
      errors.push(`${label}不能小于 ${min}`)
      continue
    }
    if (max !== undefined && value > max) {
      errors.push(`${label}不能大于 ${max}`)
      continue
    }
    numeric[key] = value
  }

  // 区间合法性（上下界同时存在且倒置）
  if (
    filter.minDurationSec !== undefined &&
    filter.maxDurationSec !== undefined &&
    filter.minDurationSec > filter.maxDurationSec
  ) {
    errors.push('时长区间无效：最短时长不能大于最长时长')
  }
  if (
    filter.minYear !== undefined &&
    filter.maxYear !== undefined &&
    filter.minYear > filter.maxYear
  ) {
    errors.push('年份区间无效：起始年份不能大于结束年份')
  }
  if (
    filter.minReleaseDate !== undefined &&
    filter.maxReleaseDate !== undefined &&
    filter.minReleaseDate > filter.maxReleaseDate
  ) {
    errors.push('发行时间区间无效：起始时间不能晚于结束时间')
  }

  // 歌词开关互斥
  const lyricFlags: Array<{ key: 'hasLyric' | 'noLyric'; label: string }> = [
    { key: 'hasLyric', label: '有歌词' },
    { key: 'noLyric', label: '无歌词' },
  ]
  for (const { key, label } of lyricFlags) {
    const value = src[key]
    if (value === undefined || value === null) continue
    if (typeof value !== 'boolean') {
      errors.push(`${label}筛选项必须为布尔值`)
      continue
    }
    if (value) filter[key] = true
  }
  if (filter.hasLyric && filter.noLyric) {
    errors.push('「有歌词」与「无歌词」不能同时启用')
  }

  // 排序
  let sort: SmartSortKey = 'recent'
  if (input.sort !== undefined && input.sort !== null) {
    if (typeof input.sort !== 'string' || !SMART_SORT_KEYS.includes(input.sort as SmartSortKey)) {
      errors.push('排序维度无效')
    } else {
      sort = input.sort as SmartSortKey
    }
  }

  // 上限
  let limit: number | undefined
  if (input.limit !== undefined && input.limit !== null) {
    if (
      typeof input.limit !== 'number' ||
      !Number.isFinite(input.limit) ||
      !Number.isInteger(input.limit) ||
      input.limit <= 0
    ) {
      errors.push('歌曲上限必须为正整数')
    } else {
      limit = input.limit
    }
  }

  if (errors.length > 0) throw new SmartRuleValidationError(errors)

  const rule: SmartRule = { filter, sort }
  if (limit !== undefined) rule.limit = limit
  return rule
}

/** 宽松校验：返回规范化结果或错误列表（不抛异常，供备份导入收集字段问题） */
export function validateSmartRule(
  input: unknown,
): { ok: true; rule: SmartRule } | { ok: false; errors: string[] } {
  try {
    return { ok: true, rule: sanitizeSmartRule(input) }
  } catch (error) {
    if (error instanceof SmartRuleValidationError) return { ok: false, errors: error.errors }
    return { ok: false, errors: [error instanceof Error ? error.message : '智能规则无效'] }
  }
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** epoch ms → 本地 YYYY-MM-DD（与编辑器 date 输入一致） */
export function formatRuleDate(ms: number): string {
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

/** 规则摘要 chips（歌单头部展示，人类可读） */
export function summarizeSmartRule(rule: SmartRule): string[] {
  const chips: string[] = []
  const f = rule.filter ?? {}

  if (f.formats && f.formats.length > 0) chips.push(`格式：${f.formats.join(' / ')}`)
  if (f.artist) chips.push(`艺术家：${f.artist}`)
  if (f.genre) chips.push(`流派：${f.genre}`)
  if (f.releaseCompany) chips.push(`发行公司：${f.releaseCompany}`)
  if (f.releasePlatform) chips.push(`发行平台：${f.releasePlatform}`)
  if (f.folder) chips.push(`文件夹：${f.folder === OTHER_FOLDER ? '其他导入' : f.folder}`)

  if (f.minYear !== undefined && f.maxYear !== undefined) {
    chips.push(`年份：${f.minYear}–${f.maxYear}`)
  } else if (f.minYear !== undefined) {
    chips.push(`年份 ≥ ${f.minYear}`)
  } else if (f.maxYear !== undefined) {
    chips.push(`年份 ≤ ${f.maxYear}`)
  }

  if (f.minDurationSec !== undefined && f.maxDurationSec !== undefined) {
    chips.push(`时长：${formatDuration(f.minDurationSec)}–${formatDuration(f.maxDurationSec)}`)
  } else if (f.minDurationSec !== undefined) {
    chips.push(`时长 ≥ ${formatDuration(f.minDurationSec)}`)
  } else if (f.maxDurationSec !== undefined) {
    chips.push(`时长 ≤ ${formatDuration(f.maxDurationSec)}`)
  }

  if (f.minReleaseDate !== undefined && f.maxReleaseDate !== undefined) {
    chips.push(`发行时间：${formatRuleDate(f.minReleaseDate)}–${formatRuleDate(f.maxReleaseDate)}`)
  } else if (f.minReleaseDate !== undefined) {
    chips.push(`发行时间 ≥ ${formatRuleDate(f.minReleaseDate)}`)
  } else if (f.maxReleaseDate !== undefined) {
    chips.push(`发行时间 ≤ ${formatRuleDate(f.maxReleaseDate)}`)
  }

  if (f.hasLyric) chips.push('有歌词')
  if (f.noLyric) chips.push('无歌词')

  const sortKey: SmartSortKey = rule.sort ?? 'recent'
  chips.push(`排序：${SMART_SORT_LABELS[sortKey]}`)
  if (rule.limit !== undefined) chips.push(`上限：${rule.limit} 首`)

  return chips
}
