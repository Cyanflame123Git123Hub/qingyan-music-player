/**
 * libraryFilter - 音乐库详细筛选（纯函数，可单测）
 *
 * T15：从「格式/时长/年份/有歌词/发行公司/发行时间/发行平台/流派/艺术家」
 * 多维度筛选曲库，供 LibraryView 筛选条使用。
 *
 * 设计：
 * - 每个维度独立可选，未选 = 不过滤（全量通过）
 * - 多条件之间为 AND 语义（全部满足才保留）
 * - 不修改原数组，返回过滤后的 Song[]
 */

import type { Song } from '@/types'

/** 筛选状态（全部字段可选，undefined / '' / null 表示该维度不过滤） */
export interface LibraryFilter {
  /** 格式（mp3/flac/wav/ogg/m4a/aac/wma/opus）；多选 */
  formats?: string[]
  /** 时长下限（秒）；undefined = 不限 */
  minDurationSec?: number
  /** 时长上限（秒）；undefined = 不限 */
  maxDurationSec?: number
  /** 年份下限；undefined = 不限 */
  minYear?: number
  /** 年份上限；undefined = 不限 */
  maxYear?: number
  /** 仅显示有歌词文件的歌曲 */
  hasLyric?: boolean
  /** 仅显示无歌词文件的歌曲 */
  noLyric?: boolean
  /** 发行公司（子串匹配，大小写不敏感） */
  releaseCompany?: string
  /** 发行时间下限（epoch ms）；undefined = 不限 */
  minReleaseDate?: number
  /** 发行时间上限（epoch ms）；undefined = 不限 */
  maxReleaseDate?: number
  /** 发行平台名称（子串匹配，大小写不敏感；匹配任一平台即命中） */
  releasePlatform?: string
  /** 流派（子串匹配，大小写不敏感） */
  genre?: string
  /** 艺术家（子串匹配，大小写不敏感） */
  artist?: string
}

/** 默认筛选状态：全部维度不过滤 */
export const EMPTY_FILTER: LibraryFilter = {}

/** 判断筛选是否激活（任一维度非空即为激活） */
export function isFilterActive(f: LibraryFilter): boolean {
  return (
    (f.formats && f.formats.length > 0) ||
    f.minDurationSec !== undefined ||
    f.maxDurationSec !== undefined ||
    f.minYear !== undefined ||
    f.maxYear !== undefined ||
    f.hasLyric === true ||
    f.noLyric === true ||
    (f.releaseCompany ?? '').trim() !== '' ||
    f.minReleaseDate !== undefined ||
    f.maxReleaseDate !== undefined ||
    (f.releasePlatform ?? '').trim() !== '' ||
    (f.genre ?? '').trim() !== '' ||
    (f.artist ?? '').trim() !== ''
  )
}

/** 从 Song.path 提取扩展名（小写，不含点） */
function extOf(path: string): string {
  const dot = path.lastIndexOf('.')
  return dot >= 0 ? path.slice(dot + 1).toLowerCase() : ''
}

/**
 * 统一歌曲搜索匹配（T-搜索优化）：按 searchKey（title/artist/album 小写拼接）做子串匹配。
 * - 单一真源：播放页 / 音乐库 / 歌词库等各视图共用同一匹配口径，避免逻辑漂移；
 * - searchKey 缺失（旧数据）时 fallback 临时拼接，与入库 generateSearchKey 口径一致。
 * 空词返回 true（不过滤）。
 */
export function matchSongQuery(song: Song, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  const key = song.searchKey ?? `${song.title} ${song.artist} ${song.album}`.toLowerCase().trim()
  return key.includes(q)
}

