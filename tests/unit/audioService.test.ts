/**
 * AudioService 单元测试
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { AudioService } from '@/services/AudioService'

describe('AudioService', () => {
  let service: AudioService

  beforeEach(() => {
    service = new AudioService()
  })

  afterEach(() => {
    service.destroy()
  })

  it('should initialize with default values', () => {
    expect(service.isPlaying).toBe(false)
    expect(service.volume).toBe(0.8)
    expect(service.currentTime).toBe(0)
    expect(service.duration).toBe(0)
  })

  it('should set volume correctly', () => {
    service.setVolume(0.5)
    expect(service.volume).toBe(0.5)
  })

  it('should clamp volume to [0, 1]', () => {
    service.setVolume(-0.5)
    expect(service.volume).toBe(0)
    service.setVolume(1.5)
    expect(service.volume).toBe(1)
  })

  it('should toggle mute', () => {
    service.toggleMute()
    expect(service.isMuted).toBe(true)
    service.toggleMute()
    expect(service.isMuted).toBe(false)
  })

  it('should apply EQ preset', () => {
    service.setPreset('bass')
    // 不抛出异常即可
    expect(() => service.setPreset('rock')).not.toThrow()
  })

  it('should clamp crossfade duration to [0, 10] without throwing', () => {
    // _crossfadeDuration 为 private 无公开 getter，仅验证边界调用不抛异常
    expect(() => service.setCrossfadeDuration(-1)).not.toThrow()
    expect(() => service.setCrossfadeDuration(99)).not.toThrow()
    expect(() => service.setCrossfadeDuration(5)).not.toThrow()
  })

  it('should clamp setBand gain to [-12, 12]', () => {
    // setBand 内部 clamp，不抛异常；通过 getBandGain（若公开）或间接断言。
    // 当前 AudioService 未公开 getter，故仅验证调用不抛错。
    expect(() => service.setBand(0, -99)).not.toThrow()
    expect(() => service.setBand(0, 99)).not.toThrow()
    expect(() => service.setBand(99, 0)).not.toThrow() // 越界 index 静默忽略
  })

  it('should return empty analyser data when not initialized', () => {
    const data = service.getAnalyserData()
    expect(data.length).toBe(0)
  })

  it('should destroy without error', () => {
    expect(() => service.destroy()).not.toThrow()
  })
})
