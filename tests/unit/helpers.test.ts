/**
 * 工具函数单元测试
 */

import { describe, it, expect, vi } from 'vitest'
import { formatDuration, generateId, debounce, deepClone, escapeHtml } from '@/utils/helpers'

describe('helpers', () => {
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
      expect(formatDuration(undefined as any)).toBe('0:00')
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
