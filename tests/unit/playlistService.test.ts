/**
 * PlaylistService 单元测试
 *
 * 通过轻量 mock dexie 模块（内存 Map 模拟 Table）测试全部 CRUD 逻辑，
 * 不引入任何新依赖，也不依赖真实 IndexedDB。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('dexie', () => {
  /** 内存版 Table */
  class MockTable {
    rows = new Map<string, any>()
    pk: string
    constructor(pk = 'id') {
      this.pk = pk
    }
    private keyOf(item: any): string {
      return String(item[this.pk])
    }
    async toArray() {
      return [...this.rows.values()]
    }
    async get(id: string) {
      return this.rows.get(id)
    }
    async put(item: any) {
      this.rows.set(this.keyOf(item), item)
      return this.keyOf(item)
    }
    async add(item: any) {
      const k = this.keyOf(item)
      if (this.rows.has(k)) throw new Error('duplicate key')
      this.rows.set(k, item)
      return k
    }
    async delete(id: string) {
      return this.rows.delete(id) ? 1 : 0
    }
    async update(id: string, changes: any) {
      const cur = this.rows.get(id)
      if (!cur) return 0
      this.rows.set(id, { ...cur, ...changes })
      return 1
    }
    async clear() {
      this.rows.clear()
    }
    async count() {
      return this.rows.size
    }
    filter(fn: (row: any) => boolean) {
      return { toArray: async () => [...this.rows.values()].filter(fn) }
    }
    orderBy(field: string) {
      const sorted = [...this.rows.values()].sort((a, b) => {
        const av = a[field]
        const bv = b[field]
        return av < bv ? -1 : av > bv ? 1 : 0
      })
      return {
        toArray: async () => sorted,
        reverse: () => ({ toArray: async () => [...sorted].reverse() }),
      }
    }
  }

  class MockDexie {
    version() {
      return {
        stores: (schema: Record<string, string>) => {
          for (const [name, def] of Object.entries(schema)) {
            const pk = def.split(',')[0].trim().replace(/^[&*]/, '')
            ;(this as any)[name] = new MockTable(pk)
          }
          return this
        },
      }
    }
    async open() {
      return this
    }
    close() {}
  }

  return { default: MockDexie, Dexie: MockDexie }
})

import { PlaylistService, getPlaylistService } from '@/services/PlaylistService'