/** 核心筛选函数：对 songs 数组按 filter 过滤（AND 语义） */
export function filterSongs(songs: Song[], f: LibraryFilter): Song[] {
  // 快速路径：筛选未激活时直接返回原数组（避免无谓 O(n) 遍历）
  if (!isFilterActive(f)) return songs

  const fmtSet = f.formats && f.formats.length > 0 ? new Set(f.formats.map((x) => x.toLowerCase())) : null
  const artistQ = f.artist?.trim().toLowerCase() || null
  const genreQ = f.genre?.trim().toLowerCase() || null
  const companyQ = f.releaseCompany?.trim().toLowerCase() || null
  const platformQ = f.releasePlatform?.trim().toLowerCase() || null

  return songs.filter((s) => {
    // 格式
    if (fmtSet) {
      const ext = extOf(s.path)
      if (!fmtSet.has(ext)) return false
    }
    // 时长
    if (f.minDurationSec !== undefined) {
      // duration=0 视为未探测：不限定时长时保留，限定时长时 0 不满足 min>0
      if (s.duration < f.minDurationSec) return false
    }
    if (f.maxDurationSec !== undefined) {
      if (s.duration > f.maxDurationSec) return false
    }
    // 年份
    if (f.minYear !== undefined) {
      if (s.year === undefined || s.year < f.minYear) return false
    }
    if (f.maxYear !== undefined) {
      if (s.year === undefined || s.year > f.maxYear) return false
    }
    // 歌词
    if (f.hasLyric && !s.lyricPath) return false
    if (f.noLyric && s.lyricPath) return false
    // 发行公司
    if (companyQ) {
      if (!s.releaseCompany || !s.releaseCompany.toLowerCase().includes(companyQ)) return false
    }
    // 发行时间
    if (f.minReleaseDate !== undefined) {
      if (s.releaseDate === undefined || s.releaseDate < f.minReleaseDate) return false
    }
    if (f.maxReleaseDate !== undefined) {
      if (s.releaseDate === undefined || s.releaseDate > f.maxReleaseDate) return false
    }
    // 发行平台（任一平台名命中即通过）
    if (platformQ) {
      const hit = s.releasePlatforms?.some(
        (p) => p.name && p.name.toLowerCase().includes(platformQ),
      )
      if (!hit) return false
    }
    // 流派
    if (genreQ) {
      if (!s.genre || !s.genre.toLowerCase().includes(genreQ)) return false
    }
    // 艺术家
    if (artistQ) {
      if (!s.artist || !s.artist.toLowerCase().includes(artistQ)) return false
    }
    return true
  })
}

/** 统计筛选后保留的维度数量（用于 UI 显示「已筛选 N 项」） */
export function activeFilterCount(f: LibraryFilter): number {
  let n = 0
  if (f.formats && f.formats.length > 0) n++
  if (f.minDurationSec !== undefined || f.maxDurationSec !== undefined) n++
  if (f.minYear !== undefined || f.maxYear !== undefined) n++
  if (f.hasLyric || f.noLyric) n++
  if (f.releaseCompany?.trim()) n++
  if (f.minReleaseDate !== undefined || f.maxReleaseDate !== undefined) n++
  if (f.releasePlatform?.trim()) n++
  if (f.genre?.trim()) n++
  if (f.artist?.trim()) n++
  return n
}

/** 从 songs 集合派生可用的筛选选项（去重 + 排序，供下拉框使用） */
export function deriveFilterOptions(songs: Song[]): {
  formats: string[]
  artists: string[]
  genres: string[]
  releaseCompanies: string[]
  releasePlatforms: string[]
  years: number[]
} {
  const fmtSet = new Set<string>()
  const artistSet = new Set<string>()
  const genreSet = new Set<string>()
  const companySet = new Set<string>()
  const platformSet = new Set<string>()
  const yearSet = new Set<number>()

  for (const s of songs) {
    const ext = extOf(s.path)
    if (ext) fmtSet.add(ext)
    if (s.artist) artistSet.add(s.artist)
    if (s.genre) genreSet.add(s.genre)
    if (s.releaseCompany) companySet.add(s.releaseCompany)
    if (s.year !== undefined) yearSet.add(s.year)
    for (const p of s.releasePlatforms ?? []) {
      if (p.name) platformSet.add(p.name)
    }
  }

  const sortStr = (a: string, b: string) => a.localeCompare(b, 'zh')
  return {
    formats: Array.from(fmtSet).sort(),
    artists: Array.from(artistSet).sort(sortStr),
    genres: Array.from(genreSet).sort(sortStr),
    releaseCompanies: Array.from(companySet).sort(sortStr),
    releasePlatforms: Array.from(platformSet).sort(sortStr),
    years: Array.from(yearSet).sort((a, b) => a - b),
  }
}
