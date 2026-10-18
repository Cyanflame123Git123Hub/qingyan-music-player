/**
 * StatsPlugin 单元测试
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { StatsPlugin } from '@/plugins/StatsPlugin'

describe('StatsPlugin', () => {
  let plugin: StatsPlugin

  beforeEach(() => {
    plugin = new StatsPlugin()
  })

  it('should initialize with zero stats', () => {
    const stats = plugin.getStats()
    expect(stats.totalPlays).toBe(0)
    expect(stats.totalTime).toBe(0)
    expect(stats.mostPlayed).toBeNull()
  })

  it('should format total time', () => {
    plugin['stats'].totalTime = 3661 // 1小时1分
    expect(plugin.getFormattedTotalTime()).toBe('1小时1分钟')
  })

  it('should reset stats', () => {
    plugin['stats'].totalPlays = 100
    plugin.resetStats()
    expect(plugin.getStats().totalPlays).toBe(0)
  })
})
