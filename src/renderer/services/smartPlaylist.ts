/**
 * smartPlaylist - 智能歌单派生引擎（纯函数，可单测）
 *
 * 智能歌单 = 动态视图：内容由 SmartRule（复用 libraryFilter 8 维筛选 + 排序维度）
 * 从当前曲库实时派生，不存 songIds，因此无失效引用、曲库变化自动反映。
 *
 * 设计：
 * - 派生 = filterSongs（AND 筛选）→ 排序 → 可选 limit 截断，全纯函数、无副作用
 * - 排序维度 'recent' 需"最近播放"信号：由调用方传 recentOrder（songId → 时间戳，
 *   可来自 StatsPlugin per-song 计数 / 日记 dailyRecords）；缺省退化为
 *   updatedAt → addedAt → 标题，保证统计未启用时仍有确定排序
 * - 旧数据无 rule 的手动歌单不经过本模块，行为不变
 */

import type { Song } from '@/types'
import { filterSongs, isFilterActive, type LyricStatusResolver } from '@/utils/libraryFilter'
import { isSmartPlaylist, type SmartRule, type SmartSortKey } from '@/types/playlist'
import type { LyricExistenceEntry } from '@/services/LyricExistenceService'
import { PluginManager } from '@/plugins/PluginManager'
import { StatsPlugin } from '@/plugins/StatsPlugin'

/** 最近播放序：songId → 时间戳（越大越新）；缺省时 recent 排序退化 */
export type RecentOrder = Map<string, number> | Record<string, number>

/** 由曲库级歌词真实态缓存构造 filterSongs 的解析器（与音乐库/歌词库同口径） */
export function lyricStatusFromExistence(
  existence: Map<string, LyricExistenceEntry>,
): LyricStatusResolver {
  return (song) => existence.get(song.id)?.status
}

function toRecentMap(order?: RecentOrder): Map<string, number> | undefined {
  if (!order) return undefined
  return order instanceof Map ? order : new Map(Object.entries(order))
}

/** 单首歌曲在给定 recent 序下的"最近度"权重（缺省退化 updatedAt→addedAt→0） */
function recencyWeight(song: Song, recent?: Map<string, number>): number {
  if (recent) {
    const v = recent.get(song.id)
    if (typeof v === 'number') return v
  }
  return song.updatedAt ?? song.addedAt ?? 0
}

/**
 * 派生智能歌单内容：按 rule 从全曲库筛选 + 排序 + 截断。
 * @param songs 当前曲库全量（调用方已排序与否皆可，引擎内部按 rule.sort 重排）
 * @param rule  智能规则
 * @param recent 可选"最近播放"序（songId → 时间戳）
 * @param folderRoots 授权音乐文件夹根（与 LibraryView 同源）
 * @param lyricStatus 歌词真实态解析器；有歌词/无歌词规则必传，否则回退旧的 lyricPath 字段导致误判
 * @returns 命中的 Song[]（已按 rule.sort 排序；limit 截断）
 */
export function deriveSmartSongs(
  songs: Song[],
  rule: SmartRule,
  recent?: RecentOrder,
  folderRoots: string[] = [],
  lyricStatus?: LyricStatusResolver,
): Song[] {
  // 筛选（AND 语义；未激活时快速路径返回原数组）
  // folderRoots 与 LibraryView 同源传入：folder=OTHER_FOLDER 的「其他导入」判断才能一致
  const filter = rule.filter ?? {}
  const filtered = isFilterActive(filter)
    ? filterSongs(songs, filter, folderRoots, lyricStatus)
    : songs

  const sortKey: SmartSortKey = rule.sort ?? 'recent'
  const recentMap = toRecentMap(recent)
  const sorted = sortSongs(filtered, sortKey, recentMap)
  return rule.limit && rule.limit > 0 ? sorted.slice(0, rule.limit) : sorted
}

/** 按维度排序（稳定：同权重保持筛选后的原顺序，便于大库下确定输出） */
function sortSongs(songs: Song[], key: SmartSortKey, recent?: Map<string, number>): Song[] {
  const cmp = (a: Song, b: Song): number => {
    switch (key) {
      case 'recent':
        return recencyWeight(b, recent) - recencyWeight(a, recent)
      case 'duration':
        return (b.duration || 0) - (a.duration || 0)
      case 'artist':
        return a.artist.localeCompare(b.artist, 'zh') || a.title.localeCompare(b.title, 'zh')
      case 'title':
      default:
        return a.title.localeCompare(b.title, 'zh') || a.artist.localeCompare(b.artist, 'zh')
    }
  }
  return [...songs].sort((a, b) => {
    const c = cmp(a, b)
    // 稳定兜底：主权重相同用 id 定序，避免不同引擎/平台排序差异
    return c !== 0 ? c : a.id.localeCompare(b.id)
  })
}

/**
 * 构建 StatsPlugin 的「最近播放序」：path → 最大 lastPlayed。
 * 统计未启用 / 未就绪时返回 undefined（调用方退化到 updatedAt 排序）。
 * 只读快照，不触碰插件内部状态。
 */
export function buildRecentOrder(): RecentOrder | undefined {
  try {
    const pm = PluginManager.getInstance()
    if (!pm.isEnabled('stats')) return undefined
    const plugin = pm.getPlugin<StatsPlugin>('stats')
    if (!plugin) return undefined
    const stats = plugin.getStats()
    const map = new Map<string, number>()
    for (const s of stats.songs) {
      if (s.path && s.lastPlayed > 0) {
        // 同一 path 取最新 lastPlayed（StatsPlugin 每 path 唯一，但防御性归并）
        map.set(s.path, Math.max(map.get(s.path) ?? 0, s.lastPlayed))
      }
    }
    return map.size > 0 ? map : undefined
  } catch {
    return undefined
  }
}

/**
 * 把「path → 最近播放时间戳」翻译为「songId → 时间戳」，
 * 供 deriveSmartSongs 的 recent 排序消费（Song.id ≠ path，需经曲库翻译）。
 */
export function toRecentOrderById(
  pathOrder: RecentOrder | undefined,
  songs: Song[],
): Map<string, number> | undefined {
  const src = toRecentMap(pathOrder)
  if (!src || src.size === 0) return undefined
  const out = new Map<string, number>()
  for (const s of songs) {
    const ts = src.get(s.path)
    if (typeof ts === 'number') out.set(s.id, ts)
  }
  return out
}

/** 便捷判断 + 派生：手动歌单原样返回 songIds 对应歌曲，智能歌单派生 */
export function resolvePlaylistSongs(
  playlist: { songIds: string[]; rule?: SmartRule } | undefined,
  allSongs: Song[],
  recent?: RecentOrder,
  folderRoots: string[] = [],
  lyricStatus?: LyricStatusResolver,
): Song[] {
  if (!playlist) return []
  if (isSmartPlaylist(playlist)) {
    return deriveSmartSongs(allSongs, playlist.rule!, recent, folderRoots, lyricStatus)
  }
  const byId = new Map(allSongs.map((s) => [s.id, s]))
  return playlist.songIds.map((id) => byId.get(id)).filter((s): s is Song => s !== undefined)
}
