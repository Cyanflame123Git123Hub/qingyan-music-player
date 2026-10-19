/**
 * 歌单数据模型
 */

export interface Playlist {
  id: string
  name: string
  songIds: string[]
  createdAt: number
  updatedAt: number
  /**
   * 数据版本号（并发控制）：每次写入 +1。
   * 历史数据无此字段时按 v1 处理。
   */
  version?: number
}

export type PlaylistSort = 'name' | 'createdAt' | 'songCount'
