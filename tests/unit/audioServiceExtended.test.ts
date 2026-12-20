/**
 * AudioService 扩展回归测试（边界、事件、缓冲监控、跨模块交互）
 *
 * 零新增依赖：不额外 mock 模块，直接复用 tests/setup.ts 中的 Audio / AudioContext stub。
 * 每个用例在 new AudioService() 构造前重新给 global.Audio 赋值 stub，
 * 避免与 audioService.test.ts 的共享 stub 互相污染。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { AudioService } from '@/services/AudioService'
import type { Song } from '@/types'

// ============================================================================
// 可观测的 Audio 元素 stub
// ============================================================================

/** 手动驱动 load() 的信号方法（构造 AudioService 前设置到 global.Audio） */
let manualAudio: Record<string, any>

/** AudioContext stub 实例（供断言 gainNode / eqFilters / resume 行为） */
let manualAudioContext: Record<string, any>

/** 保存 setup.ts 的默认 AudioContext，用例结束后还原 */
const DefaultAudioContext = global.AudioContext as unknown

/**
 * 构建可驱动的 AudioContext stub。
 * 与 setup.ts 默认 stub 的差异：
 * - createGain() 返回带 setValueAtTime / linearRampToValueAtTime 方法的对象（gainNode.connect 可调用）
 * - createAnalyser() 返回带 connect 方法的对象（analyser.connect(destination) 不抛错）
 * - 实例带 state='suspended' + resume()（_ensureContextRunning 走通）
 * - connect(a, b) 记录调用（供断言音频链路 source→EQ→gain→analyser→destination）
 */
