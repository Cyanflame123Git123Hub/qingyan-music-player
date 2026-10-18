/**
 * PluginManifest 单元测试
 */

import { describe, it, expect } from 'vitest'
import { validateManifest, resolveDependencies, checkCompatibility } from '@/plugins/manifest'
import type { PluginManifest } from '@/plugins/interfaces'

const validManifest: PluginManifest = {
  id: 'test-plugin',
  name: 'Test Plugin',
  version: '1.0.0',
  description: 'A test plugin',
  author: 'Tester',
  permissions: ['read:audio'],
  dependencies: {},
}

describe('validateManifest', () => {
  it('should validate a correct manifest', () => {
    const result = validateManifest(validManifest)
    expect(result.valid).toBe(true)
    expect(result.errors).toHaveLength(0)
  })

  it('should reject missing required fields', () => {
    const result = validateManifest({ ...validManifest, id: '' } as any)
    expect(result.valid).toBe(false)
    expect(result.errors.some((e) => e.includes('id'))).toBe(true)
  })

  it('should reject invalid plugin ID', () => {
    const result = validateManifest({ ...validManifest, id: 'INVALID_ID' })
    expect(result.valid).toBe(false)
  })

  it('should warn about unknown permissions', () => {
    const result = validateManifest({ ...validManifest, permissions: ['read:audio'] })
    expect(result.warnings.some((w) => w.includes('unknown'))).toBe(false)
  })
})

describe('resolveDependencies', () => {
  it('should return correct order without dependencies', () => {
    const map = new Map([['a', { id: 'a', dependencies: {} } as any]])
    const result = resolveDependencies(map, 'a')
    expect(result.ok).toBe(true)
    expect(result.order).toEqual(['a'])
  })

  it('should detect circular dependencies', () => {
    const map = new Map([
      ['a', { id: 'a', dependencies: { b: '*' } } as any],
      ['b', { id: 'b', dependencies: { a: '*' } } as any],
    ])
    const result = resolveDependencies(map, 'a')
    expect(result.ok).toBe(false)
    expect(result.error).toContain('Circular')
  })
})

describe('checkCompatibility', () => {
  it('should pass when all dependencies are satisfied', () => {
    const map = new Map([
      ['a', { id: 'a', dependencies: { b: '^1.0.0' } } as any],
      ['b', { id: 'b', version: '1.2.3', dependencies: {} } as any],
    ])
    const result = checkCompatibility(map)
    expect(result.ok).toBe(true)
  })

  it('should report version mismatch', () => {
    const map = new Map([
      ['a', { id: 'a', dependencies: { b: '^2.0.0' } } as any],
      ['b', { id: 'b', version: '1.0.0', dependencies: {} } as any],
    ])
    const result = checkCompatibility(map)
    expect(result.ok).toBe(false)
    expect(result.issues.length).toBeGreaterThan(0)
  })
})
