/**
 * PlaylistService 版本号（CAS）与治理专用方法
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('dexie', () => {
  class MockTable {
    rows = new Map<string, any>()
    constructor(public pk = 'id') {}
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
      const key = this.keyOf(item)
      if (this.rows.has(key)) throw new Error('duplicate key')
      this.rows.set(key, item)
      return key
    }
    async delete(id: string) {
      return this.rows.delete(id) ? 1 : 0
    }
    async update(id: string, changes: any) {
      const current = this.rows.get(id)
      if (!current) return 0
      this.rows.set(id, { ...current, ...changes })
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
      const sorted = [...this.rows.values()].sort((a, b) => (a[field] < b[field] ? -1 : a[field] > b[field] ? 1 : 0))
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

import { PlaylistService } from '@/services/PlaylistService'
import { VersionConflictError } from '@/services/governance/versioning'

describe('PlaylistService 版本号（CAS）', () => {
  let service: PlaylistService

  beforeEach(async () => {
    service = new PlaylistService()
    await service.init()
  })

  it('create 写入 version=1', async () => {
    const playlist = await service.create('歌单', ['s1'])
    expect(playlist.version).toBe(1)
    expect((await service.getById(playlist.id))?.version).toBe(1)
  })

  it('携带正确 expectedVersion 时写入并使版本 +1', async () => {
    const playlist = await service.create('歌单', ['s1'])
    const updated = await service.addSong(playlist.id, 's2', 1)
    expect(updated?.version).toBe(2)
    expect(updated?.songIds).toEqual(['s1', 's2'])
    const stored = await service.getById(playlist.id)
    expect(stored?.version).toBe(2)
    expect(stored?.songIds).toEqual(['s1', 's2'])
  })

  it('版本过期时抛 VersionConflictError 且不写入', async () => {
    const playlist = await service.create('歌单', ['s1'])
    await service.addSong(playlist.id, 's2', 1)
    await expect(service.addSong(playlist.id, 's3', 1)).rejects.toBeInstanceOf(
      VersionConflictError,
    )
    expect((await service.getById(playlist.id))?.songIds).toEqual(['s1', 's2'])
  })

  it('removeSongIds 批量移除失效引用并保持 CAS', async () => {
    const playlist = await service.create('歌单', ['s1', 's2', 's3'])
    const updated = await service.removeSongIds(playlist.id, ['s1', 's3'], 1)
    expect(updated?.songIds).toEqual(['s2'])
    expect(updated?.version).toBe(2)
  })

  it('updateName 同样走 CAS', async () => {
    const playlist = await service.create('旧名')
    await service.updateName(playlist.id, '新名', 1)
    expect((await service.getById(playlist.id))?.name).toBe('新名')
    await expect(service.updateName(playlist.id, '再改', 1)).rejects.toBeInstanceOf(
      VersionConflictError,
    )
  })

  it('updateRule 走 CAS：正确版本递增，过期版本抛 VersionConflictError 且不覆盖规则', async () => {
    const playlist = await service.createSmart('智能', { filter: { genre: 'pop' } })
    const updated = await service.updateRule(playlist.id, { filter: { genre: 'rock' } }, 1)
    expect(updated?.version).toBe(2)
    expect(updated?.rule?.filter.genre).toBe('rock')
    await expect(
      service.updateRule(playlist.id, { filter: { genre: 'jazz' } }, 1),
    ).rejects.toBeInstanceOf(VersionConflictError)
    expect((await service.getById(playlist.id))?.rule?.filter.genre).toBe('rock')
  })

  it('智能歌单歌曲写入守卫不触发版本冲突 / 版本漂移', async () => {
    const playlist = await service.createSmart('智能', { filter: {} })
    const updated = await service.addSong(playlist.id, 's1', 1)
    expect(updated?.version).toBe(1)
    expect(updated?.songIds).toEqual([])
  })

  it('restore 以快照完整对象覆盖，保留快照版本号', async () => {
    const playlist = await service.create('歌单', ['s1'])
    const before = { ...playlist, songIds: ['s1', 's2'], version: 5, updatedAt: 123 }
    await service.restore([before])
    const stored = await service.getById(playlist.id)
    expect(stored?.songIds).toEqual(['s1', 's2'])
    expect(stored?.version).toBe(5)
  })
})
