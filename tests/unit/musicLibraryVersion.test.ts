/**
 * MusicLibrary 版本号（CAS）：单曲更新 / 批量删除 / 清空封面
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
    async bulkPut(items: any[]) {
      for (const item of items) this.rows.set(this.keyOf(item), item)
      return items.length
    }
    async bulkAdd(items: any[]) {
      for (const item of items) this.rows.set(this.keyOf(item), item)
      return items.length
    }
    async bulkGet(ids: string[]) {
      return ids.map((id) => this.rows.get(id))
    }
    async add(item: any) {
      this.rows.set(this.keyOf(item), item)
      return this.keyOf(item)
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
    async transaction(_mode: string, _tables: unknown, fn: () => Promise<unknown>) {
      return fn()
    }
  }
  return { default: MockDexie, Dexie: MockDexie }
})

import { MusicLibrary } from '@/services/MusicLibrary'
import { VersionConflictError } from '@/services/governance/versioning'
import type { Song } from '@/types'

function makeSong(id: string, overrides: Partial<Song> = {}): Song {
  return {
    id,
    path: `/music/${id}.mp3`,
    title: `Title ${id}`,
    artist: 'Artist',
    album: 'Album',
    duration: 100,
    addedAt: 1,
    updatedAt: 1,
    version: 1,
    ...overrides,
  }
}

describe('MusicLibrary 版本号（CAS）', () => {
  let library: MusicLibrary

  beforeEach(async () => {
    library = new MusicLibrary()
    await library.init()
  })

  it('updateSong 使用正确版本写入并 +1', async () => {
    await library.addSong(makeSong('a'))
    await library.updateSong('a', { title: '新标题' }, 1)
    const song = await library.getSongById('a')
    expect(song?.title).toBe('新标题')
    expect(song?.version).toBe(2)
  })

  it('updateSong 版本过期时抛冲突且不写入', async () => {
    await library.addSong(makeSong('a'))
    await library.updateSong('a', { title: '第一次' }, 1)
    await expect(library.updateSong('a', { title: '第二次' }, 1)).rejects.toBeInstanceOf(
      VersionConflictError,
    )
    expect((await library.getSongById('a'))?.title).toBe('第一次')
  })

  it('removeStaleSongs 提供版本快照时先全量校验再删除', async () => {
    await library.addSong(makeSong('a'))
    await library.addSong(makeSong('b', { version: 3 }))
    await expect(
      library.removeStaleSongsVersioned(['a', 'b'], new Map([['a', 1], ['b', 1]])),
    ).rejects.toBeInstanceOf(VersionConflictError)
    expect(await library.getCount()).toBe(2)

    const removed = await library.removeStaleSongsVersioned(['a'], new Map([['a', 1]]))
    expect(removed).toBe(1)
    expect(await library.getSongById('a')).toBeUndefined()
  })

  it('clearSongCovers 仅清空封面并推进版本，不影响歌曲本身', async () => {
    await library.addSong(makeSong('a', { cover: '/covers/a.jpg' }))
    const cleared = await library.clearSongCovers([{ songId: 'a', version: 1 }])
    expect(cleared).toBe(1)
    const song = await library.getSongById('a')
    expect(song?.cover).toBe('')
    expect(song?.title).toBe('Title a')
    expect(song?.version).toBe(2)
  })

  it('clearSongCovers 版本冲突时整批中止', async () => {
    await library.addSong(makeSong('a', { cover: '/covers/a.jpg' }))
    await expect(
      library.clearSongCovers([{ songId: 'a', version: 9 }]),
    ).rejects.toBeInstanceOf(VersionConflictError)
    expect((await library.getSongById('a'))?.cover).toBe('/covers/a.jpg')
  })
})
