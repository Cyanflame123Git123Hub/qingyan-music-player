/**
 * AudioBridge 单元测试
 *
 * 验证插件边界契约（模块边界隔离 + 故障隔离）：
 * - 版本化契约，插件可据此判断兼容性
 * - 只读：不暴露任何播放控制方法，插件无法调用 load/play/seek/destroy 等
 * - 快照是冻结副本，插件无法借返回值篡改播放核心状态
 * - 订阅回调抛错被隔离，不影响其它订阅者与播放链路
 */

import { describe, it, expect } from 'vitest'
import { createAudioBridge, AUDIO_BRIDGE_VERSION } from '@/plugins/AudioBridge'
import { AudioService } from '@/services/AudioService'
import type { Song } from '@/types'

const SONG: Song = {
  id: 's1',
  path: '/music/a.mp3',
  title: 'A',
  artist: 'B',
  album: 'C',
  duration: 180,
  addedAt: 1,
  updatedAt: 1,
}

/** 通过反射写入 AudioService 私有状态，模拟「已加载并正在播放某首歌」 */
function seedService(svc: AudioService, song: Song, currentTime: number): void {
  const inner = svc as unknown as { _currentSong: Song | null; _currentTime: number; _isPlaying: boolean }
  inner._currentSong = song
  inner._currentTime = currentTime
  inner._isPlaying = true
}

describe('AudioBridge', () => {
  it('暴露版本号供插件判断契约兼容性', () => {
    const bridge = createAudioBridge(new AudioService())
    expect(bridge.version).toBe(AUDIO_BRIDGE_VERSION)
  })

  it('不暴露任何播放控制方法，插件无法直接驱动核心', () => {
    const bridge = createAudioBridge(new AudioService()) as unknown as Record<string, unknown>
    const forbidden = ['load', 'play', 'pause', 'seek', 'setVolume', 'toggleMute', 'destroy', 'setSong', 'setCrossfadeDuration', 'currentSong']
    for (const name of forbidden) {
      expect(bridge[name], `契约不应暴露 ${name}`).toBeUndefined()
    }
  })

  it('快照返回冻结的歌曲副本，插件改写不回写核心', () => {
    const svc = new AudioService()
    seedService(svc, SONG, 42)
    const bridge = createAudioBridge(svc)

    const snapshot = bridge.getSnapshot()
    expect(snapshot.song?.title).toBe('A')
    expect(snapshot.currentTime).toBe(42)
    expect(snapshot.isPlaying).toBe(true)
    expect(Object.isFrozen(snapshot.song)).toBe(true)
    // 冻结对象在严格模式下赋值会抛错，插件无法篡改
    expect(() => { (snapshot.song as Song).title = 'hacked' }).toThrow()
    // 核心内的歌曲保持原值
    expect(svc.currentSong?.title).toBe('A')
  })

  it('快照与核心解耦：后续状态变化不会回写已取出的快照', () => {
    const svc = new AudioService()
    seedService(svc, SONG, 42)
    const bridge = createAudioBridge(svc)
    const snapshot = bridge.getSnapshot()
    ;(svc as unknown as { _currentTime: number })._currentTime = 99
    expect(snapshot.currentTime).toBe(42)
    expect(bridge.getSnapshot().currentTime).toBe(99)
  })

  it('onPlay 返回退订函数，退订后不再收到回调', () => {
    const svc = new AudioService()
    const bridge = createAudioBridge(svc)
    let calls = 0
    const off = bridge.onPlay(() => { calls++ })
    const emit = svc as unknown as { _emitPlay: () => void }
    emit._emitPlay()
    expect(calls).toBe(1)
    off()
    emit._emitPlay()
    expect(calls).toBe(1)
  })

  it('onEnded 回调收到冻结副本（防止插件改写刚结束的歌曲）', () => {
    const svc = new AudioService()
    const bridge = createAudioBridge(svc)
    const got: { song: Song | null } = { song: null }
    bridge.onEnded((song) => { got.song = song })
    ;(svc as unknown as { _emitEnded: (song: Song) => void })._emitEnded({ ...SONG })
    expect(got.song).not.toBeNull()
    expect(Object.isFrozen(got.song)).toBe(true)
  })

  it('订阅回调抛错被隔离，不阻断其它订阅者（插件故障不传导核心）', () => {
    const svc = new AudioService()
    const bridge = createAudioBridge(svc)
    let secondCalled = false
    bridge.onPlay(() => { throw new Error('plugin boom') })
    bridge.onPlay(() => { secondCalled = true })
    const emit = svc as unknown as { _emitPlay: () => void }
    expect(() => emit._emitPlay()).not.toThrow()
    expect(secondCalled).toBe(true)
  })
})
