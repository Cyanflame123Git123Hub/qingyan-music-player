/**
 * lyricLibraryFilter - 歌词库三态筛选（纯函数，可单测）
 *
 * 单一真源：与音乐库 `libraryFilter.ts` 的 `noLyric` / `hasLyric` 同口径——
 * - `linked` = 磁盘真实态 `has`
 * - `missing` = 已探测缺失 `missing`（`unknown` 不误判为缺失）
 * - `all` = 不过滤，`unknown` 仅在「全部」中出现，徽标保留「未检测」
 * 搜索词与三态为 AND 组合，复用 `matchSongQuery` 与音乐库一致。
 */

import type { Song } from '@/types'
import { matchSongQuery } from '@/utils/libraryFilter'

export type LyricStatus = 'has' | 'missing' | 'unknown'
export type LyricLinkFilter = 'all' | 'linked' | 'missing'

/** 曲库级歌词存在性缓存（结构兼容 Map<string, LyricExistenceEntry>） */
export type LyricExistenceLookup = Map<string, { status: LyricStatus; path?: string | null }>

/** 歌词库默认态：已关联（对齐 2.5.20 封面图库） */
export const DEFAULT_LYRIC_LINK_FILTER: LyricLinkFilter = 'linked'

export function lyricStatusOf(songId: string, existence: LyricExistenceLookup): LyricStatus {
  return existence.get(songId)?.status ?? 'unknown'
}

export function matchesLyricLinkFilter(status: LyricStatus, filter: LyricLinkFilter): boolean {
  if (filter === 'all') return true
  if (filter === 'linked') return status === 'has'
  return status === 'missing'
}

/** 搜索 + 三态筛选（AND）；不修改原数组 */
export function filterLyricLibrarySongs(
  songs: Song[],
  query: string,
  filter: LyricLinkFilter,
  existence: LyricExistenceLookup,
): Song[] {
  const q = query.trim()
  return songs.filter((s) => {
    if (filter !== 'all' && !matchesLyricLinkFilter(lyricStatusOf(s.id, existence), filter)) return false
    if (q && !matchSongQuery(s, q)) return false
    return true
  })
}

/** 三态全库计数（不受当前搜索影响，供分段按钮展示） */
export function countLyricLinkFilters(
  songs: Song[],
  existence: LyricExistenceLookup,
): Record<LyricLinkFilter, number> {
  let linked = 0
  let missing = 0
  for (const s of songs) {
    const status = lyricStatusOf(s.id, existence)
    if (status === 'has') linked++
    else if (status === 'missing') missing++
  }
  return { all: songs.length, linked, missing }
}
