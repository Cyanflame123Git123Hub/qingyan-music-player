/**
 * PlaylistService - 歌单数据服务
 *
 * 使用 IndexedDB (Dexie) 持久化存储歌单数据
 * 提供完整的 CRUD 操作
 */

import Dexie, { type Table } from 'dexie'
import type { Playlist } from '@/types/playlist'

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
    }
    await this.db.playlists.add(playlist)
    return playlist
  }

  // ── 更新 ──────────────────────────────────────────────────────────────────

  async updateName(id: string, name: string): Promise<void> {
    await this.db.playlists.update(id, { name, updatedAt: Date.now() })
  }

  async updateSongList(id: string, songIds: string[]): Promise<void> {
    await this.db.playlists.update(id, { songIds, updatedAt: Date.now() })
  }

  async addSong(id: string, songId: string): Promise<void> {
    const playlist = await this.db.playlists.get(id)
    if (!playlist) return
    const newIds = playlist.songIds.includes(songId) ? playlist.songIds : [...playlist.songIds, songId]
    await this.db.playlists.update(id, { songIds: newIds, updatedAt: Date.now() })
  }

  async removeSong(id: string, songId: string): Promise<void> {
    const playlist = await this.db.playlists.get(id)
    if (!playlist) return
    await this.db.playlists.update(id, { songIds: playlist.songIds.filter((sid) => sid !== songId), updatedAt: Date.now() })
  }

  async moveSong(id: string, songId: string, toIndex: number): Promise<void> {
    const playlist = await this.db.playlists.get(id)
    if (!playlist) return
    const newIds = [...playlist.songIds]
    const fromIndex = newIds.indexOf(songId)
    if (fromIndex === -1) return
    newIds.splice(fromIndex, 1)
    newIds.splice(Math.min(toIndex, newIds.length), 0, songId)
    await this.db.playlists.update(id, { songIds: newIds, updatedAt: Date.now() })
  }

  // ── 删除 ──────────────────────────────────────────────────────────────────

  async delete(id: string): Promise<void> {
    await this.db.playlists.delete(id)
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
