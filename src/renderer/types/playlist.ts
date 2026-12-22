/**
 * 歌单数据模型
 *
 * 两种歌单：
 * - 手动歌单（无 rule）：songIds 为静态歌曲 id 数组，内容创建后固化（现状）
 * - 智能歌单（有 rule）：songIds 恒为空，内容实时按 rule 从曲库派生（动态视图，无失效引用）
 */

import type { LibraryFilter } from '@/utils/libraryFilter'

/** 智能歌单排序维度（派生内容后的二次排序） */
export type SmartSortKey = 'recent' | 'title' | 'duration' | 'artist'

/**
 * 智能歌单规则：内容实时从曲库派生（复用 libraryFilter 的 8 维筛选 + 一个排序维度）。
 * 单一真源：筛选条件与 LibraryView 筛选条共用 LibraryFilter，不重造匹配逻辑。
 */
export interface SmartRule {
  /** 筛选条件（AND 语义，复用 libraryFilter）；全空 = 匹配全曲库 */
  filter: LibraryFilter
  /** 派生内容排序（缺省 'recent'：最近播放优先；统计未启用时退化为标题） */
  sort?: SmartSortKey
  /** 可选上限（取前 N 首，避免全曲库命中时歌单过大） */
  limit?: number
}

/** 判断歌单是否为智能歌单 */
export function isSmartPlaylist(pl: Pick<Playlist, 'rule'>): boolean {
  return pl.rule !== undefined && pl.rule !== null
}

export interface Playlist {
  id: string
  name: string
  /** 手动歌单：歌曲 id 列表；智能歌单：恒为空数组（内容由 rule 派生） */
  songIds: string[]
  createdAt: number
  updatedAt: number
  /**
   * 数据版本号（并发控制）：每次写入 +1。
   * 历史数据无此字段时按 v1 处理。
   */
  version?: number
  /** 智能规则；存在即为智能歌单（动态视图），缺省 = 手动歌单 */
  rule?: SmartRule
}

export type PlaylistSort = 'name' | 'createdAt' | 'songCount'
