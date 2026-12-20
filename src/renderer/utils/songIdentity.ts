/**
 * 歌曲身份判定（纯函数，无 Dexie / DOM 依赖）
 *
 * 被 MusicLibrary 与数据治理引擎共用，保证"曲库去重"与"清理去重"
 * 使用完全一致的判定口径，避免两套规则产生数据漂移。
 */

import type { Song } from '@/types'

/** 时长匹配容差（秒）：两个时长差值 ≤ 此值视为相同时长 */
export const DURATION_TOLERANCE_SEC = 1

/** 规范化标题：忽略大小写与首尾空白 */
export function normalizeSongTitle(title: string): string {
  return title.trim().toLowerCase()
}

/**
 * 判断两首歌曲是否为重复（名称 + 时长 双维度匹配）。
 * 不要求艺术家相同；双方 duration 均为 0 时不判定重复。
 */
export function isDuplicateSong(a: Song, b: Song): boolean {
  if (normalizeSongTitle(a.title) !== normalizeSongTitle(b.title)) return false
  const da = a.duration
  const db = b.duration
  if (da === 0 && db === 0) return false
  if (da === 0 || db === 0) return false
  return Math.abs(da - db) <= DURATION_TOLERANCE_SEC
}

/**
 * 对歌曲数组进行双维度去重（名称 + 时长）。
 * 保留每组重复中首个出现的条目，返回去重后的数组。
 *
 * 按规范化标题分桶后仅在同名桶内比较时长，避免全表 O(n²)
 * （5000+ 曲库重复调用时曾耗时 2s+）。
 */
export function deduplicateSongs(songs: Song[]): Song[] {
  const kept: Song[] = []
  const buckets = new Map<string, Song[]>()
  for (const song of songs) {
    const key = normalizeSongTitle(song.title)
    const bucket = buckets.get(key)
    if (!bucket) {
      buckets.set(key, [song])
      kept.push(song)
      continue
    }
    let duplicate = false
    for (const existing of bucket) {
      if (isDuplicateSong(song, existing)) {
        duplicate = true
        break
      }
    }
    if (!duplicate) {
      bucket.push(song)
      kept.push(song)
    }
  }
  return kept
}

/**
 * 找出应被移除的重复歌曲（保留 addedAt 最早的一条）。
 * 按标题归一化分组后只与同组比较，避免全表 O(n²)。
 */
export function findDuplicateSongs(songs: readonly Song[]): Song[] {
  const sorted = [...songs].sort((a, b) => a.addedAt - b.addedAt)
  const groups = new Map<string, Song[]>()
  const duplicates: Song[] = []
  for (const song of sorted) {
    const key = normalizeSongTitle(song.title)
    const group = groups.get(key)
    if (!group) {
      groups.set(key, [song])
      continue
    }
    let duplicate = false
    for (const kept of group) {
      if (isDuplicateSong(song, kept)) {
        duplicate = true
        break
      }
    }
    if (duplicate) duplicates.push(song)
    else group.push(song)
  }
  return duplicates
}
