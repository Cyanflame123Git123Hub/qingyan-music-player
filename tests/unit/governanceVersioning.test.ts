/**
 * 版本号并发控制：版本读取 / CAS 校验 / 按实体串行化
 */

import { describe, it, expect } from 'vitest'
import {
  KeyedMutex,
  VersionConflictError,
  assertEntityVersion,
  entityVersion,
} from '@/services/governance/versioning'

describe('versioning', () => {
  it('entityVersion：缺失 / 非法值按 v1 处理', () => {
    expect(entityVersion({ version: 3 })).toBe(3)
    expect(entityVersion({ version: 3.9 })).toBe(3)
    expect(entityVersion({})).toBe(1)
    expect(entityVersion({ version: 0 })).toBe(1)
    expect(entityVersion({ version: -2 })).toBe(1)
    expect(entityVersion({ version: Number.NaN })).toBe(1)
    expect(entityVersion(null)).toBe(1)
  })

  it('expected 为 undefined 时兼容旧调用，不做校验', () => {
    expect(() => assertEntityVersion('song', 's1', undefined, 7)).not.toThrow()
  })

  it('版本一致时通过，不一致抛 VersionConflictError（含期望/实际）', () => {
    expect(() => assertEntityVersion('playlist', 'p1', 3, 3)).not.toThrow()
    try {
      assertEntityVersion('playlist', 'p1', 3, 4)
      throw new Error('应当抛出版本冲突')
    } catch (error) {
      expect(error).toBeInstanceOf(VersionConflictError)
      const conflict = error as VersionConflictError
      expect(conflict.entity).toBe('playlist')
      expect(conflict.entityId).toBe('p1')
      expect(conflict.expected).toBe(3)
      expect(conflict.actual).toBe(4)
      expect(conflict.code).toBe('VERSION_CONFLICT')
      expect(conflict.message).toContain('v3')
      expect(conflict.message).toContain('v4')
    }
  })

  it('KeyedMutex 按 key 串行化：同一 key 不并发', async () => {
    const mutex = new KeyedMutex()
    const events: string[] = []
    let active = 0
    let maxActive = 0

    const task = (name: string) => async () => {
      active++
      maxActive = Math.max(maxActive, active)
      events.push(`start:${name}`)
      await new Promise((resolve) => setTimeout(resolve, 5))
      events.push(`end:${name}`)
      active--
    }

    await Promise.all([
      mutex.run('a', task('a1')),
      mutex.run('a', task('a2')),
      mutex.run('b', task('b1')),
    ])
    expect(maxActive).toBeLessThanOrEqual(2)
    expect(events.indexOf('end:a1')).toBeLessThan(events.indexOf('start:a2'))
    expect(events).toHaveLength(6)
  })

  it('KeyedMutex 中任务抛错不会阻塞后续同 key 任务', async () => {
    const mutex = new KeyedMutex()
    await expect(
      mutex.run('x', async () => {
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')
    await expect(mutex.run('x', async () => 'ok')).resolves.toBe('ok')
  })
})
