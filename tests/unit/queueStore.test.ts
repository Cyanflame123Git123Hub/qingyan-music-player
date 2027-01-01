/**
 * useQueueStore 单元测试
 *
 * 重点覆盖 shuffle 随机播放的边界逻辑（F-03 修复项）：
 * - 单曲队列不得死循环
 * - 随机选曲必须排除当前索引
 * - 播放历史上限（50 条）
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { useQueueStore } from '@/stores/queueStore'
import type { Song } from '@/types'

/** 构造一首测试歌曲 */
function makeSong(id: string): Song {
  return {
    id,
    path: `/music/${id}.mp3`,
    title: `歌曲 ${id}`,
    artist: '青焰',
    album: '测试专辑',
    duration: 100,
    addedAt: 0,
    updatedAt: 0,
  }
}

/** 构造 n 首歌曲 */
function makeSongs(n: number): Song[] {
  return Array.from({ length: n }, (_, i) => makeSong(`s${i}`))
}

/** 重置 store 与持久化存储，保证用例之间隔离 */
function resetStore(): void {
  localStorage.clear()
  useQueueStore.setState({
    items: [],
    currentIndex: 0,
    mode: 'sequential',
    history: [],
    interrupt: [],
    activeInterrupt: null,
    interruptResumeIndex: null,
  })
}

