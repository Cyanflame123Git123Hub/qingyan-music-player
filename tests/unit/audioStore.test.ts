/**
 * audioStore 暂停后播放回归测试
 *
 * 回归点：同一首歌暂停后再次播放时，svc.currentSong 可能为 null
 *（应用重启后 AudioService 单例重建），导致 alreadyLoaded 判定失败，
 * 退化成 load() 重设 src，进度归零。
 * 修复：play() 成功返回前把 svc._currentSong 对齐到调用方传入的 song。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { useAudioStore, getAudioService, setSongLoadedHook, AUDIO_ENGINE_STORAGE_KEY, applyPersistedAudioSettings } from '@/stores/audioStore'
import { useQueueStore } from '@/stores/queueStore'
import type { Song } from '@/types'

function makeSong(id: string): Song {
  return {
    id,
    path: `/music/${id}.mp3`,
    title: `Title ${id}`,
    artist: `Artist ${id}`,
    album: `Album ${id}`,
    duration: 100,
    addedAt: 0,
    updatedAt: 0,
  }
}

/** 通过反射访问 AudioService 私有字段（测试专用） */
function privateField<T>(obj: unknown, key: string): T {
  return (obj as unknown as Record<string, T>)[key]
}

/** 通过反射设置 AudioService 私有字段（测试专用） */
function setPrivateField(obj: unknown, key: string, value: unknown): void {
  ;(obj as unknown as Record<string, unknown>)[key] = value
}

describe('audioStore 暂停后播放', () => {
  let svc: ReturnType<typeof getAudioService>

  beforeEach(() => {
    // 本测试直接操作旧 AudioService 私有字段，显式锁定 legacy 引擎
    localStorage.setItem(AUDIO_ENGINE_STORAGE_KEY, 'legacy')
    useAudioStore.setState({ currentSong: null, isPlaying: false, currentTime: 0, duration: 0 })
    useQueueStore.setState({ items: [], currentIndex: 0, history: [] })
    svc = getAudioService()
    // mock 底层 HTMLAudioElement.play()，绕过 AudioContext 初始化
    const audioEl = privateField<HTMLAudioElement>(svc, 'audio')
    audioEl.play = vi.fn(() => Promise.resolve())
  })

  afterEach(() => {
    useAudioStore.getState().destroy()
    setSongLoadedHook(null)
  })

  it('play(song) 成功后 svc.currentSong 对齐到 song', async () => {
    const song = makeSong('a')
    useAudioStore.setState({ currentSong: song })
    // 模拟已加载 src
    setPrivateField(svc, '_audioSrc', 'blob:test')
    // 模拟重启：svc._currentSong 为 null
    setPrivateField(svc, '_currentSong', null)

    // mock load 避免真实 load() 在 happy-dom 下等待 oncanplaythrough 挂起
    const loadSpy = vi.spyOn(svc, 'load').mockImplementation(async () => true)

    await useAudioStore.getState().play()

    // play(song) 成功后，svc.currentSong 应被对齐到 song
    expect(privateField<Song | null>(svc, '_currentSong')?.id).toBe('a')

    loadSpy.mockRestore()
  })

  it('svc.currentSong 已对齐时第二次 play 走快速路径（不 load）', async () => {
    const song = makeSong('b')
    useAudioStore.setState({ currentSong: song })

    // 模拟已加载 src，svc.currentSong 为 null（重启场景）
    setPrivateField(svc, '_audioSrc', 'blob:test')
    setPrivateField(svc, '_currentSong', null)

    // 第一次 play：alreadyLoaded 判定 false（svc.currentSong 为 null），走 load 路径
    const loadSpy = vi.spyOn(svc, 'load').mockImplementation(async () => true)
    await useAudioStore.getState().play()
    expect(loadSpy).toHaveBeenCalledTimes(1)

    // 第一次 play 后 svc.currentSong 已对齐
    expect(privateField<Song | null>(svc, '_currentSong')?.id).toBe('b')

    // 第二次 play：svc.currentSong.id === currentSong.id，走快速路径（不 load）
    loadSpy.mockClear()
    await useAudioStore.getState().play()
    expect(loadSpy).not.toHaveBeenCalled()

    loadSpy.mockRestore()
  })

  it('seek 被引擎拒绝（未就绪）时仍通知订阅者，供主窗口广播纠正迷你窗口的乐观进度', () => {
    useAudioStore.setState({ currentTime: 12 })
    const seekSpy = vi.spyOn(svc, 'seek').mockReturnValue(null)
    const listener = vi.fn()
    const unsub = useAudioStore.subscribe(listener)

    useAudioStore.getState().seek(30)

    expect(seekSpy).toHaveBeenCalledWith(30)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(useAudioStore.getState().currentTime).toBe(12)
    unsub()
    seekSpy.mockRestore()
  })

  it('持久化 currentSong.path 为空时按队列快照补回路径并加载', async () => {
    const song = makeSong('heal')
    useAudioStore.setState({ currentSong: { ...song, path: '' } })
    useQueueStore.setState({ items: [{ song }], currentIndex: 0, history: [] })

    const loaded: Array<{ path: string }> = []
    const loadSpy = vi.spyOn(svc, 'load').mockImplementation(async (s) => {
      loaded.push(s)
      return true
    })
    const playSpy = vi.spyOn(svc, 'play').mockResolvedValue(true)

    await useAudioStore.getState().play()

    expect(loaded).toHaveLength(1)
    expect(loaded[0].path).toBe('/music/heal.mp3')
    expect(useAudioStore.getState().currentSong?.path).toBe('/music/heal.mp3')

    loadSpy.mockRestore()
    playSpy.mockRestore()
  })
})

