/**
 * playbackFeedback 合并单测（由 2 个同域测试文件机械合并，用例与断言保持不变）
 * 来源：miniAudioSync, playControlActions
 */
import {
  describe,
  it,
  expect,
  beforeEach,
  vi,
} from 'vitest'
import { projectProgress, STALE_AFTER_MS } from '@/hooks/useMiniAudioSync'
import { useAudioStore } from '@/stores/audioStore'
import { useQueueStore } from '@/stores/queueStore'
import { useUIStore } from '@/stores/uiStore'
import { handleTrayOrShortcut } from '@renderer/hooks/useAppEventListeners'
import type { Song } from '@/types'

describe('miniAudioSync.test.ts', () => {
  describe('projectProgress', () => {
    it('推进量由墙钟经过时间决定，与定时器触发次数解耦', () => {
      // 锚点在 30s，墙钟已过去 1.2s：应推进 1.2s
      // （旧实现即便只触发 1 次 tick 也只会推进 0.25s，正是漂移根源）
      expect(projectProgress({ time: 30, at: 1000 }, 2200, 180)).toBeCloseTo(31.2, 3)
    })

    it('同一锚点下多次推算线性且不累积误差', () => {
      const anchor = { time: 0, at: 0 }
      expect(projectProgress(anchor, 500, 180)).toBeCloseTo(0.5, 3)
      expect(projectProgress(anchor, 1000, 180)).toBeCloseTo(1, 3)
      expect(projectProgress(anchor, 1500, 180)).toBeCloseTo(1.5, 3)
    })

    it('外插结果被钳制在歌曲时长以内', () => {
      expect(projectProgress({ time: 179, at: 0 }, 5000, 180)).toBe(180)
    })

    it('时长未知（0）时不裁剪上限，交由调用方决定展示', () => {
      expect(projectProgress({ time: 5, at: 0 }, 1000, 0)).toBeCloseTo(6, 3)
    })

    it('锚点即当前时刻时不推进', () => {
      expect(projectProgress({ time: 12.5, at: 9999 }, 9999, 180)).toBe(12.5)
    })

    it('停摆阈值保持收紧，防止回落为过宽阈值造成可见同步滞后', () => {
      expect(STALE_AFTER_MS).toBeLessThanOrEqual(1500)
    })
  })
})

