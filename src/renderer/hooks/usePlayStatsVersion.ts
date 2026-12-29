/**
 * usePlayStatsVersion - 订阅核心播放统计变化
 *
 * 播放结束、重置、治理清理重载时，版本号递增并触发组件重渲染，
 * 让播放页统计卡 / 艺人中心 / 歌曲详情等直接读取 getPlayStats() 的组件实时刷新，
 * 不再依赖父组件碰巧重渲染。
 */
import { useSyncExternalStore } from 'react'
import { getPlayStatsVersion, subscribePlayStats } from '@/services/playStats'

export function usePlayStatsVersion(): number {
  return useSyncExternalStore(subscribePlayStats, getPlayStatsVersion, getPlayStatsVersion)
}
