/**
 * 工具函数单元测试
 */

import { describe, it, expect, vi } from 'vitest'
import { formatDuration, generateId, debounce, deepClone, escapeHtml, clampNumber } from '@/utils/helpers'

describe('helpers', () => {
  describe('clampNumber（设置页审核 P2：治理数值钳位）', () => {
    it('区间内原样返回', () => {
      expect(clampNumber(50, 1, 3650)).toBe(50)
      expect(clampNumber(1, 1, 3650)).toBe(1)
      expect(clampNumber(3650, 1, 3650)).toBe(3650)
    })

    it('越界收敛到边界', () => {
      expect(clampNumber(99999, 1, 3650)).toBe(3650)
      expect(clampNumber(-5, 20, 2000, 20)).toBe(20)
    })

    it('非有限数值回落 fallback', () => {
      expect(clampNumber(NaN, 1, 3650, 1)).toBe(1)
      expect(clampNumber(parseInt('abc'), 20, 2000, 20)).toBe(20)
    })
  })

  describe('formatDuration', () => {
    it('should format seconds correctly', () => {
      expect(formatDuration(65)).toBe('1:05')
      expect(formatDuration(0)).toBe('0:00')
      expect(formatDuration(120)).toBe('2:00')
      expect(formatDuration(3661)).toBe('61:01')
    })

    it('should handle invalid input', () => {
      expect(formatDuration(NaN)).toBe('0:00')
      expect(formatDuration(-1)).toBe('-1:-1')
      expect(formatDuration(undefined as unknown as number)).toBe('0:00')
    })
  })

  describe('generateId', () => {
    it('should generate unique IDs', () => {
      const id1 = generateId()
      const id2 = generateId()
      expect(id1).not.toBe(id2)
      expect(id1).toMatch(/^[a-z0-9]+$/)
    })
  })

  describe('escapeHtml', () => {
    it('should escape HTML entities', () => {
      expect(escapeHtml('<script>alert(1)</script>')).toBe('&lt;script&gt;alert(1)&lt;/script&gt;')
      expect(escapeHtml('Hello & World')).toBe('Hello &amp; World')
    })
  })

  describe('debounce', () => {
    it('should debounce function calls', async () => {
      const fn = vi.fn()
      const debounced = debounce(fn, 100)
      debounced()
      debounced()
      debounced()
      await new Promise((r) => setTimeout(r, 150))
      expect(fn).toHaveBeenCalledTimes(1)
    })
  })

  describe('deepClone', () => {
    it('should deep clone objects', () => {
      const original = { a: 1, b: { c: [2, 3] } }
      const clone = deepClone(original)
      clone.b.c.push(4)
      expect(original.b.c).toEqual([2, 3])
      expect(clone).toEqual({ a: 1, b: { c: [2, 3, 4] } })
    })
  })
})
