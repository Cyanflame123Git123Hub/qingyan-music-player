/**
 * mpv 时长探测缓存测试
 *
 * 覆盖：path+mtime 键控命中/失配、磁盘持久化与重启加载、损坏 JSON 回落、
 * 容量淘汰、stat 失败不缓存、非法时长不入库。
 */

import { describe, it, expect } from 'vitest'
import {
  MpvDurationCache,
  durationCacheKey,
  DURATION_CACHE_VERSION,
} from '@main/mpv/duration-cache'

function makeDeps(overrides: {
  files?: Map<string, string>
  mtimes?: Map<string, number>
  maxEntries?: number
} = {}) {
  const files = overrides.files ?? new Map<string, string>()
  const mtimes = overrides.mtimes ?? new Map<string, number>()
  const writes: Array<{ path: string; data: string }> = []
  const deps = {
    readFile: async (p: string) => {
      if (!files.has(p)) throw new Error('ENOENT')
      return files.get(p)!
    },
    writeFile: async (p: string, data: string) => {
      writes.push({ path: p, data })
      files.set(p, data)
    },
    statMtime: async (p: string) => mtimes.get(p) ?? null,
    ...(overrides.maxEntries ? { maxEntries: overrides.maxEntries } : {}),
  }
  return { deps, files, mtimes, writes }
}

describe('MpvDurationCache', () => {
  it('命中：同路径同 mtime 直接返回时长，未列入 misses', async () => {
    const { deps, mtimes } = makeDeps()
    mtimes.set('/music/a.wma', 1000.5)
    const cache = new MpvDurationCache('/data/cache.json', deps)
    cache.store('/music/a.wma', 1000.5, 210.5)
    const { hits, misses } = await cache.lookup(['/music/a.wma'])
    expect(hits).toEqual({ '/music/a.wma': 210.5 })
    expect(misses).toEqual([])
  })

  it('mtime 变化后键失配，按未命中重探', async () => {
    const { deps, mtimes } = makeDeps()
    const cache = new MpvDurationCache('/data/cache.json', deps)
    cache.store('/music/a.wma', 1000, 210.5)
    mtimes.set('/music/a.wma', 2000)
    const { hits, misses } = await cache.lookup(['/music/a.wma'])
    expect(hits).toEqual({})
    expect(misses).toEqual([{ path: '/music/a.wma', mtimeMs: 2000 }])
  })

  it('mtime 未知（stat 失败）按未命中返回，store 不写缓存', async () => {
    const { deps } = makeDeps()
    const cache = new MpvDurationCache('/data/cache.json', deps)
    cache.store('/music/missing.wma', null, 100)
    expect(cache.size()).toBe(0)
    const { hits, misses } = await cache.lookup(['/music/missing.wma'])
    expect(hits).toEqual({})
    expect(misses).toEqual([{ path: '/music/missing.wma', mtimeMs: null }])
  })

  it('flush 持久化后，新实例（模拟重启）能加载命中', async () => {
    const { deps, files, mtimes } = makeDeps()
    mtimes.set('/music/a.wma', 111.25)
    mtimes.set('/music/b.ape', 222.5)
    const first = new MpvDurationCache('/data/cache.json', deps)
    first.store('/music/a.wma', 111.25, 95.5)
    first.store('/music/b.ape', 222.5, 180.25)
    await first.flush()
    expect(files.has('/data/cache.json')).toBe(true)
    const second = new MpvDurationCache('/data/cache.json', deps)
    const { hits } = await second.lookup(['/music/a.wma', '/music/b.ape'])
    expect(hits).toEqual({ '/music/a.wma': 95.5, '/music/b.ape': 180.25 })
  })

  it('损坏 JSON / 版本不匹配回落空缓存', async () => {
    const { deps, files } = makeDeps()
    files.set('/data/cache.json', '{not-json!!!')
    const broken = new MpvDurationCache('/data/cache.json', deps)
    expect(await broken.lookup(['/music/a.wma'])).toMatchObject({ hits: {} })

    files.set('/data/cache.json', JSON.stringify({ version: 999, entries: { '/music/a.wma|1': 5 } }))
    const wrongVersion = new MpvDurationCache('/data/cache.json', deps)
    const { hits } = await wrongVersion.lookup(['/music/a.wma'])
    expect(hits).toEqual({})
    expect(wrongVersion.size()).toBe(0)
  })

  it('超出容量上限淘汰最早写入条目', async () => {
    const { deps, mtimes } = makeDeps({ maxEntries: 100 })
    const cache = new MpvDurationCache('/data/cache.json', deps)
    for (let i = 0; i < 103; i++) mtimes.set(`/music/t${i}.wma`, 100)
    for (let i = 0; i < 103; i++) cache.store(`/music/t${i}.wma`, 100, i + 1)
    expect(cache.size()).toBe(100)
    // 最早三条（t0/t1/t2）被淘汰，其余保留
    expect(await cache.lookup(['/music/t0.wma'])).toMatchObject({ hits: {} })
    expect(await cache.lookup(['/music/t1.wma'])).toMatchObject({ hits: {} })
    expect(await cache.lookup(['/music/t2.wma'])).toMatchObject({ hits: {} })
    const { hits } = await cache.lookup(['/music/t3.wma', '/music/t50.wma', '/music/t102.wma'])
    expect(hits).toEqual({ '/music/t3.wma': 4, '/music/t50.wma': 51, '/music/t102.wma': 103 })
  })

  it('非法时长（0 / 负数 / NaN）不入库', () => {
    const { deps } = makeDeps()
    const cache = new MpvDurationCache('/data/cache.json', deps)
    cache.store('/music/a.wma', 100, 0)
    cache.store('/music/b.wma', 100, -3)
    cache.store('/music/c.wma', 100, Number.NaN)
    expect(cache.size()).toBe(0)
  })

  it('flush 写盘失败静默忽略，内存缓存仍可查询', async () => {
    const deps = {
      readFile: async () => {
        throw new Error('ENOENT')
      },
      writeFile: async () => {
        throw new Error('EACCES')
      },
      statMtime: async (p: string) => (p === '/music/a.wma' ? 100 : null),
    }
    const cache = new MpvDurationCache('/data/cache.json', deps)
    cache.store('/music/a.wma', 100, 42)
    await expect(cache.flush()).resolves.toBeUndefined()
    const { hits } = await cache.lookup(['/music/a.wma'])
    expect(hits).toEqual({ '/music/a.wma': 42 })
  })

  it('缓存键对 mtime 取整，浮点尾部差异不造成假失配', () => {
    // 真实场景：stat.mtimeMs 的浮点尾部噪声（1000.0001 vs 1000.0002）映射到同一键
    expect(durationCacheKey('/m/a.wma', 1000.0001)).toBe(durationCacheKey('/m/a.wma', 1000.0002))
    expect(durationCacheKey('/m/a.wma', 1000)).not.toBe(durationCacheKey('/m/b.wma', 1000))
    expect(durationCacheKey('/m/a.wma', 1000)).not.toBe(durationCacheKey('/m/a.wma', 2000))
    expect(DURATION_CACHE_VERSION).toBe(1)
  })
})
