/**
 * lyricQuoteAnalysis 单元测试
 *
 * 覆盖：金句打分挑选、制作人名单过滤、重复行去重、随机兜底（可注入 rng）与空歌词。
 */

import { describe, it, expect } from 'vitest'
import { analyzeQuoteLines } from '@/utils/lyricQuoteAnalysis'

describe('analyzeQuoteLines', () => {
  it('挑选情感/意象最强的句子，而不是固定取开头几行', () => {
    const lines = [
      { text: '作词：张三' },
      { text: '啦' },
      { text: '我在夜里想你，像风穿过回忆' },
      { text: '爱是心中不灭的光' },
      { text: '天空' },
    ]
    const r = analyzeQuoteLines(lines, 1)
    expect(r.random).toBe(false)
    expect(r.indexes).toHaveLength(1)
    // 2/3 两句均为高分句，取其一即可（同分按出现顺序，句子 2 修辞+人称更多）
    expect([2, 3]).toContain(r.indexes[0])
    expect(r.keywords.length).toBeGreaterThan(0)
    expect(r.summary).toMatch(/\d+ 句/)
  })

  it('过滤制作人名单行，不参与金句挑选', () => {
    const lines = [
      { text: '作曲 : 李四' },
      { text: 'OP：某某音乐' },
      { text: '编曲: 王五' },
      { text: '月亮照在回家的路上' },
    ]
    const r = analyzeQuoteLines(lines, 4)
    expect(r.indexes).toEqual([3])
    expect(r.random).toBe(false)
  })

  it('相同句子只保留一次，且索引升序（保持歌词顺序）', () => {
    const lines = [
      { text: '晚安' },
      { text: '风吹过无人的街道' },
      { text: '风吹过无人的街道' },
      { text: '梦里有光' },
    ]
    const r = analyzeQuoteLines(lines, 4)
    expect(r.indexes).toEqual([0, 1, 3])
  })

  it('没有任何可分析句子时随机选取，而非固定前几行', () => {
    // 全部为单字语气词：无法打分，进入随机兜底池
    const lines = [{ text: '啊' }, { text: '嗯' }, { text: '哦' }, { text: '呀' }, { text: '哎' }]
    const first = analyzeQuoteLines(lines, 2, () => 0)
    const last = analyzeQuoteLines(lines, 2, () => 0.9999)
    expect(first.random).toBe(true)
    expect(last.random).toBe(true)
    expect(first.indexes).toHaveLength(2)
    expect(last.indexes).toHaveLength(2)
    // 不同随机源得到不同组合（证明不是固定取开头两句）
    expect(first.indexes).not.toEqual(last.indexes)
    expect(first.summary).toContain('随机')
  })

  it('超长念白行不参与打分，但可作为随机兜底内容', () => {
    const longLine = '这是一段没有停顿的超长念白用来测试长度过滤逻辑是否生效'
    const lines = [{ text: longLine + longLine }, { text: longLine + longLine + '第二句' }]
    const r = analyzeQuoteLines(lines, 4, () => 0)
    expect(r.random).toBe(true)
    expect(r.indexes).toEqual([0, 1])
  })

  it('空歌词返回空索引，不做随机', () => {
    expect(analyzeQuoteLines([])).toEqual({
      indexes: [],
      random: false,
      summary: '暂无可分析的歌词',
      keywords: [],
    })
    expect(analyzeQuoteLines([{ text: '   ' }, { text: '...' }]).indexes).toEqual([])
  })

  it('纯分析结果为确定性（同输入同输出）', () => {
    const lines = [
      { text: '星光落在你肩上' },
      { text: '我们说好不散场' },
      { text: '风把夏天吹远' },
    ]
    expect(analyzeQuoteLines(lines, 2).indexes).toEqual(analyzeQuoteLines(lines, 2).indexes)
  })
})
