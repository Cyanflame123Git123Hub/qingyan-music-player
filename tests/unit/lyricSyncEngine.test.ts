/**
 * LyricSyncEngine 单元测试
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { LyricSyncEngine } from '@/services/LyricSyncEngine'
import type { LyricLine } from '@/parsers/LyricParser'

// ============================================================================
// 测试数据
// ============================================================================

const SAMPLE_LINES: LyricLine[] = [
  { time: 0.0, text: '[前奏]' },
  { time: 3.5, text: '第一句歌词在这里' },
  { time: 7.2, text: '第二句歌词比较长' },
  { time: 12.0, text: '高潮部分' },
  { time: 18.5, text: '最后一句' },
  { time: 25.0, text: '[尾奏]' },
]

// ============================================================================
// 测试套件
// ============================================================================

describe('LyricSyncEngine', () => {
  let engine: LyricSyncEngine

  beforeEach(() => {
    engine = new LyricSyncEngine()
  })

  // --------------------------------------------------------------------------
  // loadLines
  // --------------------------------------------------------------------------

  describe('loadLines', () => {
    it('should load lines and return ready state', () => {
      engine.loadLines(SAMPLE_LINES)
      expect(engine.getLineCount()).toBe(6)
      expect(engine.getError()).toBeNull()
    })

    it('should sort lines by time on load', () => {
      const outOfOrder: LyricLine[] = [
        { time: 10, text: 'later' },
        { time: 2, text: 'earlier' },
        { time: 5, text: 'middle' },
      ]
      engine.loadLines(outOfOrder)
      expect(engine.getLineCount()).toBe(3)
      // 内部已排序，可通过 getCurrentLine 验证
      const r1 = engine.getCurrentLine(1)
      expect(r1?.line).toBeNull()
      expect(r1.state).toBe('ready')
      const r2 = engine.getCurrentLine(3)
      expect(r2?.line?.text).toBe('earlier')
      const r3 = engine.getCurrentLine(6)
      expect(r3?.line?.text).toBe('middle')
    })

    it('should set error state for empty lines', () => {
      engine.loadLines([])
      expect(engine.getLineCount()).toBe(0)
      expect(engine.getError()).toBe('歌词内容为空')
    })

    it('should set error state for null input', () => {
      engine.loadLines(null as any)
      expect(engine.getLineCount()).toBe(0)
      expect(engine.getError()).toBe('歌词内容为空')
    })
  })

  // --------------------------------------------------------------------------
  // loadFromLRC
  // --------------------------------------------------------------------------

  describe('loadFromLRC', () => {
    it('should parse LRC text and load lines', () => {
      const lrc = `[ti:Test Song]\n[ar:Test Artist]\n[00:00.000]Intro\n[00:03.500]First line\n[00:07.200]Second line\n`
      engine.loadFromLRC(lrc)
      expect(engine.getLineCount()).toBe(3)
      expect(engine.getError()).toBeNull()
    })

    it('should handle empty LRC gracefully', () => {
      engine.loadFromLRC('')
      expect(engine.getLineCount()).toBe(0)
      expect(engine.getError()).toBeTruthy()
    })

    it('无时间戳文本走纯文本兜底（不报错，整段按行静态展示）', () => {
      // T24：无法解析时间戳时不再判定为错误，而是 plain 模式逐行展示
      engine.loadFromLRC('not a valid lrc at all')
      expect(engine.getError()).toBeNull()
      expect(engine.isPlain()).toBe(true)
      expect(engine.getLineCount()).toBe(1)
    })
  })

  // --------------------------------------------------------------------------
  // getCurrentLine
  // --------------------------------------------------------------------------

  describe('getCurrentLine', () => {
    beforeEach(() => {
      engine.loadLines(SAMPLE_LINES)
    })

    it('should return null before any lyric', () => {
      const result = engine.getCurrentLine(-0.1)
      expect(result.line).toBeNull()
      expect(result.state).toBe('ready')
    })

    it('should return first lyric at time 0', () => {
      const result = engine.getCurrentLine(0)
      expect(result.line?.text).toBe('[前奏]')
      expect(result.offset).toBeCloseTo(0, 5)
    })

    it('should return correct lyric within interval', () => {
      const result = engine.getCurrentLine(5.0)
      expect(result.line?.text).toBe('第一句歌词在这里')
      expect(result.offset).toBeCloseTo(1.5, 5)
    })

    it('should return correct lyric at exact timestamp', () => {
      const result = engine.getCurrentLine(7.2)
      expect(result.line?.text).toBe('第二句歌词比较长')
      expect(result.offset).toBeCloseTo(0, 5)
    })

    it('should return last lyric after final timestamp', () => {
      const result = engine.getCurrentLine(30.0)
      expect(result.line?.text).toBe('[尾奏]')
    })

    it('should provide nextLine reference', () => {
      const result = engine.getCurrentLine(4.0)
      expect(result.nextLine?.text).toBe('第二句歌词比较长')
    })

    it('should have null nextLine for last lyric', () => {
      const result = engine.getCurrentLine(26.0)
      expect(result.nextLine).toBeNull()
    })

    it('should return idle state when no lyrics loaded', () => {
      const fresh = new LyricSyncEngine()
      const result = fresh.getCurrentLine(5.0)
      expect(result.state).toBe('idle')
      expect(result.line).toBeNull()
    })
  })

  // --------------------------------------------------------------------------
  // 防闪烁容差（SYNC_TOLERANCE_MS）
  // --------------------------------------------------------------------------

  describe('防闪烁容差', () => {
    it('相邻行时间差 < 50ms 时保持上一行，避免闪烁', () => {
      const tight: LyricLine[] = [
        { time: 1.0, text: 'A' },
        { time: 1.02, text: 'B' }, // 与 A 相差 20ms < 50ms 容差
      ]
      engine.loadLines(tight)
      engine.getCurrentLine(1.0) // 命中 A，lastLineIndex=0
      const result = engine.getCurrentLine(1.02)
      // 时间差 20ms < 50ms 且索引不同 → 保持上一行 A
      expect(result.line?.text).toBe('A')
    })

    it('相邻行时间差 >= 50ms 时正常切行', () => {
      const spaced: LyricLine[] = [
        { time: 1.0, text: 'A' },
        { time: 1.05, text: 'B' }, // 与 A 相差 50ms，达到容差边界
      ]
      engine.loadLines(spaced)
      engine.getCurrentLine(1.0)
      const result = engine.getCurrentLine(1.05)
      expect(result.line?.text).toBe('B')
    })

    it('loadLines 重新加载后重置防闪烁基线', () => {
      engine.loadLines(SAMPLE_LINES)
      engine.getCurrentLine(5.0) // 定位到「第一句歌词在这里」
      const outOfOrder: LyricLine[] = [
        { time: 10, text: 'x' },
        { time: 2, text: 'y' },
      ]
      engine.loadLines(outOfOrder) // 重新加载，lastLineIndex 归 -1
      const result = engine.getCurrentLine(2)
      expect(result.line?.text).toBe('y')
    })
  })

  // --------------------------------------------------------------------------
  // 边界与异常
  // --------------------------------------------------------------------------

  describe('边界与异常', () => {
    it('NaN 时间不参与比较，命中最后一行（不抛错）', () => {
      engine.loadLines(SAMPLE_LINES)
      const result = engine.getCurrentLine(Number.NaN)
      // Math.max(0, NaN) 仍为 NaN；二分中 NaN 的所有 >= 比较均为 false，落到末尾
      expect(result.line?.text).toBe('[尾奏]')
      expect(result.nextLine).toBeNull()
    })

    it('Infinity 时间超出末尾时返回最后一行', () => {
      engine.loadLines(SAMPLE_LINES)
      const result = engine.getCurrentLine(Number.POSITIVE_INFINITY)
      expect(result.line?.text).toBe('[尾奏]')
      expect(result.nextLine).toBeNull()
    })

    it('clear 后可重新 loadLines 恢复正常', () => {
      engine.loadLines(SAMPLE_LINES)
      engine.clear()
      expect(engine.getCurrentLine(5.0).state).toBe('idle')
      engine.loadLines(SAMPLE_LINES)
      expect(engine.getCurrentLine(5.0).line?.text).toBe('第一句歌词在这里')
      expect(engine.getLineCount()).toBe(6)
    })

    it('纯文本兜底后重新加载标准 LRC 可恢复同步', () => {
      engine.loadFromLRC('garbage without any lrc tags')
      // 无时间戳 → plain 兜底，不是 error 态
      expect(engine.getError()).toBeNull()
      expect(engine.isPlain()).toBe(true)

      const lrc = '[00:01.000]恢复行'
      engine.loadFromLRC(lrc)
      expect(engine.getError()).toBeNull()
      expect(engine.isPlain()).toBe(false)
      expect(engine.getCurrentLine(1.0).line?.text).toBe('恢复行')
    })
  })

  // --------------------------------------------------------------------------
  // getLineProgress
  // --------------------------------------------------------------------------

  describe('getLineProgress', () => {
    beforeEach(() => {
      engine.loadLines(SAMPLE_LINES)
    })

    it('should return ~0 at start of line', () => {
      const progress = engine.getLineProgress(3.5)
      expect(progress).toBeCloseTo(0, 1)
    })

    it('should return ~1 at end of line (just before next)', () => {
      const progress = engine.getLineProgress(7.19)
      expect(progress).toBeGreaterThan(0.99)
    })

    it('should return 1 when no next line', () => {
      const progress = engine.getLineProgress(25.5)
      expect(progress).toBe(1)
    })

    it('idle 状态返回 1（无当前行）', () => {
      const fresh = new LyricSyncEngine()
      expect(fresh.getLineProgress(5.0)).toBe(1)
    })
  })

  // --------------------------------------------------------------------------
  // isActive
  // --------------------------------------------------------------------------

  describe('isActive', () => {
    beforeEach(() => {
      engine.loadLines(SAMPLE_LINES)
    })

    it('should be active during song playback', () => {
      expect(engine.isActive(5.0)).toBe(true)
    })

    it('should not be active before song starts', () => {
      expect(engine.isActive(0)).toBe(false)
    })

    it('should not be active after last lyric', () => {
      expect(engine.isActive(30.0)).toBe(false)
    })
  })

  // --------------------------------------------------------------------------
  // clear
  // --------------------------------------------------------------------------

  describe('clear', () => {
    it('should reset all state', () => {
      engine.loadLines(SAMPLE_LINES)
      expect(engine.getLineCount()).toBe(6)
      engine.clear()
      expect(engine.getLineCount()).toBe(0)
      expect(engine.getError()).toBeNull()
      expect(engine.getCurrentLine(5.0).state).toBe('idle')
    })
  })
})

