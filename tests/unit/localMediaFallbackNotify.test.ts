/**
 * 构建版可视化不可见 / 托盘切歌失效 回归测试
 *
 * 1) local-media 跨源回退提示（notifyLocalMediaFallbackIfAny）：
 *    - sourceType 非 local-media 时不提示；
 *    - local-media 时对每首歌提示一次（同 id 去重，不同 id 独立）；
 *    - 提示经 useUIStore.pushAudioError（播放栏 Toast 通道），口径与可视化页诊断面板一致。
 *
 * 2) preload 载荷契约结构守护（静态解析，不导入 electron）：
 *    - onTrayAction / onGlobalShortcut 的监听器必须按「通道名派生 action」绑定，
 *      不允许回归到「从 IPC 载荷取 action」（旧缺陷：主进程只发通道名不带载荷，
 *      callback(undefined) 落空 → 通知栏右键 播放/上一首/下一首 全部静默无反应）。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { getAudioService, notifyLocalMediaFallbackIfAny, AUDIO_ENGINE_STORAGE_KEY } from '@/stores/audioStore'
import { useUIStore } from '@/stores/uiStore'
import type { Song } from '@/types'

function makeSong(id: string): Song {
  return {
    id,
    path: `/music/${id}.mp3`,
    title: `Title ${id}`,
    artist: 'A',
    album: 'B',
    duration: 100,
    addedAt: 0,
    updatedAt: 0,
  }
}

function setAudioSrc(value: string): void {
  ;(getAudioService() as unknown as Record<string, unknown>)._audioSrc = value
}

describe('local-media 跨源回退提示（构建版可视化不可见可见化）', () => {
  let spy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    // 本测试针对旧 AudioService 的 local-media 跨源诊断，锁定 legacy 引擎
    localStorage.setItem(AUDIO_ENGINE_STORAGE_KEY, 'legacy')
    useUIStore.setState({ audioError: null })
    spy = vi.spyOn(useUIStore.getState(), 'pushAudioError').mockImplementation((msg) => {
      useUIStore.setState({ audioError: msg })
    })
    spy.mockClear()
  })

  it('sourceType 非 local-media（blob 同源）时不提示', () => {
    setAudioSrc('blob:http://localhost/abc')
    notifyLocalMediaFallbackIfAny(makeSong('x'))
    expect(spy).not.toHaveBeenCalled()
  })

  it('local-media 回退时提示，且同首歌不重复提示', () => {
    setAudioSrc('local-media://media/D%3A%2Fmusic%2Fa.mp3')
    const song = makeSong('a')
    notifyLocalMediaFallbackIfAny(song)
    expect(spy).toHaveBeenCalledTimes(1)
    expect(useUIStore.getState().audioError ?? '').toContain('跨源')

    // 同 id 再次调用（同曲反复切歌）：去重，不再骚扰
    notifyLocalMediaFallbackIfAny(makeSong('a'))
    expect(spy).toHaveBeenCalledTimes(1)

    // 不同 id：独立提示
    notifyLocalMediaFallbackIfAny(makeSong('b'))
    expect(spy).toHaveBeenCalledTimes(2)
  })
})

describe('preload 载荷契约结构守护（托盘/快捷键 action 由通道名派生）', () => {
  const preloadSrc = readFileSync(resolve(process.cwd(), 'src/preload/index.ts'), 'utf8')

  it('onTrayAction / onGlobalShortcut 不得从 IPC 载荷取 action（旧缺陷回归守卫）', () => {
    // 旧缺陷写法：handler 的第二参数当 action 用 —— 主进程只发通道名，载荷恒 undefined
    expect(preloadSrc).not.toMatch(/_event: Electron\.IpcRendererEvent, action: string\)\s*=>\s*callback\(action\)/)
  })

  it('托盘与快捷键监听器按通道名派生 action（修复后的形状）', () => {
    // 托盘：三条通道各自绑定派生回调（play-pause / prev / next）
    expect(preloadSrc).toMatch(/ipcRenderer\.on\('tray:play-pause', hPlayPause\)/)
    expect(preloadSrc).toMatch(/ipcRenderer\.on\('tray:prev', hPrev\)/)
    expect(preloadSrc).toMatch(/ipcRenderer\.on\('tray:next', hNext\)/)
    // 快捷键：通道后缀派生（bind('prev') 等）
    expect(preloadSrc).toMatch(/const hPrev = bind\('prev'\)/)
    expect(preloadSrc).toMatch(/ipcRenderer\.on\('global-shortcut:next', hNext\)/)
  })
})
