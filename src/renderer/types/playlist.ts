/**
 * 歌单数据模型
 */

export interface Playlist {
  id: string
  name: string
  songIds: string[]
  createdAt: number
  updatedAt: number
}

export type PlaylistSort = 'name' | 'createdAt' | 'songCount'
