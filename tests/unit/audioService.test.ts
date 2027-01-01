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

  it('旧引擎加载 Chromium 解不了的格式时 fail-fast：返回 false 并给出切换 mpv 的引导', async () => {
    const errors: string[] = []
    service.onError((msg) => errors.push(msg))
    const song = {
      id: 'wma-1', path: 'E:/music/song.wma', title: 'Song', artist: '',
      album: '', duration: 0, addedAt: 0, updatedAt: 0,
    }
    // 返回 false 与「被顶替」同语义：调用方放弃本次加载，不进入 play()
    await expect(service.load(song)).resolves.toBe(false)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('WMA')
    expect(errors[0]).toContain('mpv')
    // 未设置 src：play() 将 no-op，不留幽灵播放态
    expect(service.audioSrcReady()).toBe(false)
    expect(service.isPlaying).toBe(false)
  })

  it('fail-fast 覆盖 DSD / APE / MKA 等全部旧引擎不支持格式', async () => {
    for (const path of ['/m/a.dsf', '/m/a.dff', '/m/a.ape', '/m/a.mka', '/m/a.wv', '/m/a.aiff']) {
      const errors: string[] = []
      const svc = new AudioService()
      svc.onError((msg) => errors.push(msg))
      const song = { id: path, path, title: 't', artist: '', album: '', duration: 0, addedAt: 0, updatedAt: 0 }
      await expect(svc.load(song)).resolves.toBe(false)
      expect(errors).toHaveLength(1)
      svc.destroy()
    }
  })

  it('mpv 可解码的常见格式不受守卫影响（不触发 fail-fast 错误）', async () => {
    const song = {
      id: 'mp3-1', path: 'E:/music/song.mp3', title: 'Song', artist: '',
      album: '', duration: 0, addedAt: 0, updatedAt: 0,
    }
    const errors: string[] = []
    service.onError((msg) => errors.push(msg))
    // fail-fast 是同步 emit 后立即返回；正常路径要等 <audio> 事件（happy-dom 下由
    // afterEach destroy 收尾），这里只断言守卫未命中，不 await 整个加载
    void service.load(song).catch(() => {})
    await Promise.resolve()
    await Promise.resolve()
    expect(errors.some((m) => m.includes('mpv 引擎'))).toBe(false)
  })
})
