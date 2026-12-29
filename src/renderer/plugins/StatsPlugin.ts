/**
 * StatsPlugin - 播放统计插件（v3.0，展示 / 扩展薄壳）
 *
 * 演进说明：
 * - 统计的计数与持久化已收回核心服务 `@/services/playStats`（艺人中心、歌曲详情、播放统计面板、
 *   智能播放列表、日记成长迁移都依赖它，不能因插件被停用而断链）；
 * - 本插件不再自己订阅音频、不再写 storage，只作为「统计展示 / 扩展」的能力入口保留公开 API，
 *   并把 manifest 标记为 `core: true`（设置页不可停用）；
 * - 公开方法（getStats / getTopSongs / getTopArtists / getFormattedTotalTime / resetStats）保留，
 *   内部全部委托核心服务，既有调用方与测试无需感知迁移。
 */

import { BasePlugin } from './PluginBase'
import {
  formatPlayTime,
  getPlayStats,
  getTopPlayedArtists,
  getTopPlayedSongs,
  resetPlayStats,
  type PlayStatArtist,
  type PlayStatSong,
  type PlayStatsData,
} from '@/services/playStats'

export type { PlayStatArtist, PlayStatSong, PlayStatsData }

/** 兼容旧命名：StatsData 即核心服务的统计快照结构 */
export type StatsData = PlayStatsData

export class StatsPlugin extends BasePlugin {
  constructor() {
    super({
      id: 'stats',
      name: '播放统计',
      version: '3.0.0',
      description: '展示播放次数、时长与最常播放（数据由核心统计服务提供，插件不可停用）',
      author: 'Music Player Team',
      icon: '📊',
      // 计数已收回核心，插件本身不再读取音频
      permissions: [],
      core: true,
    })
  }

  // Public API：全部委托核心统计服务
  getStats(): PlayStatsData {
    return getPlayStats()
  }

  getFormattedTotalTime(): string {
    return formatPlayTime(getPlayStats().totalTime)
  }

  getTopSongs(n = 10): PlayStatSong[] {
    return getTopPlayedSongs(n)
  }

  getTopArtists(n = 10): PlayStatArtist[] {
    return getTopPlayedArtists(n)
  }

  resetStats(): void {
    resetPlayStats()
  }
}
