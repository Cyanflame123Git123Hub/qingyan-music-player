/**
 * LyricCache 单元测试
 *
 * 覆盖：
 * - loadLyricText：缓存命中不再走 IPC；未命中读盘并回填；读盘失败返回 null 不污染缓存
 * - invalidateLyricText：仅在有缓存条目被移除时通知订阅者
 * - onLyricUpdated：订阅/退订
 * - LRU 上限淘汰（LYRIC_CACHE_LIMIT=30，第 31 条插入淘汰最早一条）
 */

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import {
  loadLyricText,
  getCachedLyric,
  invalidateLyricText,
  onLyricUpdated,
} from '@/services/LyricCache'

/** 可控的 readLyricFile 替身 */
const readLyricFile = vi.fn()

beforeEach(() => {
  readLyricFile.mockReset()
  ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = {
    readLyricFile,
  }
})

afterEach(() => {
  // 订阅者跨用例残留会误触发，统一清空
  const noop = () => {}
  onLyricUpdated(noop)
})

describe('loadLyricText', () => {
  it('未命中缓存时读盘并回填（第二次调用不再触发 IPC）', async () => {
    readLyricFile.mockResolvedValue('[00:01.00]line1')
    const a = await loadLyricText('/music/a.lrc')
    expect(a).toBe('[00:01.00]line1')
    expect(readLyricFile).toHaveBeenCalledTimes(1)

    const b = await loadLyricText('/music/a.lrc')
    expect(b).toBe('[00:01.00]line1')
    expect(readLyricFile).toHaveBeenCalledTimes(1)
  })

  it('读盘返回 null（文件不存在/为空）时返回 null 且不写缓存', async () => {
    readLyricFile.mockResolvedValue(null)
    const r1 = await loadLyricText('/music/missing.lrc')
    expect(r1).toBeNull()
    // 未命中：再次调用仍会走 IPC（未被缓存污染）
    readLyricFile.mockResolvedValue('[00:00.00]x')
    const r2 = await loadLyricText('/music/missing.lrc')
    expect(r2).toBe('[00:00.00]x')
    expect(readLyricFile).toHaveBeenCalledTimes(2)
  })

  it('IPC 抛错时返回 null 且不抛出', async () => {
    readLyricFile.mockRejectedValue(new Error('ipc down'))
    await expect(loadLyricText('/music/x.lrc')).resolves.toBeNull()
  })
})

describe('invalidateLyricText', () => {
  it('存在缓存条目时失效并通知订阅者', async () => {
    readLyricFile.mockResolvedValue('content')
    await loadLyricText('/music/a.lrc')
    const listener = vi.fn()
    const off = onLyricUpdated(listener)

    invalidateLyricText('/music/a.lrc')
    expect(listener).toHaveBeenCalledTimes(1)
    // 缓存已清：再次 load 会重新走 IPC
    readLyricFile.mockClear()
    await loadLyricText('/music/a.lrc')
    expect(readLyricFile).toHaveBeenCalledTimes(1)

    off()
  })

  it('路径无缓存条目时静默（不通知）', () => {
    const listener = vi.fn()
    const off = onLyricUpdated(listener)
    invalidateLyricText('/never/seen.lrc')
    expect(listener).not.toHaveBeenCalled()
    off()
  })

  it('null / undefined 路径安全跳过', () => {
    expect(() => {
      invalidateLyricText(null)
      invalidateLyricText(undefined)
    }).not.toThrow()
  })
})

describe('LRU 淘汰', () => {
  it('超出 30 条上限时淘汰最早未访问的条目', async () => {
    readLyricFile.mockImplementation(async (p: string) => `content-of-${p}`)
    // 灌入 31 条：第 31 条插入时淘汰最早的 x0
    for (let i = 0; i < 31; i++) {
      await loadLyricText(`x${i}.lrc`)
    }
    expect(getCachedLyric('x0.lrc')).toBeUndefined()
    expect(getCachedLyric('x30.lrc')).toBe('content-of-x30.lrc')
  })

  it('最近访问会把条目移到队尾，受保护不淘汰（LRU 而非纯 FIFO）', async () => {
    readLyricFile.mockImplementation(async (p: string) => `content-of-${p}`)
    // 填满 30 条
    for (let i = 0; i < 30; i++) {
      await loadLyricText(`y${i}.lrc`)
    }
    // 命中访问 y0，移到队尾
    expect(getCachedLyric('y0.lrc')).toBe('content-of-y0.lrc')
    // 插入第 31 条：淘汰的是队首 y1（y0 已受保护）
    await loadLyricText('y30.lrc')
    expect(getCachedLyric('y0.lrc')).toBe('content-of-y0.lrc')
    expect(getCachedLyric('y1.lrc')).toBeUndefined()
  })
})