describe('playControlActions.test.ts', () => {
  function makeSong(id: string): Song {
    return {
      id,
      path: `/music/${id}.mp3`,
      title: `Title ${id}`,
      artist: 'Artist',
      album: 'Album',
      duration: 100,
      addedAt: 0,
      updatedAt: 0,
    }
  }

  describe('handleTrayOrShortcut 边界反馈（P1）', () => {
    let audioErrorSpy: ReturnType<typeof vi.spyOn>

    beforeEach(() => {
      const songs = [makeSong('a'), makeSong('b'), makeSong('c')]
      useQueueStore.setState({ items: songs.map((s) => ({ song: s })), currentIndex: 0, history: [], mode: 'sequential' })
      useAudioStore.setState({ currentSong: null, isPlaying: false, queueExhausted: false })
      audioErrorSpy = vi.spyOn(useUIStore.getState(), 'pushAudioError').mockImplementation(() => {})
      audioErrorSpy.mockClear()
    })

    it('sequential 队尾 next：提示「播放列表已结束」且不推进队列', () => {
      useQueueStore.setState({ currentIndex: 2 })
      const playNextSpy = vi.spyOn(useAudioStore.getState(), 'playNext').mockImplementation(() => {})
      playNextSpy.mockClear()

      handleTrayOrShortcut('next')

      expect(audioErrorSpy).toHaveBeenCalledWith('播放列表已结束')
      expect(playNextSpy).not.toHaveBeenCalled()
      expect(useQueueStore.getState().currentIndex).toBe(2)
    })

    it('sequential 首曲 prev：提示「已播放到第一首」且不回退', () => {
      useQueueStore.setState({ currentIndex: 0 })
      const playPrevSpy = vi.spyOn(useAudioStore.getState(), 'playPrev').mockImplementation(() => {})
      playPrevSpy.mockClear()

      handleTrayOrShortcut('prev')

      expect(audioErrorSpy).toHaveBeenCalledWith('已播放到第一首')
      expect(playPrevSpy).not.toHaveBeenCalled()
      expect(useQueueStore.getState().currentIndex).toBe(0)
    })

    it('sequential 队中 next：正常执行不提示', () => {
      useQueueStore.setState({ currentIndex: 1 })
      const playNextSpy = vi.spyOn(useAudioStore.getState(), 'playNext').mockImplementation(() => {})
      playNextSpy.mockClear()

      handleTrayOrShortcut('next')

      expect(audioErrorSpy).not.toHaveBeenCalled()
      expect(playNextSpy).toHaveBeenCalledTimes(1)
    })

    it('loop 模式队尾 next：循环模式不受边界提示影响，照常执行', () => {
      useQueueStore.setState({ currentIndex: 2, mode: 'loop' })
      const playNextSpy = vi.spyOn(useAudioStore.getState(), 'playNext').mockImplementation(() => {})
      playNextSpy.mockClear()

      handleTrayOrShortcut('next')

      expect(audioErrorSpy).not.toHaveBeenCalled()
      expect(playNextSpy).toHaveBeenCalledTimes(1)
    })

    it('P2：循环模式 + 空队列 next：提示「无播放队列」而非静默 no-op', () => {
      // 回归：旧代码只在 sequential 下拦截，循环/随机/单曲模式下队列为空时
      // （重启后队列校验被丢弃而 currentSong 仍在）按下一首毫无反应。
      useQueueStore.setState({ items: [], currentIndex: 0, mode: 'loop' })
      const playNextSpy = vi.spyOn(useAudioStore.getState(), 'playNext').mockImplementation(() => {})
      playNextSpy.mockClear()

      handleTrayOrShortcut('next')

      expect(audioErrorSpy).toHaveBeenCalledWith('无播放队列')
      expect(playNextSpy).not.toHaveBeenCalled()
    })

    it('P2：循环模式 + 空队列 prev：提示「无播放队列」而非静默 no-op', () => {
      useQueueStore.setState({ items: [], currentIndex: 0, mode: 'loop' })
      const playPrevSpy = vi.spyOn(useAudioStore.getState(), 'playPrev').mockImplementation(() => {})
      playPrevSpy.mockClear()

      handleTrayOrShortcut('prev')

      expect(audioErrorSpy).toHaveBeenCalledWith('无播放队列')
      expect(playPrevSpy).not.toHaveBeenCalled()
    })

    it('P2：循环模式 + 非空队列 next：照常执行（循环可回绕，不误报边界）', () => {
      useQueueStore.setState({ currentIndex: 2, mode: 'loop' })
      const playNextSpy = vi.spyOn(useAudioStore.getState(), 'playNext').mockImplementation(() => {})
      playNextSpy.mockClear()

      handleTrayOrShortcut('next')

      expect(audioErrorSpy).not.toHaveBeenCalled()
      expect(playNextSpy).toHaveBeenCalledTimes(1)
    })

    // ── P3：queueExhausted 在用户主动点歌（setSong）时复位 ──

    // ── P4/P7：单曲循环下手动切歌（托盘/迷你/快捷键）按手动语义调用 ──

    it('P4：单曲循环 next 经托盘/快捷键触发时以 manual:true 调用 playNext', () => {
      useQueueStore.setState({ currentIndex: 0, mode: 'single' })
      const playNextSpy = vi.spyOn(useAudioStore.getState(), 'playNext').mockImplementation(() => {})
      playNextSpy.mockClear()

      handleTrayOrShortcut('next')

      expect(audioErrorSpy).not.toHaveBeenCalled()
      expect(playNextSpy).toHaveBeenCalledWith({ manual: true })
    })

    it('P7：单曲循环 prev 经托盘/快捷键触发时以 manual:true 调用 playPrev', () => {
      useQueueStore.setState({ currentIndex: 0, mode: 'single' })
      const playPrevSpy = vi.spyOn(useAudioStore.getState(), 'playPrev').mockImplementation(() => {})
      playPrevSpy.mockClear()

      handleTrayOrShortcut('prev')

      expect(audioErrorSpy).not.toHaveBeenCalled()
      expect(playPrevSpy).toHaveBeenCalledWith({ manual: true })
    })

    it('setSong 复位 queueExhausted：残留 true 不会抑制下一次队尾 Toast', () => {
      useQueueStore.setState({ currentIndex: 2, mode: 'sequential' })
      // 模拟自然播完到队尾：queueExhausted 落 true
      useAudioStore.setState({ queueExhausted: true })
      expect(useAudioStore.getState().queueExhausted).toBe(true)

      // 用户点选新歌（playFromLibrary/setSong 同一入口）→ 标志复位
      useAudioStore.getState().setSong(makeSong('a'))
      expect(useAudioStore.getState().queueExhausted).toBe(false)
    })
  })
})