/**
 * 启动下发回归：音量 / 静音 / EQ 此前只存在 store，引擎侧保持默认值，
 * 重启后表现为「音量条 30% 但实际 80%」「已启用的 EQ 失效」，直到用户再次操作才纠正。
 */
describe('applyPersistedAudioSettings（启动把持久化音频设置下发到引擎）', () => {
  let svc: ReturnType<typeof getAudioService>

  beforeEach(() => {
    localStorage.setItem(AUDIO_ENGINE_STORAGE_KEY, 'legacy')
    svc = getAudioService()
    useAudioStore.setState({
      volume: 0.42,
      isMuted: false,
      eqEnabled: false,
      eqPreset: 'default',
      eqBands: Array.from({ length: 10 }, () => ({ frequency: 0, gain: 0 })),
      crossfadeDuration: 3,
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    useAudioStore.getState().destroy()
  })

  it('音量 / 跨淡出 / EQ 关闭态（真旁路）下发到引擎', () => {
    const volSpy = vi.spyOn(svc, 'setVolume')
    const crossSpy = vi.spyOn(svc, 'setCrossfadeDuration')
    const presetSpy = vi.spyOn(svc, 'setPreset')

    applyPersistedAudioSettings()

    expect(volSpy).toHaveBeenCalledWith(0.42)
    expect(crossSpy).toHaveBeenCalledWith(3)
    expect(presetSpy).toHaveBeenCalledWith('default')
    expect(svc.isMuted).toBe(false)
  })

  it('store 静音态与引擎不一致时切换对齐', () => {
    useAudioStore.setState({ isMuted: true, volume: 0.6 })

    applyPersistedAudioSettings()

    expect(svc.isMuted).toBe(true)
  })

  it('EQ 启用时按保存的预设与差异频段重放', () => {
    useAudioStore.setState({
      eqEnabled: true,
      eqPreset: 'default',
      eqBands: Array.from({ length: 10 }, (_, i) => ({ frequency: 0, gain: i === 2 ? 5 : 0 })),
    })
    const presetSpy = vi.spyOn(svc, 'setPreset')
    const bandSpy = vi.spyOn(svc, 'setBand')

    applyPersistedAudioSettings()

    expect(presetSpy).toHaveBeenCalledWith('default')
    // 与预设（全 0）一致的频段不重复写，仅差异项下发
    expect(bandSpy).toHaveBeenCalledWith(2, 5)
    expect(bandSpy).not.toHaveBeenCalledWith(0, 0)
  })
})

/**
 * P2 回归锁定：c1af55f 首次引入 merge 时只恢复了 currentSong，丢失了
 * volume/isMuted/eqEnabled/eqPreset/eqBands/crossfadeDuration 的重启恢复（重启后音量/EQ 回落默认值）。
 * 这些测试确保全部 7 个 partialize 字段在 rehydrate 时都被逐字段校验后恢复，
 * 且非法值各自回落默认而非整体污染。
 */
describe('audioStore 持久化 rehydrate（P2 回归锁定）', () => {
  function seedAudio(payload: unknown): void {
    localStorage.setItem('qingyan-audio', JSON.stringify(payload))
  }

  // store 为模块级单例：前一用例的 rehydrate 会改动内存态（如 volume→0.3），
  // 使「非法值回落 current」的回落目标漂移。每例前重置 7 个持久化字段为默认值，
  // 保证合法字段从 persisted 恢复、非法字段回落到默认值，断言口径稳定。
  beforeEach(() => {
    useAudioStore.setState({
      volume: 0.8,
      isMuted: false,
      eqEnabled: false,
      eqPreset: 'default',
      eqBands: Array.from({ length: 10 }, (_, i) => ({ frequency: i, gain: 0 })),
      crossfadeDuration: 0,
      currentSong: null,
    })
  })

  it('rehydrate 恢复全部持久化字段（非仅 currentSong）', async () => {
    const song = makeSong('p2')
    const bands = Array.from({ length: 10 }, (_, i) => ({ frequency: i, gain: 1 }))
    seedAudio({
      state: {
        volume: 0.3,
        isMuted: true,
        eqEnabled: true,
        eqPreset: 'bass',
        eqBands: bands,
        crossfadeDuration: 4,
        currentSong: song,
      },
      version: 0,
    })
    await useAudioStore.persist.rehydrate()
    const s = useAudioStore.getState()
    expect(s.volume).toBe(0.3)
    expect(s.isMuted).toBe(true)
    expect(s.eqEnabled).toBe(true)
    expect(s.eqPreset).toBe('bass')
    expect(s.eqBands).toEqual(bands)
    expect(s.crossfadeDuration).toBe(4)
    expect(s.currentSong?.id).toBe('p2')
  })

  it('rehydrate：非法字段各自回落默认，合法字段保留', async () => {
    seedAudio({
      state: {
        volume: 5,                          // 越界（>1）→ 回落默认 0.8
        isMuted: 'yes' as unknown as boolean, // 非布尔 → 回落默认 false
        eqPreset: 'bogus',                  // 非法预设 → 回落 default
        eqBands: [{ frequency: 0, gain: 1 }], // 长度 ≠10 → 回落默认 10 段
        currentSong: { id: 123, path: '/x.mp3' }, // id 非字符串 → null
      },
      version: 0,
    })
    await useAudioStore.persist.rehydrate()
    const s = useAudioStore.getState()
    expect(s.volume).toBe(0.8)
    expect(s.isMuted).toBe(false)
    expect(s.eqPreset).toBe('default')
    expect(s.eqBands).toHaveLength(10)
    expect(s.currentSong).toBeNull()
  })

  it('rehydrate：旧版本无 currentSong 键时其余字段仍恢复（回归主场景）', async () => {
    const bands = Array.from({ length: 10 }, (_, i) => ({ frequency: i, gain: 0 }))
    seedAudio({
      state: {
        volume: 0.5,
        isMuted: false,
        eqEnabled: false,
        eqPreset: 'default',
        eqBands: bands,
        crossfadeDuration: 2,
      },
      version: 0,
    })
    await useAudioStore.persist.rehydrate()
    const s = useAudioStore.getState()
    expect(s.volume).toBe(0.5)
    expect(s.crossfadeDuration).toBe(2)
    expect(s.currentSong).toBeNull()
  })

  it('rehydrate：插队 currentSong 与原队列不一致时恢复插队身份并阻止重复入队', async () => {
    const a = makeSong('a')
    const b = makeSong('b')
    const x = makeSong('x')
    useQueueStore.setState({
      items: [{ song: a }, { song: b }],
      currentIndex: 0,
      mode: 'sequential',
      history: [],
      interrupt: [],
      activeInterrupt: null,
      interruptResumeIndex: null,
    })
    localStorage.setItem('qingyan-audio', JSON.stringify({
      state: { currentSong: x },
      version: 0,
    }))

    await useAudioStore.persist.rehydrate()

    expect(useAudioStore.getState().currentSong?.id).toBe('x')
    expect(useQueueStore.getState().activeInterrupt?.song.id).toBe('x')
    expect(useQueueStore.getState().enqueueNext(x)).toBe(false)
    expect(useQueueStore.getState().playNext({ manual: true })?.song.id).toBe('b')
    expect(useQueueStore.getState().history.map((item) => item.song.id)).toEqual(['x'])
  })
})

describe('audioStore 消费下一首播放队列', () => {
  let svc: ReturnType<typeof getAudioService>

  beforeEach(() => {
    localStorage.setItem(AUDIO_ENGINE_STORAGE_KEY, 'legacy')
    useQueueStore.setState({
      items: [],
      currentIndex: 0,
      mode: 'sequential',
      history: [],
      interrupt: [],
      activeInterrupt: null,
    })
    useAudioStore.setState({
      currentSong: makeSong('current'),
      isPlaying: true,
      _playNextAttempts: 0,
      queueExhausted: false,
    })
    svc = getAudioService()
    vi.spyOn(svc, 'load').mockResolvedValue(true)
    vi.spyOn(svc, 'play').mockResolvedValue(true)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    useAudioStore.getState().destroy()
    setSongLoadedHook(null)
  })

  it('自然播完时，原队列为空也能加载并播放 interrupt[0]', async () => {
    const target = makeSong('interrupt')
    useQueueStore.setState({ interrupt: [{ song: target, source: 'interrupt' }] })

    useAudioStore.getState().onEnded()

    await vi.waitFor(() => {
      expect(svc.load).toHaveBeenCalledWith(target)
      expect(useAudioStore.getState().currentSong?.id).toBe('interrupt')
    })
    expect(svc.play).toHaveBeenCalledWith(target)
    expect(useQueueStore.getState().interrupt).toEqual([])
  })

  it('手动下一首时，原队列为空也能加载并播放 interrupt[0]', async () => {
    const target = makeSong('interrupt')
    useQueueStore.setState({ interrupt: [{ song: target, source: 'interrupt' }] })

    useAudioStore.getState().playNext({ manual: true })

    await vi.waitFor(() => {
      expect(svc.load).toHaveBeenCalledWith(target)
      expect(useAudioStore.getState().currentSong?.id).toBe('interrupt')
    })
    expect(svc.play).toHaveBeenCalledWith(target)
  })
})