describe('PlaylistService', () => {
  let service: PlaylistService

  beforeEach(async () => {
    // 用假时钟保证 createdAt 可预测、排序稳定
    vi.useFakeTimers()
    service = new PlaylistService()
    await service.init()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  describe('create / getById', () => {
    it('create 生成带 id/时间戳的完整歌单，并复制初始歌曲', async () => {
      const initial = ['s1', 's2']
      const pl = await service.create('我的歌单', initial)
      expect(pl.id).toMatch(/^pl_/)
      expect(pl.name).toBe('我的歌单')
      expect(pl.songIds).toEqual(['s1', 's2'])
      expect(pl.createdAt).toBe(pl.updatedAt)
      // 应复制而非引用传入数组
      initial.push('s3')
      expect(pl.songIds).toEqual(['s1', 's2'])

      const fetched = await service.getById(pl.id)
      expect(fetched?.name).toBe('我的歌单')
    })

    it('getById 对不存在的 id 返回 undefined', async () => {
      expect(await service.getById('nope')).toBeUndefined()
    })
  })

  describe('getAll 排序', () => {
    it('默认按 createdAt 倒序返回', async () => {
      vi.setSystemTime(1000)
      await service.create('Alpha')
      vi.setSystemTime(2000)
      await service.create('Beta')
      const list = await service.getAll()
      expect(list.map((p) => p.name)).toEqual(['Beta', 'Alpha'])
    })

    it('按 name 升序返回', async () => {
      vi.setSystemTime(1000)
      await service.create('Beta')
      vi.setSystemTime(2000)
      await service.create('Alpha')
      const list = await service.getAll('name')
      expect(list.map((p) => p.name)).toEqual(['Alpha', 'Beta'])
    })

    it('按 songCount（songIds 数量）降序返回', async () => {
      vi.setSystemTime(1000)
      await service.create('Few', ['s1'])
      vi.setSystemTime(2000)
      await service.create('Many', ['s1', 's2', 's3'])
      const list = await service.getAll('songCount')
      expect(list.map((p) => p.name)).toEqual(['Many', 'Few'])
    })
  })

  describe('searchByName', () => {
    it('大小写不敏感的子串匹配', async () => {
      await service.create('Road Trip')
      await service.create('Workout')
      await service.create('My ROAD mix')
      const found = await service.searchByName('road')
      expect(found.map((p) => p.name).sort()).toEqual(['My ROAD mix', 'Road Trip'])
    })
  })

  describe('update / 歌曲增删', () => {
    it('updateName 更新名称与 updatedAt', async () => {
      vi.setSystemTime(1000)
      const pl = await service.create('原名')
      vi.setSystemTime(3000)
      await service.updateName(pl.id, '新名')
      const updated = await service.getById(pl.id)
      expect(updated?.name).toBe('新名')
      expect(updated?.updatedAt).toBe(3000)
    })

    it('updateSongList 整体替换歌曲列表', async () => {
      const pl = await service.create('列表', ['s1'])
      await service.updateSongList(pl.id, ['s2', 's3'])
      expect((await service.getById(pl.id))?.songIds).toEqual(['s2', 's3'])
    })

    it('addSong 追加歌曲并去重', async () => {
      const pl = await service.create('列表', ['s1'])
      await service.addSong(pl.id, 's2')
      await service.addSong(pl.id, 's1') // 重复，不应再次加入
      expect((await service.getById(pl.id))?.songIds).toEqual(['s1', 's2'])
    })

    it('addSong 对不存在的歌单静默返回', async () => {
      await expect(service.addSong('missing', 's1')).resolves.toBeUndefined()
    })

    it('removeSong 移除指定歌曲', async () => {
      const pl = await service.create('列表', ['s1', 's2', 's3'])
      await service.removeSong(pl.id, 's2')
      expect((await service.getById(pl.id))?.songIds).toEqual(['s1', 's3'])
    })

    it('moveSong 调整歌曲顺序', async () => {
      const pl = await service.create('列表', ['s1', 's2', 's3'])
      await service.moveSong(pl.id, 's1', 2)
      expect((await service.getById(pl.id))?.songIds).toEqual(['s2', 's3', 's1'])
    })

    it('moveSong 对不在列表中的歌曲不改动', async () => {
      const pl = await service.create('列表', ['s1', 's2'])
      await service.moveSong(pl.id, 'sX', 0)
      expect((await service.getById(pl.id))?.songIds).toEqual(['s1', 's2'])
    })

    it('moveSong 负值 toIndex 被钳制到 0', async () => {
      const pl = await service.create('列表', ['s1', 's2', 's3'])
      await service.moveSong(pl.id, 's3', -5)
      // 从索引 2 移除后 splice(0) → 移到最前
      expect((await service.getById(pl.id))?.songIds).toEqual(['s3', 's1', 's2'])
    })

    it('moveSong 超大 toIndex 被钳制到末尾', async () => {
      const pl = await service.create('列表', ['s1', 's2', 's3'])
      await service.moveSong(pl.id, 's1', 999)
      expect((await service.getById(pl.id))?.songIds).toEqual(['s2', 's3', 's1'])
    })

    it('moveSong 对不存在的歌单静默返回', async () => {
      await expect(service.moveSong('missing', 's1', 0)).resolves.toBeUndefined()
    })
  })

  describe('delete / count / clear', () => {
    it('delete 删除歌单', async () => {
      const pl = await service.create('待删')
      await service.delete(pl.id)
      expect(await service.getById(pl.id)).toBeUndefined()
      expect(await service.getCount()).toBe(0)
    })

    it('getCount 统计歌单数量', async () => {
      vi.setSystemTime(1000)
      await service.create('A')
      vi.setSystemTime(2000)
      await service.create('B')
      expect(await service.getCount()).toBe(2)
    })

    it('clear 清空所有歌单', async () => {
      await service.create('A')
      await service.create('B')
      await service.clear()
      expect(await service.getCount()).toBe(0)
      expect(await service.getAll()).toEqual([])
    })
  })

  describe('getPlaylistService 单例', () => {
    it('多次调用返回同一实例', () => {
      expect(getPlaylistService()).toBe(getPlaylistService())
    })
  })
})