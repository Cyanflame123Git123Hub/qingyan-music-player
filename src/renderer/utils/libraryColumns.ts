/**
 * libraryColumns - 音乐库列表列配置
 *
 * 序号 / 标题 / 时长 / 操作为固定列；其余信息列由用户自选并持久化
 * （settingsStore.libraryColumns）。默认只保留艺术家与专辑——年份、流派在
 * 多数曲库里为空，常驻会浪费一整列宽度。
 */

import type { LibraryColumnKey, Song } from '@/types'
import { formatBitrate, formatBytes, formatSampleRate } from './audioAnalysis'

export interface LibraryColumnDef {
  key: LibraryColumnKey
  label: string
  /** 固定宽度（数值列）；与 minWidth 二选一 */
  width?: number
  /** 最小宽度（文本列，随表格伸缩） */
  minWidth?: number
  align?: 'left' | 'right'
  /** 单元格展示文本；空值返回 null，渲染层统一回落「—」 */
  text: (song: Song) => string | null | undefined
}

/** 本地日期（不含时间）：发行日期 / 加入曲库只关心年月日 */
function formatDate(ts?: number): string | null {
  return ts && ts > 0 ? new Date(ts).toLocaleDateString('zh-CN') : null
}

/** 全部可选列定义：顺序即表头渲染顺序 */
export const LIBRARY_COLUMN_DEFS: LibraryColumnDef[] = [
  { key: 'artist', label: '艺术家', minWidth: 100, text: (s) => s.artist || null },
  { key: 'album', label: '专辑', minWidth: 100, text: (s) => s.album || null },
  // 列名与歌曲详情同口径（发行年份 / 码率 / 采样率…）；宽度按「表头文字不换行」预留
  { key: 'year', label: '发行年份', width: 82, text: (s) => (s.year ? String(s.year) : null) },
  { key: 'genre', label: '流派', width: 90, text: (s) => s.genre || null },
  { key: 'bitrate', label: '码率', width: 88, align: 'right', text: (s) => (s.bitrate ? formatBitrate(s.bitrate) : null) },
  { key: 'sampleRate', label: '采样率', width: 88, align: 'right', text: (s) => (s.sampleRate ? formatSampleRate(s.sampleRate) : null) },
  { key: 'fileSize', label: '文件大小', width: 92, align: 'right', text: (s) => (s.fileSize ? formatBytes(s.fileSize) : null) },
  { key: 'addedAt', label: '加入曲库', width: 100, text: (s) => formatDate(s.addedAt) },
  { key: 'releaseDate', label: '发行日期', width: 100, text: (s) => formatDate(s.releaseDate) },
  { key: 'releaseCompany', label: '发行公司', minWidth: 110, text: (s) => s.releaseCompany || null },
  { key: 'copyright', label: '版权来源', minWidth: 110, text: (s) => s.copyright || null },
]

const ALL_KEYS = new Set<string>(LIBRARY_COLUMN_DEFS.map((d) => d.key))

/** 默认列：艺术家 + 专辑（年份 / 流派默认隐藏） */
export const DEFAULT_LIBRARY_COLUMNS: LibraryColumnKey[] = ['artist', 'album']

/**
 * 校验并清洗持久化值。
 *
 * localStorage 是唯一能绕过类型系统的入口：脏数据（非数组 / 非法键 / 重复项）
 * 必须在这里收敛，否则表头会渲染出取值恒为空的空列。
 * 注意空数组是合法值（用户只想看标题 / 时长），不能回落默认。
 */
export function normalizeLibraryColumns(value: unknown): LibraryColumnKey[] {
  if (!Array.isArray(value)) return [...DEFAULT_LIBRARY_COLUMNS]
  const out: LibraryColumnKey[] = []
  for (const item of value) {
    if (typeof item !== 'string' || !ALL_KEYS.has(item)) continue
    const key = item as LibraryColumnKey
    if (!out.includes(key)) out.push(key)
  }
  return out
}

/** 按定义顺序解析为列定义列表（用户点选顺序不影响表头顺序） */
export function resolveLibraryColumns(keys: readonly LibraryColumnKey[]): LibraryColumnDef[] {
  const picked = new Set(normalizeLibraryColumns(keys as unknown))
  return LIBRARY_COLUMN_DEFS.filter((d) => picked.has(d.key))
}

/** 切换某一列的显隐，返回按定义顺序排列的新配置 */
export function toggleLibraryColumn(
  current: readonly LibraryColumnKey[],
  key: LibraryColumnKey,
): LibraryColumnKey[] {
  const picked = normalizeLibraryColumns(current as unknown)
  const next = picked.includes(key) ? picked.filter((k) => k !== key) : [...picked, key]
  return resolveLibraryColumns(next).map((d) => d.key)
}
