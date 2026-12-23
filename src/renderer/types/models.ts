/**
 * 应用层数据模型
 */

import { Song, Artist, Album, PlayMode } from './base'

// ============================================================================
// 音乐库状态
// ============================================================================

export interface LibraryState {
  songs: Map<string, Song>
  artists: Map<string, Artist>
  albums: Map<string, Album>
  folders: Map<string, Song[]>   // folderPath -> songs
  isLoading: boolean
  lastScanTime: number | null
  error: string | null
}

// ============================================================================
// 播放队列
// ============================================================================

export interface QueueItem {
  song: Song
  source?: string   // 来源标识（歌单ID、搜索结果等）
}

export interface QueueState {
  items: QueueItem[]
  currentIndex: number
  mode: PlayMode
  history: QueueItem[]   // 已播放历史
  /** 「下一首播放」插队队列（§9.8）：FIFO，playNext 优先于播放模式消费 */
  interrupt: QueueItem[]
}

// ============================================================================
// 插件状态
// ============================================================================

export interface PluginStatus {
  id: string
  name: string
  version: string
  enabled: boolean
  error: string | null
}
