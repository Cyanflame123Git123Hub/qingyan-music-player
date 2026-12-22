/**
 * PlaylistService - 歌单数据服务
 *
 * 使用 IndexedDB (Dexie) 持久化存储歌单数据，提供完整 CRUD。
 *
 * 并发控制：
 * - 每个歌单携带 version，所有写操作都接受 expectedVersion；
 * - 读-比较-写经 entityMutex 串行化（同进程内无交错窗口）；
 * - 版本不匹配抛 VersionConflictError，由 store 重读后重试 / 提示，
 *   从机制上避免多端 / 多操作并发造成丢更新。
 */

import Dexie, { type Table } from 'dexie'
import type { Playlist, SmartRule } from '@/types/playlist'
import { assertEntityVersion, entityMutex, entityVersion } from '@/services/governance/versioning'

// ============================================================================
// Database Schema
// ============================================================================

class PlaylistDatabase extends Dexie {
  playlists!: Table<Playlist, string>

  constructor() {
    super('QingyanPlaylistDB')
    this.version(1).stores({
      playlists: '&id, name, createdAt, updatedAt, songCount',
    })
  }
}

// ============================================================================
// Service
// ============================================================================

export class PlaylistService {
  private db: PlaylistDatabase

  constructor() {
    this.db = new PlaylistDatabase()
  }

  async init(): Promise<void> {
    await this.db.open()
  }

  // ── 查询 ──────────────────────────────────────────────────────────────────

  async getAll(sortBy?: 'name' | 'createdAt' | 'songCount'): Promise<Playlist[]> {
    if (sortBy === 'name') return this.db.playlists.orderBy('name').toArray()
    if (sortBy === 'songCount') {
      const all = await this.db.playlists.toArray()
      return all.sort((a, b) => b.songIds.length - a.songIds.length)
    }
    return this.db.playlists.orderBy('createdAt').reverse().toArray()
  }

  async getById(id: string): Promise<Playlist | undefined> {
    return this.db.playlists.get(id)
  }

  async searchByName(query: string): Promise<Playlist[]> {
    const q = query.toLowerCase()
    return this.db.playlists.filter((p) => p.name.toLowerCase().includes(q)).toArray()
  }

  // ── 创建 ──────────────────────────────────────────────────────────────────

  async create(name: string, initialSongIds: string[] = []): Promise<Playlist> {
    const now = Date.now()
    const playlist: Playlist = {
      id: 'pl_' + now + '_' + Math.random().toString(36).slice(2, 6),
      name,
      songIds: [...initialSongIds],
      createdAt: now,
      updatedAt: now,
      version: 1,
    }
    await this.db.playlists.add(playlist)
    return playlist
  }

  /**
   * 创建智能歌单（动态视图）：存 rule，songIds 恒为空（内容由派生）。
   * 手动/智能同表存储，旧数据无 rule 字段自动归为手动歌单（零迁移）。
   */
  async createSmart(name: string, rule: SmartRule): Promise<Playlist> {
    const now = Date.now()
    const playlist: Playlist = {
      id: 'pl_' + now + '_' + Math.random().toString(36).slice(2, 6),
      name,
      songIds: [],
      createdAt: now,
      updatedAt: now,
      version: 1,
      rule,
    }
    await this.db.playlists.add(playlist)
    return playlist
  }

  /**
   * 串行化的 CAS 读改写。
   * @returns 更新后的歌单；歌单不存在返回 undefined
   * @throws VersionConflictError 版本不匹配
   */
  private mutate(
    id: string,
    expectedVersion: number | undefined,
    mutator: (current: Playlist, version: number) => Playlist,
  ): Promise<Playlist | undefined> {
    return entityMutex.run(`playlist:${id}`, async () => {
      await this.init()
      const current = await this.db.playlists.get(id)
      if (!current) return undefined
      const actual = entityVersion(current)
      assertEntityVersion('playlist', id, expectedVersion, actual)
      const next = mutator(current, actual + 1)
      await this.db.playlists.update(id, {
        name: next.name,
        songIds: next.songIds,
        updatedAt: next.updatedAt,
        version: next.version,
      })
      return next
    })
  }

  // ── 更新 ──────────────────────────────────────────────────────────────────

  async updateName(
    id: string,
    name: string,
    expectedVersion?: number,
  ): Promise<Playlist | undefined> {
    return this.mutate(id, expectedVersion, (current, version) => ({
      ...current,
      name,
      updatedAt: Date.now(),
      version,
    }))
  }

