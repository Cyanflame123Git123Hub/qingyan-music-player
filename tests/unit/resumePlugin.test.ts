/**
 * ResumePlugin 单元测试
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { ResumePlugin } from '@/plugins/ResumePlugin'

describe('ResumePlugin', () => {
  let plugin: ResumePlugin

  beforeEach(() => {
    plugin = new ResumePlugin()
  })

  it('should not resume when disabled', () => {
    plugin.setConfig('enabled', false)
    const result = plugin.checkResume('/path/to/song.mp3')
    expect(result.canResume).toBe(false)
  })

  it('should not resume when position is below threshold', () => {
    plugin['data'] = { songPath: '/path/to/song.mp3', position: 3, savedAt: Date.now() }
    const result = plugin.checkResume('/path/to/song.mp3')
    expect(result.canResume).toBe(false)
  })

  it('should resume when position is above threshold', () => {
    plugin.setConfig('enabled', true)
    plugin.setConfig('thresholdSeconds', 5)
    plugin['data'] = { songPath: '/path/to/song.mp3', position: 10, savedAt: Date.now() }
    const result = plugin.checkResume('/path/to/song.mp3')
    expect(result.canResume).toBe(true)
    expect(result.position).toBe(10)
  })

  it('should not resume different song', () => {
    plugin['data'] = { songPath: '/path/to/song-a.mp3', position: 10, savedAt: Date.now() }
    const result = plugin.checkResume('/path/to/song-b.mp3')
    expect(result.canResume).toBe(false)
  })

  it('should clear position', () => {
    plugin['data'] = { songPath: '/path/to/song.mp3', position: 10, savedAt: Date.now() }
    plugin.clearPosition()
    expect(plugin['data'].songPath).toBeNull()
    expect(plugin['data'].position).toBe(0)
  })
})
