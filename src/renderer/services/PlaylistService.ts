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
import { isSmartPlaylist, type Playlist, type SmartRule } from '@/types/playlist'
import { assertEntityVersion, entityMutex, entityVersion } from '@/services/governance/versioning'
import { sanitizeSmartRule } from '@/utils/smartRule'

/** 歌单名称 / 规则 / 手动-智能边界校验失败（消息可直接展示给用户） */
export class PlaylistValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PlaylistValidationError'
  }
}

/** 歌单名称上限（字符） */
export const PLAYLIST_NAME_MAX_LENGTH = 60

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

  /**
   * 校验并返回规范化后的歌单名称：
   * - 非空、长度 ≤ 60
   * - 不与已有歌单重名（去空白 + 大小写不敏感；excludeId 用于重命名自身）
   */
  private async assertValidName(rawName: string, excludeId?: string): Promise<string> {
    const name = typeof rawName === 'string' ? rawName.trim() : ''
    if (!name) throw new PlaylistValidationError('歌单名称不能为空')
    if (name.length > PLAYLIST_NAME_MAX_LENGTH) {
      throw new PlaylistValidationError(`歌单名称不能超过 ${PLAYLIST_NAME_MAX_LENGTH} 个字符`)
    }
    const all = await this.db.playlists.toArray()
    const key = name.toLowerCase()
    const dup = all.find((p) => p.id !== excludeId && (p.name ?? '').trim().toLowerCase() === key)
    if (dup) throw new PlaylistValidationError(`已存在同名歌单「${dup.name.trim()}」`)
    return name
  }

  // ── 查询 ──────────────────────────────────────────────────────────────────

  /**
   * @param sortBy 排序维度
   * @param smartSongCountOf 智能歌单计数解析器（songIds 恒空，按实时派生数量排序；
   *   缺省时智能歌单按 0 首参与排序，仅保证手动歌单内部顺序正确）
   */
  async getAll(
    sortBy?: 'name' | 'createdAt' | 'songCount',
    smartSongCountOf?: (playlist: Playlist) => number,
  ): Promise<Playlist[]> {
    if (sortBy === 'name') return this.db.playlists.orderBy('name').toArray()
    if (sortBy === 'songCount') {
      const all = await this.db.playlists.toArray()
      const countOf = (p: Playlist): number =>
        isSmartPlaylist(p) && smartSongCountOf ? smartSongCountOf(p) : p.songIds.length
      return all.sort((a, b) => countOf(b) - countOf(a) || b.createdAt - a.createdAt)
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
    const safeName = await this.assertValidName(name)
    const now = Date.now()
    const playlist: Playlist = {
      id: 'pl_' + now + '_' + Math.random().toString(36).slice(2, 6),
      name: safeName,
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
    const safeName = await this.assertValidName(name)
    // 规则先过校验 / 规范化：非法年份/时长/上限直接拒绝，不落库脏规则
    const safeRule = sanitizeSmartRule(rule)
    const now = Date.now()
    const playlist: Playlist = {
      id: 'pl_' + now + '_' + Math.random().toString(36).slice(2, 6),
      name: safeName,
      songIds: [],
      createdAt: now,
      updatedAt: now,
      version: 1,
      rule: safeRule,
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
    opts: { allowSmart?: boolean } = {},
  ): Promise<Playlist | undefined> {
    return entityMutex.run(`playlist:${id}`, async () => {
      await this.init()
      const current = await this.db.playlists.get(id)
      if (!current) return undefined
      // 歌曲列表类写入对智能歌单无效：规则派生内容，songIds 必须恒为空。
      // 直接返回当前记录（不写库、不递增 version），避免产生无意义的版本漂移。
      if (opts.allowSmart === false && isSmartPlaylist(current)) return current
      const actual = entityVersion(current)
      assertEntityVersion('playlist', id, expectedVersion, actual)
      const next = mutator(current, actual + 1)
      const patch: Partial<Playlist> = {
        name: next.name,
        songIds: next.songIds,
        updatedAt: next.updatedAt,
        version: next.version,
      }
      if (next.rule !== undefined) patch.rule = next.rule
      await this.db.playlists.update(id, patch)
      return next
    })
  }

  // ── 更新 ──────────────────────────────────────────────────────────────────

  async updateName(
    id: string,
    name: string,
    expectedVersion?: number,
  ): Promise<Playlist | undefined> {
    await this.init()
    const current = await this.db.playlists.get(id)
    if (!current) return undefined
    const safeName = await this.assertValidName(name, id)
    return this.mutate(id, expectedVersion, (cur, version) => ({
      ...cur,
      name: safeName,
      updatedAt: Date.now(),
      version,
    }))
  }

  /**
   * 修改智能歌单规则（仅智能歌单）。
   * 手动歌单无 rule，抛 PlaylistValidationError（不做手动 → 智能的隐式转换）。
   */
  async updateRule(
    id: string,
    rule: SmartRule,
    expectedVersion?: number,
  ): Promise<Playlist | undefined> {
    const safeRule = sanitizeSmartRule(rule)
    return this.mutate(id, expectedVersion, (current, version) => {
      if (!isSmartPlaylist(current)) {
        throw new PlaylistValidationError('仅智能歌单可以修改派生规则')
      }
      return { ...current, rule: safeRule, updatedAt: Date.now(), version }
    })
  }

  async updateSongList(
    id: string,
    songIds: string[],
    expectedVersion?: number,
  ): Promise<Playlist | undefined> {
    return this.mutate(
      id,
      expectedVersion,
      (current, version) => ({
        ...current,
        songIds: [...songIds],
        updatedAt: Date.now(),
        version,
      }),
      { allowSmart: false },
    )
  }

  async addSong(
    id: string,
    songId: string,
    expectedVersion?: number,
  ): Promise<Playlist | undefined> {
    return this.mutate(
      id,
      expectedVersion,
      (current, version) => ({
        ...current,
        songIds: current.songIds.includes(songId)
          ? current.songIds
          : [...current.songIds, songId],
        updatedAt: Date.now(),
        version,
      }),
      { allowSmart: false },
    )
  }

  /** 批量添加歌曲（一次 CAS 写入；已存在的 id 去重跳过） */
  async addSongs(
    id: string,
    songIds: string[],
    expectedVersion?: number,
  ): Promise<Playlist | undefined> {
    return this.mutate(
      id,
      expectedVersion,
      (current, version) => {
        const merged = [...current.songIds]
        for (const sid of songIds) {
          if (!merged.includes(sid)) merged.push(sid)
        }
        return { ...current, songIds: merged, updatedAt: Date.now(), version }
      },
      { allowSmart: false },
    )
  }

  async removeSong(
    id: string,
    songId: string,
    expectedVersion?: number,
  ): Promise<Playlist | undefined> {
    return this.mutate(
      id,
      expectedVersion,
      (current, version) => ({
        ...current,
        songIds: current.songIds.filter((sid) => sid !== songId),
        updatedAt: Date.now(),
        version,
      }),
      { allowSmart: false },
    )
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
    return this.mutate(
      id,
      expectedVersion,
      (current, version) => ({
        ...current,
        songIds: current.songIds.filter((sid) => !removeSet.has(sid)),
        updatedAt: Date.now(),
        version,
      }),
      { allowSmart: false },
    )
  }

  async moveSong(
    id: string,
    songId: string,
    toIndex: number,
    expectedVersion?: number,
  ): Promise<Playlist | undefined> {
    return this.mutate(
      id,
      expectedVersion,
      (current, version) => {
        const newIds = [...current.songIds]
        const fromIndex = newIds.indexOf(songId)
        if (fromIndex === -1) {
          return { ...current, updatedAt: Date.now(), version }
        }
        newIds.splice(fromIndex, 1)
        newIds.splice(Math.min(Math.max(0, toIndex), newIds.length), 0, songId)
        return { ...current, songIds: newIds, updatedAt: Date.now(), version }
      },
      { allowSmart: false },
    )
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