  async updateSongList(
    id: string,
    songIds: string[],
    expectedVersion?: number,
  ): Promise<Playlist | undefined> {
    return this.mutate(id, expectedVersion, (current, version) => ({
      ...current,
      songIds: [...songIds],
      updatedAt: Date.now(),
      version,
    }))
  }

  async addSong(
    id: string,
    songId: string,
    expectedVersion?: number,
  ): Promise<Playlist | undefined> {
    return this.mutate(id, expectedVersion, (current, version) => ({
      ...current,
      songIds: current.songIds.includes(songId)
        ? current.songIds
        : [...current.songIds, songId],
      updatedAt: Date.now(),
      version,
    }))
  }

  async removeSong(
    id: string,
    songId: string,
    expectedVersion?: number,
  ): Promise<Playlist | undefined> {
    return this.mutate(id, expectedVersion, (current, version) => ({
      ...current,
      songIds: current.songIds.filter((sid) => sid !== songId),
      updatedAt: Date.now(),
      version,
    }))
  }

  /**
   * 批量移除失效歌曲引用（数据治理清理入口）。
   * 与 removeSong 的区别：一次过滤多个 id，仍走 CAS。
   */
  async removeSongIds(
    id: string,
    songIds: string[],
    expectedVersion?: number,
  ): Promise<Playlist | undefined> {
    const removeSet = new Set(songIds)
    return this.mutate(id, expectedVersion, (current, version) => ({
      ...current,
      songIds: current.songIds.filter((sid) => !removeSet.has(sid)),
      updatedAt: Date.now(),
      version,
    }))
  }

  async moveSong(
    id: string,
    songId: string,
    toIndex: number,
    expectedVersion?: number,
  ): Promise<Playlist | undefined> {
    return this.mutate(id, expectedVersion, (current, version) => {
      const newIds = [...current.songIds]
      const fromIndex = newIds.indexOf(songId)
      if (fromIndex === -1) {
        return { ...current, updatedAt: Date.now(), version }
      }
      newIds.splice(fromIndex, 1)
      newIds.splice(Math.min(Math.max(0, toIndex), newIds.length), 0, songId)
      return { ...current, songIds: newIds, updatedAt: Date.now(), version }
    })
  }

  // ── 删除 ──────────────────────────────────────────────────────────────────

  /**
   * 删除歌单（可选 CAS）：expectedVersion 提供时先校验版本，
   * 避免删除一个已被其他操作修改过的歌单。
   */
  async delete(id: string, expectedVersion?: number): Promise<void> {
    await entityMutex.run(`playlist:${id}`, async () => {
      await this.init()
      const current = await this.db.playlists.get(id)
      if (!current) return
      assertEntityVersion('playlist', id, expectedVersion, entityVersion(current))
      await this.db.playlists.delete(id)
    })
  }

  /**
   * 恢复歌单（清理回滚入口）：以快照中的完整对象覆盖写回，保留原 version。
   * 使用独立锁避免与正在进行的编辑交错。
   */
  async restore(playlists: Playlist[]): Promise<void> {
    if (playlists.length === 0) return
    await this.init()
    for (const playlist of playlists) {
      await entityMutex.run(`playlist:${playlist.id}`, async () => {
        await this.db.playlists.put(playlist)
      })
    }
  }

  /**
   * 备份导入：只补齐本地缺失的歌单，已存在的保留本地版本（本地编辑优先）。
   * 返回新增数量。
   */
  async importMissing(playlists: Playlist[]): Promise<number> {
    if (playlists.length === 0) return 0
    await this.init()
    const existing = await this.db.playlists.bulkGet(playlists.map((p) => p.id))
    let added = 0
    for (let i = 0; i < playlists.length; i++) {
      if (existing[i]) continue
      await this.db.playlists.add(playlists[i])
      added++
    }
    return added
  }

  // ── 元数据 ────────────────────────────────────────────────────────────────

  async getCount(): Promise<number> {
    return this.db.playlists.count()
  }

  async clear(): Promise<void> {
    await this.db.playlists.clear()
  }
}

// ============================================================================
// 单例
// ============================================================================

let _service: PlaylistService | null = null

export function getPlaylistService(): PlaylistService {
  if (!_service) _service = new PlaylistService()
  return _service
}

export default PlaylistService
