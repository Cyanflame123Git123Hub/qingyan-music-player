/**
 * librarySort - 音乐库列表排序（R9）
 *
 * 排序偏好持久化在 settingsStore.librarySort（与 libraryColumns 同口径）。
 * - title：默认标题序，直接复用 libraryStore.selectSortedSongs 的增量缓存序，
 *   零额外成本；降序由调用方对该结果做一次反转（不重建增量缓存）；
 * - duration / addedAt：数值列，在筛选前对全量排序列表做一次稳定排序，
 *   缺值（0 / undefined）排到末尾，同级用标题序兜底保证确定性。
 */

import type { Song } from '@/types'
import type { LibrarySort } from '@/types/api'
import { compareSongsByTitle } from '@/stores/libraryStore'

/** 合法排序键 / 方向（脏数据清洗用） */
const SORT_KEYS = new Set(['title', 'duration', 'addedAt'])
const DIRS = new Set(['asc', 'desc'])

/** 清洗持久化值：缺字段 / 非法键 / 非法方向一律回落标题升序 */
export function normalizeLibrarySort(value: unknown): LibrarySort {
  const src = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  const key = typeof src.key === 'string' && SORT_KEYS.has(src.key)
    ? src.key as LibrarySort['key']
    : 'title'
  const dir = typeof src.dir === 'string' && DIRS.has(src.dir)
    ? src.dir as LibrarySort['dir']
    : key === 'title' ? 'asc' : 'desc'
  return { key, dir }
}

/**
 * 按排序偏好生成确定性比较器。
 * title 维度返回 null：调用方应复用 selectSortedSongs 的增量缓存结果（升序），
 * 若 normalizeLibrarySort(sort).dir === 'desc' 则对该结果 .slice().reverse()。
 * 数值因子在生成比较器时一次性取出（避免每次比较重取字段）；同级 / 缺值用标题序兜底。
 */
export function librarySortComparator(sort: LibrarySort): ((a: Song, b: Song) => number) | null {
  const { key, dir } = normalizeLibrarySort(sort)
  if (key === 'title') return null
  const factorOf = key === 'duration' ? ((s: Song) => s.duration) : ((s: Song) => s.addedAt)
  const fa = (s: Song): number => factorOf(s)
  const sign = dir === 'asc' ? 1 : -1
  return (a, b) => {
    const va = fa(a)
    const vb = fa(b)
    // 缺值（0）排末尾：单方缺值直接沉底，双方缺值按标题序
    if (va <= 0 || vb <= 0) {
      if (va <= 0 && vb <= 0) return compareSongsByTitle(a, b)
      return va <= 0 ? 1 : -1
    }
    if (va !== vb) return va < vb ? -sign : sign
    return compareSongsByTitle(a, b)
  }
}

/**
 * 应用排序偏好：title 复用增量缓存升序（降序时廉价反转），
 * duration / addedAt 做一次稳定重排。返回新数组或原数组引用。
 */
export function applyLibrarySort(songs: Song[], sort: LibrarySort): Song[] {
  const cmp = librarySortComparator(sort)
  if (cmp) return songs.slice().sort(cmp)
  return normalizeLibrarySort(sort).dir === 'desc' ? songs.slice().reverse() : songs
}