describe('useQueueStore', () => {
  beforeEach(() => {
    resetStore()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe('setQueue', () => {
    it('应设置队列并将当前索引归零', () => {
      useQueueStore.getState().setQueue(makeSongs(3))
      const s = useQueueStore.getState()
      expect(s.items).toHaveLength(3)
      expect(s.currentIndex).toBe(0)
      expect(s.history).toEqual([])
    })

    it('startIndex 超出范围应被钳制到最后一首', () => {
      useQueueStore.getState().setQueue(makeSongs(3), 99)
      expect(useQueueStore.getState().currentIndex).toBe(2)
    })

    it('startIndex 为负数应被钳制到 0', () => {
      useQueueStore.getState().setQueue(makeSongs(3), -5)
      expect(useQueueStore.getState().currentIndex).toBe(0)
    })

    it('清空队列后 items 为空', () => {
      useQueueStore.getState().setQueue(makeSongs(2))
      useQueueStore.getState().setQueue([])
      expect(useQueueStore.getState().items).toHaveLength(0)
    })
  })

  describe('playNext / playPrev（顺序模式）', () => {
    it('顺序模式返回下一首并推进索引', () => {
      useQueueStore.getState().setQueue(makeSongs(3))
      const next = useQueueStore.getState().playNext()
      expect(next?.song.id).toBe('s1')
      expect(useQueueStore.getState().currentIndex).toBe(1)
    })

    it('顺序模式到末尾应返回 null 且索引不变', () => {
      useQueueStore.getState().setQueue(makeSongs(3), 2)
      const next = useQueueStore.getState().playNext()
      expect(next).toBeNull()
      expect(useQueueStore.getState().currentIndex).toBe(2)
    })

    it('空队列 playNext 返回 null', () => {
      expect(useQueueStore.getState().playNext()).toBeNull()
    })

    it('playPrev 在首曲返回 null', () => {
      useQueueStore.getState().setQueue(makeSongs(3), 0)
      expect(useQueueStore.getState().playPrev()).toBeNull()
      expect(useQueueStore.getState().currentIndex).toBe(0)
    })

    it('playPrev 返回上一首并回退索引', () => {
      useQueueStore.getState().setQueue(makeSongs(3), 2)
      const prev = useQueueStore.getState().playPrev()
      expect(prev?.song.id).toBe('s1')
      expect(useQueueStore.getState().currentIndex).toBe(1)
    })
  })

  describe('循环 / 单曲模式', () => {
    it('loop 模式在末尾应回绕到首曲', () => {
      useQueueStore.getState().setQueue(makeSongs(3), 2)
      useQueueStore.getState().setQueueMode('loop')
      const next = useQueueStore.getState().playNext()
      expect(next?.song.id).toBe('s0')
      expect(useQueueStore.getState().currentIndex).toBe(0)
    })

    it('single 模式应重复当前曲且索引不变', () => {
      useQueueStore.getState().setQueue(makeSongs(3), 1)
      useQueueStore.getState().setQueueMode('single')
      const next = useQueueStore.getState().playNext()
      expect(next?.song.id).toBe('s1')
      expect(useQueueStore.getState().currentIndex).toBe(1)
    })
  })

  describe('shuffle 随机模式边界', () => {
    it('队列仅 1 首时 playNext 不得死循环，应返回同一首', () => {
      useQueueStore.getState().setQueue(makeSongs(1))
      useQueueStore.getState().setQueueMode('shuffle')
      // 连续调用多次，验证不会卡死且行为稳定
      for (let i = 0; i < 5; i++) {
        const next = useQueueStore.getState().playNext()
        expect(next?.song.id).toBe('s0')
        expect(useQueueStore.getState().currentIndex).toBe(0)
      }
    })

    it('单曲队列在顺序模式下到末尾应明确结束（返回 null）', () => {
      useQueueStore.getState().setQueue(makeSongs(1))
      expect(useQueueStore.getState().playNext()).toBeNull()
    })

    it('随机选曲必须排除当前索引（多次随机均不重复选到当前曲）', () => {
      useQueueStore.getState().setQueue(makeSongs(5))
      useQueueStore.getState().setQueueMode('shuffle')
      for (let i = 0; i < 300; i++) {
        const before = useQueueStore.getState().currentIndex
        useQueueStore.getState().playNext()
        expect(useQueueStore.getState().currentIndex).not.toBe(before)
      }
    })

    it('Math.random 取最小边界时选中当前索引的下一首', () => {
      vi.spyOn(Math, 'random').mockReturnValue(0)
      useQueueStore.getState().setQueue(makeSongs(5), 2)
      useQueueStore.getState().setQueueMode('shuffle')
      const next = useQueueStore.getState().playNext()
      expect(next?.song.id).toBe('s3')
      expect(useQueueStore.getState().currentIndex).toBe(3)
    })

    it('Math.random 接近上界时应回绕且仍不等于当前索引', () => {
      vi.spyOn(Math, 'random').mockReturnValue(0.999999)
      useQueueStore.getState().setQueue(makeSongs(5), 4)
      useQueueStore.getState().setQueueMode('shuffle')
      const next = useQueueStore.getState().playNext()
      // (4 + 1 + 4) % 5 = 4 的前一首 => 索引 3
      expect(useQueueStore.getState().currentIndex).toBe(3)
      expect(next?.song.id).toBe('s3')
    })

    it('peekNext 只读预览，同样不得预览到当前曲且不推进索引', () => {
      useQueueStore.getState().setQueue(makeSongs(4), 1)
      useQueueStore.getState().setQueueMode('shuffle')
      for (let i = 0; i < 100; i++) {
        const peeked = useQueueStore.getState().peekNext()
        expect(peeked?.song.id).not.toBe('s1')
      }
      expect(useQueueStore.getState().currentIndex).toBe(1)
    })
  })

  describe('播放历史', () => {
    it('历史上限为 50 条，超出后丢弃最旧记录', () => {
      useQueueStore.getState().setQueue(makeSongs(60))
      useQueueStore.getState().setQueueMode('loop')
      for (let i = 0; i < 60; i++) {
        useQueueStore.getState().playNext()
      }
      const { history } = useQueueStore.getState()
      expect(history).toHaveLength(50)
      // 共推入 60 条（s0..s59），保留最后 50 条 => s10..s59
      expect(history[0].song.id).toBe('s10')
      expect(history[49].song.id).toBe('s59')
    })

    it('shuffle 模式下 playPrev 回溯真实播放历史，而非线性回退', () => {
      useQueueStore.getState().setQueue(makeSongs(5))
      useQueueStore.getState().setQueueMode('shuffle')
      // Math.random=0.999999 => (0+1+3)%5 = 4，从 s0 跳到 s4
      vi.spyOn(Math, 'random').mockReturnValue(0.999999)
      useQueueStore.getState().playNext()
      expect(useQueueStore.getState().currentIndex).toBe(4)
      expect(useQueueStore.getState().history.map((i) => i.song.id)).toEqual(['s0'])

      const prev = useQueueStore.getState().playPrev()
      // 线性回退会得到 s3；正确行为应回到历史栈顶 s0，并弹出该历史
      expect(prev?.song.id).toBe('s0')
      expect(useQueueStore.getState().currentIndex).toBe(0)
      expect(useQueueStore.getState().history).toEqual([])
    })

    it('peekPrev 与 playPrev 一致：优先预览历史栈顶且不改动状态', () => {
      useQueueStore.getState().setQueue(makeSongs(5))
      useQueueStore.getState().setQueueMode('shuffle')
      vi.spyOn(Math, 'random').mockReturnValue(0.999999)
      useQueueStore.getState().playNext() // -> 索引 4，历史 [s0]

      const peeked = useQueueStore.getState().peekPrev()
      expect(peeked?.song.id).toBe('s0')
      expect(useQueueStore.getState().currentIndex).toBe(4) // 未推进
      expect(useQueueStore.getState().history).toHaveLength(1) // 未弹出
    })

    it('clearHistory 清空历史', () => {
      useQueueStore.getState().setQueue(makeSongs(3))
      useQueueStore.getState().playNext()
      expect(useQueueStore.getState().history).toHaveLength(1)
      useQueueStore.getState().clearHistory()
      expect(useQueueStore.getState().history).toEqual([])
    })
  })

  describe('队列增删改', () => {
    it('addToQueue 默认追加到末尾', () => {
      useQueueStore.getState().setQueue(makeSongs(2))
      useQueueStore.getState().addToQueue(makeSong('x'))
      expect(useQueueStore.getState().items.map((i) => i.song.id)).toEqual(['s0', 's1', 'x'])
    })

    it('addToQueue 指定 afterIndex 时插入其后', () => {
      useQueueStore.getState().setQueue(makeSongs(3))
      useQueueStore.getState().addToQueue(makeSong('x'), 0)
      expect(useQueueStore.getState().items.map((i) => i.song.id)).toEqual(['s0', 'x', 's1', 's2'])
    })

    it('removeFromQueue 移除元素并修正当前索引', () => {
      useQueueStore.getState().setQueue(makeSongs(4), 3)
      useQueueStore.getState().removeFromQueue(0)
      const s = useQueueStore.getState()
      expect(s.items.map((i) => i.song.id)).toEqual(['s1', 's2', 's3'])
      expect(s.currentIndex).toBe(2)
    })

    it('moveInQueue 按“移除后插入目标索引”语义移动并跟随当前曲', () => {
      useQueueStore.getState().setQueue(makeSongs(3), 0)
      useQueueStore.getState().moveInQueue(0, 2)
      const s = useQueueStore.getState()
      // 与 PlaylistService.moveSong 同一语义：先移除，再插入 toIndex
      expect(s.items.map((i) => i.song.id)).toEqual(['s1', 's2', 's0'])
      expect(s.currentIndex).toBe(2)
    })
  })

  describe('playPrev 无历史时按模式回退', () => {
    it('loop 模式在首曲可回绕到末曲', () => {
      useQueueStore.getState().setQueue(makeSongs(3), 0)
      useQueueStore.getState().setQueueMode('loop')
      const prev = useQueueStore.getState().playPrev()
      expect(prev?.song.id).toBe('s2')
      expect(useQueueStore.getState().currentIndex).toBe(2)
    })

    it('single 模式重播当前曲且索引不变', () => {
      useQueueStore.getState().setQueue(makeSongs(3), 1)
      useQueueStore.getState().setQueueMode('single')
      const prev = useQueueStore.getState().playPrev()
      expect(prev?.song.id).toBe('s1')
      expect(useQueueStore.getState().currentIndex).toBe(1)
    })

    it('历史栈顶歌曲已被移出队列时，忽略失效历史并按模式回退', () => {
      useQueueStore.getState().setQueue(makeSongs(4))
      useQueueStore.getState().playNext() // 索引 1，历史 [s0]
      useQueueStore.getState().playNext() // 索引 2，历史 [s0, s1]
      useQueueStore.getState().removeFromQueue(1) // 移除 s1，队列变为 [s0, s2, s3]，索引 2 -> 1
      const prev = useQueueStore.getState().playPrev()
      // 历史栈顶 s1 已不在队列，顺序模式应回退到索引 0 的 s0
      expect(prev?.song.id).toBe('s0')
      expect(useQueueStore.getState().currentIndex).toBe(0)
    })
  })

  describe('持久化模式的运行期校验', () => {
    /** 写入一条 zustand persist 形状的持久化数据 */
    function seedPersisted(payload: unknown): void {
      localStorage.setItem('qingyan-queue', JSON.stringify(payload))
    }

    it('持久化中的非法模式在 rehydrate 时回退为 sequential', async () => {
      seedPersisted({ state: { mode: 'bogus' }, version: 0 })
      await useQueueStore.persist.rehydrate()
      expect(useQueueStore.getState().mode).toBe('sequential')
    })

    it('持久化中的合法模式在 rehydrate 时原样保留', async () => {
      seedPersisted({ state: { mode: 'shuffle' }, version: 0 })
      await useQueueStore.persist.rehydrate()
      expect(useQueueStore.getState().mode).toBe('shuffle')
    })

    it('持久化数据缺少 mode 时保持当前值，不被置空', async () => {
      seedPersisted({ state: {}, version: 0 })
      await useQueueStore.persist.rehydrate()
      expect(useQueueStore.getState().mode).toBe('sequential')
    })

    // ── P2：队列结构与索引持久化（重启恢复播放上下文） ──

    it('partialize 持久化 items 与 currentIndex', () => {
      useQueueStore.getState().setQueue(makeSongs(3), 1)
      const raw = localStorage.getItem('qingyan-queue')
      expect(raw).toBeTruthy()
      const parsed = JSON.parse(raw as string)
      expect(parsed.state.items).toHaveLength(3)
      expect(parsed.state.items[1].song.id).toBe('s1')
      expect(parsed.state.currentIndex).toBe(1)
    })

    it('rehydrate 恢复队列结构与当前索引', async () => {
      const songs = makeSongs(3).map((s) => ({ song: s }))
      seedPersisted({ state: { mode: 'loop', items: songs, currentIndex: 2 }, version: 0 })
      await useQueueStore.persist.rehydrate()
      const s = useQueueStore.getState()
      expect(s.items).toHaveLength(3)
      expect(s.currentIndex).toBe(2)
      expect(s.items[2].song.id).toBe('s2')
      // 恢复不自动播放（由 audioStore.isPlaying 掌控，恒 false）
    })

    it('rehydrate：非法 items（缺少 song.id/path）整体丢弃回落空队列', async () => {
      seedPersisted({ state: { items: [{ song: { title: 'broken' } }], currentIndex: 0 }, version: 0 })
      await useQueueStore.persist.rehydrate()
      expect(useQueueStore.getState().items).toEqual([])
    })

    it('rehydrate：currentIndex 越界收敛到 [0, length-1]', async () => {
      const songs = makeSongs(2).map((s) => ({ song: s }))
      seedPersisted({ state: { items: songs, currentIndex: 99 }, version: 0 })
      await useQueueStore.persist.rehydrate()
      expect(useQueueStore.getState().currentIndex).toBe(1)
    })

    it('partialize：超长队列按「保留最近使用」截断 1000 条并重映射索引', () => {
      const songs = makeSongs(1005)
      useQueueStore.getState().setQueue(songs, 1000) // 指向最后一段
      const raw = localStorage.getItem('qingyan-queue')
      const parsed = JSON.parse(raw as string)
      expect(parsed.state.items).toHaveLength(1000)
      // 截断丢弃前 5 条（s0-s4），索引 1000 → 重映射 995，指向 s1000
      expect(parsed.state.currentIndex).toBe(995)
      expect(parsed.state.items[995].song.id).toBe('s1000')
    })

    it('rehydrate：超长持久化队列同样截断重映射', async () => {
      const items = makeSongs(1005).map((s) => ({ song: s }))
      seedPersisted({ state: { items, currentIndex: 1004 }, version: 0 })
      await useQueueStore.persist.rehydrate()
      const s = useQueueStore.getState()
      expect(s.items).toHaveLength(1000)
      expect(s.currentIndex).toBe(999)
    })
  })

  describe('播放模式审核 P4-P7', () => {
    it('P4：单曲循环下手动 playNext({manual:true}) 切到下一首而非重播当前曲', () => {
      useQueueStore.getState().setQueue(makeSongs(3), 0)
      useQueueStore.getState().setQueueMode('single')
      const next = useQueueStore.getState().playNext({ manual: true })
      expect(next?.song.id).toBe('s1')
      expect(useQueueStore.getState().currentIndex).toBe(1)
    })

    it('P4：单曲循环手动下一首在队尾回绕到首曲', () => {
      useQueueStore.getState().setQueue(makeSongs(3), 2)
      useQueueStore.getState().setQueueMode('single')
      const next = useQueueStore.getState().playNext({ manual: true })
      expect(next?.song.id).toBe('s0')
      expect(useQueueStore.getState().currentIndex).toBe(0)
    })

    it('P4：单曲循环自动 playNext()（播完续播）仍重播当前曲', () => {
      useQueueStore.getState().setQueue(makeSongs(3), 1)
      useQueueStore.getState().setQueueMode('single')
      const next = useQueueStore.getState().playNext()
      expect(next?.song.id).toBe('s1')
      expect(useQueueStore.getState().currentIndex).toBe(1)
    })

    it('P4：单曲循环手动下一首记入历史，手动上一首可回到原曲', () => {
      useQueueStore.getState().setQueue(makeSongs(3), 0)
      useQueueStore.getState().setQueueMode('single')
      useQueueStore.getState().playNext({ manual: true })
      expect(useQueueStore.getState().history.map((i) => i.song.id)).toEqual(['s0'])
      const prev = useQueueStore.getState().playPrev({ manual: true })
      expect(prev?.song.id).toBe('s0')
    })

    it('P7：单曲循环无历史时手动 playPrev({manual:true}) 首曲回绕到末曲', () => {
      useQueueStore.getState().setQueue(makeSongs(3), 0)
      useQueueStore.getState().setQueueMode('single')
      const prev = useQueueStore.getState().playPrev({ manual: true })
      expect(prev?.song.id).toBe('s2')
      expect(useQueueStore.getState().currentIndex).toBe(2)
    })

    it('P7：单曲循环手动上一首在队列中间回退到前一曲', () => {
      useQueueStore.getState().setQueue(makeSongs(3), 2)
      useQueueStore.getState().setQueueMode('single')
      const prev = useQueueStore.getState().playPrev({ manual: true })
      expect(prev?.song.id).toBe('s1')
      expect(useQueueStore.getState().currentIndex).toBe(1)
    })

    it('P7：单曲循环自动 playPrev() 无历史时仍重播当前曲（索引不变）', () => {
      useQueueStore.getState().setQueue(makeSongs(3), 1)
      useQueueStore.getState().setQueueMode('single')
      const prev = useQueueStore.getState().playPrev()
      expect(prev?.song.id).toBe('s1')
      expect(useQueueStore.getState().currentIndex).toBe(1)
    })

    it('P6：单曲循环自动重播不重复压入历史栈，切模式后上一首仍回到真实历史', () => {
      useQueueStore.getState().setQueue(makeSongs(3), 0)
      useQueueStore.getState().setQueueMode('loop')
      useQueueStore.getState().playNext() // s0 -> s1，历史 [s0]
      useQueueStore.getState().setQueueMode('single')
      for (let i = 0; i < 60; i++) useQueueStore.getState().playNext()
      expect(useQueueStore.getState().history.map((i) => i.song.id)).toEqual(['s0'])
      const prev = useQueueStore.getState().playPrev()
      expect(prev?.song.id).toBe('s0')
      expect(useQueueStore.getState().currentIndex).toBe(0)
    })

    it('P6：单曲队列随机原地回绕也不污染历史', () => {
      useQueueStore.getState().setQueue(makeSongs(1))
      useQueueStore.getState().setQueueMode('shuffle')
      const next = useQueueStore.getState().playNext()
      expect(next?.song.id).toBe('s0')
      expect(useQueueStore.getState().history).toEqual([])
    })
  })

  describe('下一首播放：enqueueNext 入队与 playNext 消费', () => {
    it('enqueueNext 只写 interrupt，不改变原队列、当前索引或历史', () => {
      useQueueStore.getState().setQueue(makeSongs(3), 1)
      const before = useQueueStore.getState()

      expect(useQueueStore.getState().enqueueNext(makeSong('x'))).toBe(true)

      const after = useQueueStore.getState()
      expect(after.interrupt.map((item) => item.song.id)).toEqual(['x'])
      expect(after.items).toBe(before.items)
      expect(after.currentIndex).toBe(1)
      expect(after.history).toBe(before.history)
      expect(after.activeInterrupt).toBeNull()
    })

    it('enqueueNext 连续入队保持 FIFO 顺序', () => {
      useQueueStore.getState().setQueue(makeSongs(2))
      useQueueStore.getState().enqueueNext(makeSong('x'))
      useQueueStore.getState().enqueueNext(makeSong('y'))
      expect(useQueueStore.getState().interrupt.map((item) => item.song.id)).toEqual(['x', 'y'])
    })

    it('enqueueNext 忽略已在等待队列中的同曲', () => {
      useQueueStore.getState().setQueue(makeSongs(2))
      expect(useQueueStore.getState().enqueueNext(makeSong('x'))).toBe(true)
      expect(useQueueStore.getState().enqueueNext(makeSong('x'))).toBe(false)
      expect(useQueueStore.getState().interrupt).toHaveLength(1)
    })

    it('enqueueNext 忽略原队列中的当前在播曲', () => {
      useQueueStore.getState().setQueue(makeSongs(2), 1)
      expect(useQueueStore.getState().enqueueNext(makeSong('s1'))).toBe(false)
      expect(useQueueStore.getState().interrupt).toEqual([])
    })

    it('enqueueNext 忽略当前在播的插队曲', () => {
      useQueueStore.getState().setQueue(makeSongs(2))
      useQueueStore.getState().enqueueNext(makeSong('x'))
      useQueueStore.getState().playNext()
      expect(useQueueStore.getState().enqueueNext(makeSong('x'))).toBe(false)
      expect(useQueueStore.getState().interrupt).toEqual([])
    })

    it('removeInterrupt 与 clearInterrupt 只清理等待队列', () => {
      useQueueStore.getState().setQueue(makeSongs(2))
      useQueueStore.getState().enqueueNext(makeSong('x'))
      useQueueStore.getState().enqueueNext(makeSong('y'))
      useQueueStore.getState().enqueueNext(makeSong('z'))
      useQueueStore.getState().removeInterrupt(1)
      expect(useQueueStore.getState().interrupt.map((item) => item.song.id)).toEqual(['x', 'z'])
      useQueueStore.getState().clearInterrupt()
      expect(useQueueStore.getState().interrupt).toEqual([])
      expect(useQueueStore.getState().items).toHaveLength(2)
    })

    it('setQueue 重建上下文时清空等待与在播插队曲', () => {
      useQueueStore.getState().setQueue(makeSongs(2))
      useQueueStore.getState().enqueueNext(makeSong('x'))
      useQueueStore.getState().enqueueNext(makeSong('y'))
      useQueueStore.getState().playNext()
      useQueueStore.getState().setQueue(makeSongs(3), 2)
      expect(useQueueStore.getState().interrupt).toEqual([])
      expect(useQueueStore.getState().activeInterrupt).toBeNull()
      expect(useQueueStore.getState().currentIndex).toBe(2)
    })

    it('peekNext 优先预览队首但不消费', () => {
      useQueueStore.getState().setQueue(makeSongs(2))
      useQueueStore.getState().enqueueNext(makeSong('x'))
      expect(useQueueStore.getState().peekNext()?.song.id).toBe('x')
      expect(useQueueStore.getState().interrupt).toHaveLength(1)
      expect(useQueueStore.getState().currentIndex).toBe(0)
    })

    it.each(['sequential', 'loop', 'shuffle', 'single'] as const)('%s 模式下 playNext 均优先消费插队曲且不推进索引', (mode) => {
      useQueueStore.getState().setQueue(makeSongs(3), 1)
      useQueueStore.getState().setQueueMode(mode)
      useQueueStore.getState().enqueueNext(makeSong('x'))
      expect(useQueueStore.getState().playNext()?.song.id).toBe('x')
      expect(useQueueStore.getState().currentIndex).toBe(1)
      expect(useQueueStore.getState().activeInterrupt?.song.id).toBe('x')
    })

    it('手动 playNext 与自然播完使用同一 FIFO 消费顺序', () => {
      useQueueStore.getState().setQueue(makeSongs(3))
      useQueueStore.getState().enqueueNext(makeSong('x'))
      useQueueStore.getState().enqueueNext(makeSong('y'))
      expect(useQueueStore.getState().playNext({ manual: true })?.song.id).toBe('x')
      expect(useQueueStore.getState().playNext()?.song.id).toBe('y')
      expect(useQueueStore.getState().interrupt).toEqual([])
      expect(useQueueStore.getState().currentIndex).toBe(0)
    })

    it('插队曲耗尽后回到原队列，并记录真实播放历史', () => {
      useQueueStore.getState().setQueue(makeSongs(3))
      useQueueStore.getState().enqueueNext(makeSong('x'))
      useQueueStore.getState().playNext()
      expect(useQueueStore.getState().playNext()?.song.id).toBe('s1')
      expect(useQueueStore.getState().activeInterrupt).toBeNull()
      expect(useQueueStore.getState().history.map((item) => item.song.id)).toEqual(['s0', 'x'])
    })

    it('在播插队曲时 playPrev 回到原队列当前曲', () => {
      useQueueStore.getState().setQueue(makeSongs(3), 1)
      useQueueStore.getState().enqueueNext(makeSong('x'))
      useQueueStore.getState().playNext()
      expect(useQueueStore.getState().playPrev()?.song.id).toBe('s1')
      expect(useQueueStore.getState().activeInterrupt).toBeNull()
      expect(useQueueStore.getState().currentIndex).toBe(1)
    })

    it('返回原队列后 playPrev 可回到上一首插队曲', () => {
      useQueueStore.getState().setQueue(makeSongs(3))
      useQueueStore.getState().enqueueNext(makeSong('x'))
      useQueueStore.getState().playNext()
      useQueueStore.getState().playNext()
      expect(useQueueStore.getState().playPrev()?.song.id).toBe('x')
      expect(useQueueStore.getState().activeInterrupt?.song.id).toBe('x')
      expect(useQueueStore.getState().currentIndex).toBe(1)
    })

    it('peekPrev 预览上一首插队曲且不弹出历史', () => {
      useQueueStore.getState().setQueue(makeSongs(3))
      useQueueStore.getState().enqueueNext(makeSong('x'))
      useQueueStore.getState().playNext()
      useQueueStore.getState().playNext()
      const history = useQueueStore.getState().history
      expect(useQueueStore.getState().peekPrev()?.song.id).toBe('x')
      expect(useQueueStore.getState().history).toBe(history)
      expect(useQueueStore.getState().activeInterrupt).toBeNull()
    })

    it('原队列为空时 playNext 仍可消费等待队列', () => {
      useQueueStore.setState({ items: [], currentIndex: 0, interrupt: [{ song: makeSong('x') }] })
      expect(useQueueStore.getState().playNext()?.song.id).toBe('x')
      expect(useQueueStore.getState().activeInterrupt?.song.id).toBe('x')
      expect(useQueueStore.getState().interrupt).toEqual([])
    })

    it('partialize 持久化 interrupt，但不持久化 activeInterrupt', () => {
      useQueueStore.getState().setQueue(makeSongs(2))
      useQueueStore.getState().enqueueNext(makeSong('x'))
      useQueueStore.getState().enqueueNext(makeSong('y'))
      useQueueStore.getState().playNext()
      const raw = localStorage.getItem('qingyan-queue')
      const parsed = JSON.parse(raw as string)
      expect(parsed.state.interrupt.map((item: { song: Song }) => item.song.id)).toEqual(['y'])
      expect(parsed.state).not.toHaveProperty('activeInterrupt')
    })

    it('rehydrate 恢复合法 interrupt 并始终保持 activeInterrupt 为空', async () => {
      const items = makeSongs(2).map((song) => ({ song }))
      const interrupt = [{ song: makeSong('x') }]
      localStorage.setItem('qingyan-queue', JSON.stringify({ state: { items, interrupt, currentIndex: 1 }, version: 0 }))
      await useQueueStore.persist.rehydrate()
      expect(useQueueStore.getState().interrupt.map((item) => item.song.id)).toEqual(['x'])
      expect(useQueueStore.getState().activeInterrupt).toBeNull()
      expect(useQueueStore.getState().currentIndex).toBe(1)
    })

    it('rehydrate 丢弃结构非法的 interrupt 项', async () => {
      const items = makeSongs(2).map((song) => ({ song }))
      const interrupt = [{ song: makeSong('x') }, { song: { title: 'broken' } }, null]
      localStorage.setItem('qingyan-queue', JSON.stringify({ state: { items, interrupt }, version: 0 }))
      await useQueueStore.persist.rehydrate()
      expect(useQueueStore.getState().interrupt.map((item) => item.song.id)).toEqual(['x'])
    })

    it('partialize 将 interrupt 按 FIFO 截断为最早 100 条', () => {
      useQueueStore.getState().setQueue(makeSongs(1))
      for (let i = 0; i < 105; i++) useQueueStore.getState().enqueueNext(makeSong(`x${i}`))
      const parsed = JSON.parse(localStorage.getItem('qingyan-queue') as string)
      expect(parsed.state.interrupt).toHaveLength(100)
      expect(parsed.state.interrupt[0].song.id).toBe('x0')
      expect(parsed.state.interrupt[99].song.id).toBe('x99')
    })

    it('rehydrate 同样将 interrupt 截断为最早 100 条', async () => {
      const interrupt = Array.from({ length: 105 }, (_, i) => ({ song: makeSong(`x${i}`) }))
      localStorage.setItem('qingyan-queue', JSON.stringify({ state: { items: [], interrupt }, version: 0 }))
      await useQueueStore.persist.rehydrate()
      expect(useQueueStore.getState().interrupt).toHaveLength(100)
      expect(useQueueStore.getState().interrupt[0].song.id).toBe('x0')
      expect(useQueueStore.getState().interrupt[99].song.id).toBe('x99')
    })
  })

  describe('下一首播放审核 P1/P2：恢复点、内存上限与空队列对称', () => {
    it('P1：playPrev 回到插队曲后再 playNext，先恢复原队列位置而非跳过当前曲', () => {
      useQueueStore.getState().setQueue(makeSongs(3), 0)
      useQueueStore.getState().enqueueNext(makeSong('x'))
      expect(useQueueStore.getState().playNext()?.song.id).toBe('x')  // s0 -> x
      expect(useQueueStore.getState().playNext()?.song.id).toBe('s1') // x -> s1（原队列当前位置）
      expect(useQueueStore.getState().playPrev()?.song.id).toBe('x')  // 上一首回到插队曲 x

      // 修复前：nextIndex = currentIndex+1 = 2，s1 被跳过且 x 再次入历史
      expect(useQueueStore.getState().playNext()?.song.id).toBe('s1')
      const s = useQueueStore.getState()
      expect(s.currentIndex).toBe(1)
      expect(s.activeInterrupt).toBeNull()
      expect(s.interruptResumeIndex).toBeNull()
      expect(s.history.map((i) => i.song.id)).toEqual(['s0', 'x'])

      // 往返之后继续正常推进到 s2
      expect(useQueueStore.getState().playNext()?.song.id).toBe('s2')
    })

    it('P1：回到插队曲期间 peekNext 预览恢复点，与 playNext 一致', () => {
      useQueueStore.getState().setQueue(makeSongs(3), 0)
      useQueueStore.getState().enqueueNext(makeSong('x'))
      useQueueStore.getState().playNext() // -> x
      useQueueStore.getState().playNext() // -> s1
      useQueueStore.getState().playPrev() // -> x（恢复点 1）
      expect(useQueueStore.getState().peekNext()?.song.id).toBe('s1')
      expect(useQueueStore.getState().currentIndex).toBe(1) // 只读不推进
    })

    it('P1：loop 模式下往返同样先恢复恢复点，而非按模式推进到 s2', () => {
      useQueueStore.getState().setQueue(makeSongs(3), 0)
      useQueueStore.getState().setQueueMode('loop')
      useQueueStore.getState().enqueueNext(makeSong('x'))
      useQueueStore.getState().playNext() // -> x
      useQueueStore.getState().playNext() // -> s1
      useQueueStore.getState().playPrev() // -> x
      expect(useQueueStore.getState().playNext()?.song.id).toBe('s1')
      expect(useQueueStore.getState().currentIndex).toBe(1)
    })

    it('P1：反复「上一首/下一首」往返不丢曲且不重复入历史', () => {
      useQueueStore.getState().setQueue(makeSongs(3), 0)
      useQueueStore.getState().enqueueNext(makeSong('x'))
      useQueueStore.getState().playNext() // x
      useQueueStore.getState().playNext() // s1
      for (let i = 0; i < 3; i++) {
        expect(useQueueStore.getState().playPrev()?.song.id).toBe('x')
        expect(useQueueStore.getState().playNext()?.song.id).toBe('s1')
      }
      expect(useQueueStore.getState().history.map((item) => item.song.id)).toEqual(['s0', 'x'])
    })

    it('P2：enqueueNext 内存上限 100 条，满额拒收且与持久化快照一致', () => {
      useQueueStore.getState().setQueue(makeSongs(1))
      for (let i = 0; i < 100; i++) {
        expect(useQueueStore.getState().enqueueNext(makeSong(`x${i}`))).toBe(true)
      }
      expect(useQueueStore.getState().enqueueNext(makeSong('overflow'))).toBe(false)
      const { interrupt } = useQueueStore.getState()
      expect(interrupt).toHaveLength(100)
      expect(interrupt[0].song.id).toBe('x0')
      expect(interrupt[99].song.id).toBe('x99')
      const parsed = JSON.parse(localStorage.getItem('qingyan-queue') as string)
      expect(parsed.state.interrupt).toHaveLength(100)
      expect(parsed.state.interrupt.map((item: { song: Song }) => item.song.id)).toEqual(
        interrupt.map((item) => item.song.id),
      )
    })

    it('P2：原队列为空时，在播插队曲仍可经 playPrev 回到上一首插队曲', () => {
      useQueueStore.getState().setQueue([])
      expect(useQueueStore.getState().enqueueNext(makeSong('x'))).toBe(true)
      expect(useQueueStore.getState().enqueueNext(makeSong('y'))).toBe(true)
      expect(useQueueStore.getState().playNext()?.song.id).toBe('x')
      expect(useQueueStore.getState().playNext()?.song.id).toBe('y')
      expect(useQueueStore.getState().peekPrev()?.song.id).toBe('x')
      const prev = useQueueStore.getState().playPrev()
      expect(prev?.song.id).toBe('x')
      expect(useQueueStore.getState().activeInterrupt?.song.id).toBe('x')
    })
  })
})

describe('在播队列视图的插队态同步', () => {
  beforeEach(() => {
    localStorage.clear()
    useQueueStore.setState({
      items: [], currentIndex: 0, mode: 'sequential', history: [],
      interrupt: [], activeInterrupt: null, interruptResumeIndex: null,
    })
  })

  it('插队只写 interrupt、不改动原队列 items；removeInterrupt 可移除', () => {
    useQueueStore.getState().setQueue(makeSongs(2))
    expect(useQueueStore.getState().enqueueNext(makeSong('x'))).toBe(true)
    expect(useQueueStore.getState().enqueueNext(makeSong('y'))).toBe(true)
    expect(useQueueStore.getState().items.map((i) => i.song.id)).toEqual(['s0', 's1'])
    expect(useQueueStore.getState().interrupt.map((i) => i.song.id)).toEqual(['x', 'y'])
    useQueueStore.getState().removeInterrupt(0)
    expect(useQueueStore.getState().interrupt.map((i) => i.song.id)).toEqual(['y'])
  })

  it('点选原队列行离开在播插队曲时清 activeInterrupt，并把插队曲记入历史供上一首回溯', () => {
    useQueueStore.getState().setQueue(makeSongs(3))
    useQueueStore.getState().enqueueNext(makeSong('x'))
    expect(useQueueStore.getState().playNext()?.song.id).toBe('x')
    expect(useQueueStore.getState().activeInterrupt?.song.id).toBe('x')
    useQueueStore.getState().setCurrentIndex(1)
    expect(useQueueStore.getState().activeInterrupt).toBeNull()
    expect(useQueueStore.getState().interruptResumeIndex).toBeNull()
    // s0 因插队切歌入历史，x 因点选原队列离开入历史；后续 playNext 不应再重复压入陈旧的 x
    expect(useQueueStore.getState().history.map((i) => i.song.id)).toEqual(['s0', 'x'])
    expect(useQueueStore.getState().playNext()?.song.id).toBe('s2')
    expect(useQueueStore.getState().history.map((i) => i.song.id)).toEqual(['s0', 'x', 's1'])
    expect(useQueueStore.getState().playPrev()?.song.id).toBe('s1')
    expect(useQueueStore.getState().playPrev()?.song.id).toBe('x')
    expect(useQueueStore.getState().activeInterrupt?.song.id).toBe('x')
  })
})