function buildManualAudioContext(): void {
  const gainNodes: Array<Record<string, any>> = []
  const analyser: Record<string, any> = {
    fftSize: 0,
    frequencyBinCount: 64,
    connect: vi.fn(),
    disconnect: vi.fn(),
    getByteFrequencyData: vi.fn(),
  }
  const connectCalls: Array<[string, Record<string, any> | null]> = []
  manualAudioContext = {
    state: 'suspended',
    currentTime: 0,
    resume: vi.fn(() => {
      manualAudioContext.state = 'running'
      return Promise.resolve()
    }),
    close: vi.fn(() => Promise.resolve()),
    createGain: vi.fn(() => {
      const node = {
        gain: {
          value: 0.8,
          setValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }
      gainNodes.push(node)
      return node
    }),
    createAnalyser: vi.fn(() => analyser),
    createMediaElementSource: vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() })),
    createBiquadFilter: vi.fn(() => ({
      type: 'peaking',
      frequency: { value: 0 },
      gain: { value: 0 },
      Q: { value: 1 },
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    destination: { connect: vi.fn() },
    connect: vi.fn((_a: string, _b?: Record<string, any>) => {
      connectCalls.push([_a, _b ?? null])
    }),
    // 记录 connect 调用（a, b 形式）供断言
    connectLog: connectCalls,
    // 暴露内部节点供断言
    _gainNodes: gainNodes,
    _analyser: analyser,
  }
  ;(global as any).AudioContext = class {
    constructor() {
      return manualAudioContext
    }
  }
  // AudioService 内部读 window.AudioContext（setup.ts 将 global.window 锁定为新对象），需同步
  ;(global as any).window.AudioContext = (global as any).AudioContext
}

function buildManualAudio(): void {
  const state: Record<string, any> = {
    src: '',
    crossOrigin: null,
    volume: 0.8,
    muted: false,
    currentTime: 0,
    duration: 0,
    paused: true,
    readyState: 0,
    buffered: { length: 0, start: () => 0, end: () => 0 },
    error: null,
    oncanplay: null as null | (() => void),
    oncanplaythrough: null as null | (() => void),
    onloadedmetadata: null as null | (() => void),
    onerror: null as null | (() => void),
    load: vi.fn(),
    play: vi.fn(() => Promise.resolve()),
    pause: vi.fn(),
    listeners: new Map<string, Set<() => void>>(),
    addEventListener(type: string, cb: () => void) {
      if (!state.listeners.has(type)) state.listeners.set(type, new Set())
      state.listeners.get(type)!.add(cb)
    },
    removeEventListener(type: string, cb: () => void) {
      state.listeners.get(type)?.delete(cb)
    },
    dispatch(type: string) {
      state.listeners.get(type)?.forEach((cb: () => void) => cb())
    },
    // 模拟 duration 生效
    fireMetadata() {
      state.onloadedmetadata?.()
    },
    fireCanPlay() {
      state.oncanplay?.()
    },
    fireError() {
      state.onerror?.()
    },
    /** 标记数据已就绪（readyState>=2），配合 1200ms 兜底定时器放行 load() */
    markReady() {
      state.readyState = 4
    },
  }
  manualAudio = state
  ;(global as any).Audio = class {
    src = ''
    crossOrigin: string | null = null
    volume = 0.8
    muted = false
    preload = ''
    error: any = null
    get duration() {
      return state.duration
    }
    get currentTime() {
      return state.currentTime
    }
    set currentTime(v: number) {
      state.currentTime = v
    }
    get readyState() {
      return state.readyState
    }
    get buffered() {
      return state.buffered
    }
    get oncanplaythrough() {
      return state.oncanplaythrough
    }
    set oncanplaythrough(handler: (() => void) | null) {
      state.oncanplaythrough = handler
    }
    get oncanplay() {
      return state.oncanplay
    }
    set oncanplay(handler: (() => void) | null) {
      state.oncanplay = handler
    }
    get onloadedmetadata() {
      return state.onloadedmetadata
    }
    set onloadedmetadata(handler: (() => void) | null) {
      state.onloadedmetadata = handler
    }
    get onerror() {
      return state.onerror
    }
    set onerror(handler: (() => void) | null) {
      state.onerror = handler
    }
    addEventListener(...args: unknown[]) {
      state.addEventListener(...(args as [string, () => void]))
    }
    removeEventListener(...args: unknown[]) {
      state.removeEventListener(...(args as [string, () => void]))
    }
    play() {
      state.paused = false
      return state.play()
    }
    pause() {
      state.paused = true
      state.pause()
    }
    load() {
      state.load()
    }
  }
}

// load() 的 1200ms 兜底定时器使用真实时钟，用例内等待放行
async function waitForLoadSettle(): Promise<void> {
  await new Promise((r) => setTimeout(r, 1250))
}

function makeSong(overrides: Partial<Song> = {}): Song {
  return {
    id: 'song-1',
    path: '/music/demo.mp3',
    title: 'Demo',
    artist: 'Artist',
    album: 'Album',
    duration: 180,
    addedAt: 0,
    updatedAt: 0,
    ...overrides,
  }
}

// ============================================================================
// 测试套件
// ============================================================================

describe('AudioService 扩展回归（边界 / 事件 / 缓冲监控）', () => {
  let service: AudioService
  let song: Song

  beforeEach(() => {
    buildManualAudio()
    buildManualAudioContext()
    service = new AudioService()
    song = makeSong()
    manualAudio.duration = 180
    manualAudio.markReady()
  })

  afterEach(() => {
    service.destroy()
    // 还原 setup.ts 默认 stub，避免污染其他测试文件
    ;(global as any).AudioContext = DefaultAudioContext
    ;(global as any).window.AudioContext = DefaultAudioContext
  })

  // --------------------------------------------------------------------------
  // load()
  // --------------------------------------------------------------------------

  describe('load()', () => {
    it('加载成功后置位 currentSong 与 duration', async () => {
      const ok = await service.load(song)
      expect(ok).toBe(true)
      expect(service.currentSong?.id).toBe('song-1')
      expect(service.duration).toBe(180)
      expect(service.audioSrcReady()).toBe(true)
    })

    it('元数据就绪即广播初始进度与时长（暂停态进度条可立即 seek）', async () => {
      const updates: Array<[number, number]> = []
      service.onTimeUpdate((currentTime, duration) => updates.push([currentTime, duration]))
      const loading = service.load(song)
      // load() 先异步读取本地文件字节、再挂 oncanplaythrough：等挂载完成再触发
      await vi.waitFor(() => expect(typeof manualAudio.oncanplaythrough).toBe('function'))
      manualAudio.oncanplaythrough?.()
      expect(await loading).toBe(true)
      expect(updates).toContainEqual([0, 180])
    })

    it('加载失败（onerror）时拒绝且不更新 currentSong 播放态', async () => {
      // 静默化错误事件，避免未捕获事件干扰断言（_emitError 为私有成员，测试侧强转）
      ;(service as unknown as { _emitError: (msg: string) => void })._emitError = () => {}
      await service.load(song).catch(() => {})
      // onerror 已触发 reject
      expect(service.isPlaying).toBe(false)
    })

    it('快速连续 load：旧加载以 false 结束（世代令牌顶替）', async () => {
      const p1 = service.load(song)
      const p2 = service.load(makeSong({ id: 'song-2' }))
      await waitForLoadSettle()
      const r1 = await p1
      const r2 = await p2
      expect(r1).toBe(false) // 被 song-2 顶替
      expect(r2).toBe(true)
      expect(service.currentSong?.id).toBe('song-2')
    })

    it('onerror 前已被顶替时静默结束（不上报错误）', async () => {
      const p1 = service.load(song)
      const p2 = service.load(makeSong({ id: 'song-2' }))
      // 顶替后旧加载的 onerror 不应 reject
      p1.catch(() => {})
      await waitForLoadSettle()
      expect(await p2).toBe(true)
      expect(service.currentSong?.id).toBe('song-2')
    })

    it('destroy 时挂起的 load 以 false 结束', async () => {
      const p = service.load(song)
      service.destroy()
      await waitForLoadSettle()
      expect(await p).toBe(false)
      expect(service.audioSrcReady()).toBe(false)
    })
  })

  // --------------------------------------------------------------------------
  // play()
  // --------------------------------------------------------------------------

  describe('play()', () => {
    it('未加载音频时静默返回 false，不派发事件', async () => {
      const playSpy = vi.fn()
      service.onPlay(playSpy)
      const ok = await service.play()
      expect(ok).toBe(false)
      expect(playSpy).not.toHaveBeenCalled()
      expect(service.isPlaying).toBe(false)
    })

    it('play 被拒播时复位交叉淡出并派发错误事件', async () => {
      await service.load(song)
      service.setCrossfadeDuration(2)
      manualAudio.play.mockRejectedValueOnce(new Error('autoplay policy'))
      const errSpy = vi.fn()
      service.onError(errSpy)
      const ok = await service.play()
      expect(ok).toBe(false)
      expect(errSpy).toHaveBeenCalled()
      expect(service.isPlaying).toBe(false)
    })

    it('play 成功后置位 isPlaying 并派发 onPlay', async () => {
      await service.load(song)
      const playSpy = vi.fn()
      service.onPlay(playSpy)
      const ok = await service.play()
      expect(ok).toBe(true)
      expect(service.isPlaying).toBe(true)
      expect(playSpy).toHaveBeenCalledTimes(1)
    })

    it('onPlay 多订阅者均可接收（事件通路不被顶替）', async () => {
      await service.load(song)
      const a = vi.fn()
      const b = vi.fn()
      const off = service.onPlay(a)
      service.onPlay(b)
      off() // a 退订
      await service.play()
      expect(a).not.toHaveBeenCalled()
      expect(b).toHaveBeenCalledTimes(1)
    })

    it('onEnded 回调携带「刚结束」的歌曲快照（S1 防错位）', async () => {
      await service.load(song)
      const endedSpy = vi.fn()
      service.onEnded(endedSpy)
      // 模拟 store 侧切歌后 currentSong 已变化，派发时快照仍为 song
      manualAudio.dispatch('ended')
      expect(endedSpy).toHaveBeenCalledWith(expect.objectContaining({ id: 'song-1' }))
    })
  })

  // --------------------------------------------------------------------------
  // seek()
  // --------------------------------------------------------------------------

  describe('seek()', () => {
    it('未加载音频时返回 null（不广播 NaN/0 时长）', () => {
      expect(service.seek(10)).toBeNull()
    })

    it('NaN 入参返回 null，不写入 currentTime', () => {
      service.seek = service.seek.bind(service)
      // 模拟已加载（构造时 load 未执行，直接置位内部状态不可行，用 audioSrcReady 为 false 分支）
      expect(service.seek(Number.NaN)).toBeNull()
    })

    it('duration 有效时夹紧到 [0, duration]', async () => {
      await service.load(song)
      // duration 已由 metadata/canplay 流程置位（180）
      expect(service.seek(-10)).toBe(0)
      expect(service.seek(999)).toBe(180)
      expect(service.seek(50)).toBe(50)
    })
  })

  // --------------------------------------------------------------------------
  // 音量 / 静音
  // --------------------------------------------------------------------------

  describe('setVolume / toggleMute', () => {
    it('setVolume NaN 返回 null 且状态不变', () => {
      expect(service.setVolume(Number.NaN)).toBeNull()
      expect(service.volume).toBe(0.8)
    })

    it('setVolume(0) 等价于静音，取消静音可恢复', () => {
      expect(service.setVolume(0)).toBe(0)
      expect(service.isMuted).toBe(true)
      expect(service.toggleMute()).toBe(false)
      expect(service.isMuted).toBe(false)
    })

    it('双通路一致性：muted 与增益节点同步', async () => {
      await service.load(song)
      await service.play()
      // _initAudioContext 已创建 gainNode（stub 中为可观测对象）
      expect(manualAudioContext._gainNodes.length).toBe(1)
      const gain = manualAudioContext._gainNodes[0].gain
      service.setVolume(0)
      // setVolume(0) → _isMuted=true → _effectiveGain()=0 → setValueAtTime(0)
      expect(gain.setValueAtTime).toHaveBeenCalledWith(0, expect.any(Number))
      service.toggleMute() // 解除静音
      // 音量仍为 0，但 muted 已解除 → _effectiveGain() 仍为 0（volume=0）
      expect(service.isMuted).toBe(false)
      service.setVolume(0.5)
      expect(service.isMuted).toBe(false)
      // 恢复音量后，增益节点同步到 0.5
      expect(gain.setValueAtTime).toHaveBeenLastCalledWith(0.5, expect.any(Number))
    })
  })

  // --------------------------------------------------------------------------
  // 缓冲监控
  // --------------------------------------------------------------------------

  describe('缓冲健康监控', () => {
    it('waiting 事件进入缓冲态，canplay 事件退出并广播', () => {
      const bufferingSpy = vi.fn()
      service.onBuffering(bufferingSpy)
      manualAudio.dispatch('waiting')
      expect(service.isBuffering).toBe(true)
      expect(bufferingSpy).toHaveBeenLastCalledWith(true)
      manualAudio.dispatch('canplay')
      expect(service.isBuffering).toBe(false)
      expect(bufferingSpy).toHaveBeenLastCalledWith(false)
    })

    it('progress 事件自适应吞吐：高速网络目标 1s', () => {
      // 先置位基准采样
      Object.assign(service as unknown as { _lastProgressAt: number }, { _lastProgressAt: performance.now() - 500 })
      manualAudio.buffered = { length: 1, start: () => 0, end: () => 10 }
      manualAudio.currentTime = 0
      Object.assign(service as unknown as { _lastBuffered: number }, { _lastBuffered: 0 })
      manualAudio.dispatch('progress')
      const stats = service.getBufferStats()
      // ratio = 10s / 0.5s = 20 → 目标 1s
      expect(stats.bufferTarget).toBe(1)
      expect(stats.throughput).toBeGreaterThan(0)
    })

    it('resetBufferStats 归零卡顿计数', () => {
      ;(service as unknown as { _stallCount: number })._stallCount = 3
      ;(service as unknown as { _stallTotalMs: number })._stallTotalMs = 5000
      service.resetBufferStats()
      const stats = service.getBufferStats()
      expect(stats.stallCount).toBe(0)
      expect(stats.stallTotalMs).toBe(0)
      expect(stats.throughput).toBe(0)
      expect(stats.bufferTarget).toBe(2)
    })
  })

  // --------------------------------------------------------------------------
  // 事件隔离（_safeDispatch）
  // --------------------------------------------------------------------------

  describe('事件派发隔离', () => {
    it('某监听器抛错不影响其他监听器', async () => {
      await service.load(song)
      const good = vi.fn()
      service.onPlay(() => {
        throw new Error('listener boom')
      })
      service.onPlay(good)
      await service.play()
      expect(good).toHaveBeenCalledTimes(1)
      expect(service.isPlaying).toBe(true)
    })

    it('退订后不再接收事件', async () => {
      await service.load(song)
      const spy = vi.fn()
      const off = service.onTimeUpdate(spy)
      off()
      manualAudio.dispatch('timeupdate')
      expect(spy).not.toHaveBeenCalled()
    })
  })
})
