/** M8：Tap-to-Sync 打点状态机单测 */

import { describe, it, expect } from 'vitest'
import {
  clampTapOffset,
  createTapState,
  distributeWordTimes,
  lyricTapReducer,
  serializeTapEntries,
  splitTapTokens,
  toTapLrc,
} from '@/hooks/useLyricTap'
import { LyricParser } from '@/parsers/LyricParser'

const TEXT = '第一行\n第二行\n第三行'

function tapAll(state: ReturnType<typeof createTapState>, times: number[]) {
  return times.reduce((s, t) => lyricTapReducer(s, { type: 'TAP', time: t }), state)
}

describe('splitTapTokens', () => {
  it('汉字逐字、英文按词，拼接与原文一致', () => {
    const tokens = splitTapTokens('你好Hello world！')
    expect(tokens).toEqual(['你', '好', 'Hello ', 'world', '！'])
    expect(tokens.join('')).toBe('你好Hello world！')
  })
})

describe('useLyricTap 行级打点', () => {
  it('按拍写入行级时间并推进游标，产出标准 LRC', () => {
    let state = createTapState(TEXT, { duration: 30 })
    expect(state.cursor).toBe(0)
    state = tapAll(state, [1.23, 4.56, 8.9])
    expect(state.cursor).toBe(3)
    expect(state.entries.map((e) => e.time)).toEqual([1.23, 4.56, 8.9])
    expect(state.lastRejected).toBeNull()
    expect(toTapLrc(state)).toBe('[00:01.23]第一行\n[00:04.56]第二行\n[00:08.90]第三行')
  })

  it('撤销回退上一拍，支持连续撤销', () => {
    let state = tapAll(createTapState(TEXT), [1, 2, 3])
    state = lyricTapReducer(state, { type: 'UNDO' })
    expect(state.entries[2].time).toBeUndefined()
    expect(state.cursor).toBe(2)
    state = lyricTapReducer(state, { type: 'UNDO' })
    expect(state.entries[1].time).toBeUndefined()
    expect(state.cursor).toBe(1)
  })

  it('重打任意行：TARGET 定位后下一次 TAP 覆盖该行时间', () => {
    let state = tapAll(createTapState(TEXT), [1, 2, 3])
    state = lyricTapReducer(state, { type: 'TARGET', line: 1 })
    expect(state.cursor).toBe(1)
    state = lyricTapReducer(state, { type: 'TAP', time: 1.8 })
    expect(state.entries[1].time).toBe(1.8)
    // 重打后游标推进到下一行
    expect(state.cursor).toBe(2)
  })

  it('超界 / 非单调打点丢弃，不改变状态', () => {
    let state = createTapState(TEXT, { duration: 10 })
    state = lyricTapReducer(state, { type: 'TAP', time: 11 })
    expect(state.lastRejected).toBe('out-of-range')
    expect(state.cursor).toBe(0)
    state = lyricTapReducer(state, { type: 'TAP', time: 5 })
    state = lyricTapReducer(state, { type: 'TAP', time: 3 })
    expect(state.lastRejected).toBe('non-monotonic')
    expect(state.entries[1].time).toBeUndefined()
    expect(state.cursor).toBe(1)
  })

  it('偏移校准夹紧 ±200ms 并作用于打点时间', () => {
    expect(clampTapOffset(999)).toBe(200)
    expect(clampTapOffset(-999)).toBe(-200)
    let state = createTapState(TEXT, { offsetMs: -120 })
    state = lyricTapReducer(state, { type: 'TAP', time: 2 })
    expect(state.entries[0].time).toBe(1.88)
    state = lyricTapReducer(state, { type: 'SET_OFFSET_MS', offsetMs: 500 })
    expect(state.offsetMs).toBe(200)
  })
})

describe('useLyricTap 逐字打点与层级切换', () => {
  it('逐字按拍写入行内 <mm:ss.xx> 标签，首字确立行时间', () => {
    let state = createTapState('你好', { granularity: 'word', duration: 10 })
    expect(state.entries[0].words?.map((w) => w.text)).toEqual(['你', '好'])
    state = lyricTapReducer(state, { type: 'TAP', time: 1 })
    expect(state.entries[0].time).toBe(1)
    expect(state.wordCursor).toBe(1)
    state = lyricTapReducer(state, { type: 'TAP', time: 1.5 })
    expect(state.cursor).toBe(1)
    expect(toTapLrc(state)).toBe('[00:01.00]<00:01.00>你<00:01.50>好')
    // M6 可解析产物
    const parsed = LyricParser.parse(toTapLrc(state))
    expect(parsed.timed).toBe('word')
    expect(parsed.lines[0].words).toEqual([
      { time: 1, end: 1.5, text: '你' },
      { time: 1.5, text: '好' },
    ])
  })

  it('层级切换保留已打行时间：行 → 字 → 行', () => {
    let state = tapAll(createTapState('你好\n世界'), [2, 5])
    state = lyricTapReducer(state, { type: 'SET_GRANULARITY', granularity: 'word' })
    expect(state.entries.map((e) => e.time)).toEqual([2, 5])
    expect(state.cursor).toBe(0)
    state = lyricTapReducer(state, { type: 'TAP', time: 2.4 })
    state = lyricTapReducer(state, { type: 'TAP', time: 2.8 })
    state = lyricTapReducer(state, { type: 'SET_GRANULARITY', granularity: 'line' })
    expect(state.entries.map((e) => e.time)).toEqual([2, 5])
    expect(toTapLrc(state)).toBe('[00:02.00]你好\n[00:05.00]世界')
  })

  it('逐字打点同样受非单调与超界约束', () => {
    let state = createTapState('你好', { granularity: 'word', duration: 5 })
    state = lyricTapReducer(state, { type: 'TAP', time: 2 })
    state = lyricTapReducer(state, { type: 'TAP', time: 1.5 })
    expect(state.lastRejected).toBe('non-monotonic')
    expect(state.wordCursor).toBe(1)
    state = lyricTapReducer(state, { type: 'TAP', time: 6 })
    expect(state.lastRejected).toBe('out-of-range')
  })
})

describe('distributeWordTimes / serializeTapEntries', () => {
  it('均分初稿按字数比例分配行内时间，已手动打字的行不被覆盖', () => {
    const entries = distributeWordTimes(
      [
        { text: '一二三四', time: 1, words: '一二三四'.split('').map((text) => ({ text })) },
        { text: '五六', time: 3, words: [{ text: '五', time: 3.2 }, { text: '六' }] },
      ],
      10,
    )
    expect(entries[0].words?.map((w) => w.time)).toEqual([1, 1.5, 2, 2.5])
    expect(entries[1].words?.[0].time).toBe(3.2)
    expect(entries[1].words?.[1].time).toBeUndefined()
  })

  it('未打点的行不输出，serialize 可按行时间排序', () => {
    const lines = serializeTapEntries([{ text: '缺' }, { text: '晚', time: 5 }, { text: '早', time: 1 }], 'line')
    expect(lines).toEqual([
      { time: 1, text: '早' },
      { time: 5, text: '晚' },
    ])
  })
})
