/**
 * MusicLibrary - 音乐库数据服务
 *
 * 使用 IndexedDB (Dexie) 持久化存储
 * 提供歌曲、艺术家、专辑、文件夹的 CRUD 操作
 */

import Dexie, { type Table } from 'dexie'
import type { Song, Artist, Album, InfringementReport, ValidationIssue, ValidationResult } from '@/types'
import { toMediaUrl } from '@/utils/helpers'
import { parseAudioHeader, parseAudioTailDetailed, estimateDurationFromHeader } from '@/parsers/Id3Parser'
import { mayHaveTailTags, shouldMergeTail } from '../../shared/audio-formats'
import { parseReleaseDateTag } from '../../shared/releasePlatform'
import {
  DURATION_TOLERANCE_SEC,
  deduplicateSongs,
  findDuplicateSongs,
  isDuplicateSong,
} from '@/utils/songIdentity'
import { generateId } from '@/utils/helpers'
import type { CueExpansion } from '../../shared/cue'
import { assertEntityVersion, entityMutex, entityVersion } from '@/services/governance/versioning'
import { statFilesChunked } from '@/utils/statFilesChunked'
import { inferCoverCandidates, inferFolderCoverCandidates, firstExistingCoverFromStats } from '@/utils/inferCoverPath'
import type { FileStatEntry } from '@/types'

// 保持 MusicLibrary 既有的公开 API：去重判定与工具供测试 / 治理引擎共用同一实现
export { DURATION_TOLERANCE_SEC, deduplicateSongs, isDuplicateSong }

// ============================================================================
// Database Schema
// ============================================================================

class MusicDatabase extends Dexie {
  songs!: Table<Song, string>
  artists!: Table<Artist, string>
  albums!: Table<Album, string>
  /** C-1：侵权取证记录（用户手动登记的外部侵权证据） */
  infringementReports!: Table<InfringementReport, string>

  constructor() {
    super('QingyanMusicDB')
    this.version(1).stores({
      songs: '&id, path, title, artist, album, albumId, year, genre, cover, addedAt, updatedAt',
      artists: '&id, name',
      albums: '&id, name, artistId',
    })
    // M3：v2 新增 searchKey 小写拼接索引（where 前缀搜索，避免全表遍历）
    this.version(2).stores({
      songs: '&id, path, title, artist, album, albumId, year, genre, cover, addedAt, updatedAt, searchKey',
      artists: '&id, name',
      albums: '&id, name, artistId',
    })
    // C1：v3 新增 copyright 字段（版权来源，从 ID3 TCOP / FLAC COPYRIGHT 标签读取）
    this.version(3).stores({
      songs: '&id, path, title, artist, album, albumId, year, genre, copyright, cover, addedAt, updatedAt, searchKey',
      artists: '&id, name',
      albums: '&id, name, artistId',
    })
    // P0-A：v4 新增 copyrightRecords / licensingContracts（歌曲信息联动，内嵌字段）
    this.version(4).stores({
      songs: '&id, path, title, artist, album, albumId, year, genre, copyright, cover, addedAt, updatedAt, searchKey, copyrightRecords, licensingContracts',
      artists: '&id, name',
      albums: '&id, name, artistId',
    })
    // C-1：v5 新增 infringementReports 表（侵权取证记录，挂歌曲外键，纯增量不影响存量）
    this.version(5).stores({
      songs: '&id, path, title, artist, album, albumId, year, genre, copyright, cover, addedAt, updatedAt, searchKey, copyrightRecords, licensingContracts',
      artists: '&id, name',
      albums: '&id, name, artistId',
      infringementReports: '&id, songId, status, createdAt, platform, sourceUrl',
    })
    // v6：移除 v4/v5 中误加的对象数组索引（copyrightRecords / licensingContracts）。
    // 它们是对象数组，非 multiEntry 索引无法生成合法 IndexedDB 键，只会白付写入开销；
    // 且没有任何查询按它们走索引（检索走 searchKey 等标量字段）。其余表未变，Dexie 自动继承。
    this.version(6).stores({
      songs: '&id, path, title, artist, album, albumId, year, genre, copyright, cover, addedAt, updatedAt, searchKey',
    })
  }
}

// ============================================================================
// Service
// ============================================================================

export class MusicLibrary {
  private db: MusicDatabase
  /** 上一轮已落库的 artists / albums 内容签名（id → 内容），用于增量写库 */
  private lastArtistSig: Map<string, string> | null = null
  private lastAlbumSig: Map<string, string> | null = null

  constructor() {
    this.db = new MusicDatabase()
  }

  // ========================================================================
  // 初始化
  // ========================================================================

  async init(): Promise<void> {
    await this.db.open()
  }

  // ========================================================================
  // 歌曲操作
  // ========================================================================

  async getAllSongs(): Promise<Song[]> {
    return this.db.songs.toArray()
  }

  async getSongById(id: string): Promise<Song | undefined> {
    return this.db.songs.get(id)
  }

  async addSong(song: Song): Promise<void> {
    await this.db.songs.put(song)
  }

  async addSongs(songs: Song[]): Promise<void> {
    await this.db.songs.bulkPut(songs)
  }

  /**
   * 批量 upsert 歌曲：
   * - override = false（默认）：已存在的记录只补充 undefined 字段，不覆盖用户编辑值
   * - override = true：已存在的记录用新值覆盖 ID3 标签来源字段（title/artist/album/year/genre/copyright），
   *   用户手动编辑的封面/duration 等白名单字段永不覆盖
   *
   * 用于 scanFolder / importFiles 场景：重新扫描时不覆盖用户已编辑的值。
   * handleFsChanged 的 changed 事件传 override=true，驱动 ID3 标签刷新。
   */
  async upsertSongs(
    songs: Song[],
    override: boolean = false,
  ): Promise<{ added: number; updated: number }> {
    if (songs.length === 0) return { added: 0, updated: 0 }
    // 按 id 查已有记录
    const existing = await this.db.songs.bulkGet(
      songs.map((s) => s.id)
    )
    let added = 0
    let updated = 0
    const newSongs: Song[] = []
    const updatedSongs: Song[] = []
    for (let i = 0; i < songs.length; i++) {
      const song = songs[i]
      const cur = existing[i]
      // M3：仅在入参未带 searchKey 时补，避免污染调用方对象
      const withKey: Song = song.searchKey === undefined
        ? { ...song, searchKey: generateSearchKey(song.title, song.artist, song.album) }
        : song
      if (cur) {
        if (override) {
          // 字段级覆盖：仅更新 ID3 标签来源字段，用户编辑字段（cover/duration/lyricPath）保留
          const merged: Song = {
            ...cur,
            title: withKey.title,
            artist: withKey.artist,
            album: withKey.album,
            year: withKey.year,
            genre: withKey.genre,
            copyright: withKey.copyright,
            albumId: withKey.albumId,
            searchKey: withKey.searchKey ?? cur.searchKey,
            // 用户已设置 / 已清空（''）的封面永不覆盖；仅当历史记录从未有过封面（undefined）时，
            // 采纳本次扫描自动识别的封面（同名图片 / 目录封面 / 内嵌封面）
            cover: cur.cover === undefined ? withKey.cover : cur.cover,
            // CUE 虚拟曲目：分轨区间与时长由 CUE 决定，重扫时需随 CUE 更新
            ...(withKey.cuePath !== undefined
              ? {
                  cuePath: withKey.cuePath,
                  cueStartSec: withKey.cueStartSec,
                  cueEndSec: withKey.cueEndSec,
                  cueTrackNo: withKey.cueTrackNo,
                  duration: withKey.duration,
                  fileMtime: withKey.fileMtime,
                  fileSize: withKey.fileSize,
                }
              : {}),
            updatedAt: withKey.updatedAt,
            version: entityVersion(cur) + 1,
          }
          updatedSongs.push(merged)
        } else {
          // 已有：只补充 undefined 字段（不覆盖用户编辑值）
          const merged: Record<string, unknown> = { ...cur }
          for (const key of Object.keys(withKey) as (keyof Song)[]) {
            if (merged[key] === undefined && withKey[key] !== undefined) {
              merged[key] = withKey[key]
            }
          }
          merged.version = entityVersion(cur) + 1
          updatedSongs.push(merged as unknown as Song)
        }
        updated++
      } else {
        newSongs.push({ ...withKey, version: entityVersion(withKey) })
        added++
      }
    }
    // 单事务内批量写（bulkAdd + bulkPut），避免逐条 1000 次 IndexedDB 事务
    // Dexie 自动将同一事务内的多操作合并为一次底层写
    await this.db.transaction('rw', this.db.songs, async () => {
      if (newSongs.length > 0) await this.db.songs.bulkAdd(newSongs)
      if (updatedSongs.length > 0) await this.db.songs.bulkPut(updatedSongs)
    })
    return { added, updated }
  }

  async removeSong(id: string): Promise<void> {
    await this.db.songs.delete(id)
  }

  /**
   * 批量删除歌曲条目（磁盘文件已不存在时的残留清理）。
   * 兼容入口：不带版本快照，等价于 removeStaleSongsVersioned(ids)。
   */
  async removeStaleSongs(ids: string[]): Promise<number> {
    return this.removeStaleSongsVersioned(ids)
  }

  /**
   * 带版本快照的批量删除（数据治理 / 文件变更严格路径）。
   * @param expectedVersions 提供时逐条 CAS 校验，任一版本不一致即抛
   *   VersionConflictError（不删除任何条目）。
   */
  async removeStaleSongsVersioned(
    ids: string[],
    expectedVersions?: Map<string, number>,
  ): Promise<number> {
    if (ids.length === 0) return 0
    let removed = 0
    await this.db.transaction('rw', this.db.songs, async () => {
      const existing = await this.db.songs.bulkGet(ids)
      for (let i = 0; i < ids.length; i++) {
        const id = ids[i]
        const cur = existing[i]
        if (!cur) continue
        const expected = expectedVersions?.get(id)
        assertEntityVersion('song', id, expected, entityVersion(cur))
      }
      for (let i = 0; i < ids.length; i++) {
        if (!existing[i]) continue
        await this.db.songs.delete(ids[i])
        removed++
      }
    })
    return removed
  }

  /**
   * F3：从歌曲列表派生 artists / albums 记录并写入 Dexie。
   *
   * artists/albums 表在 Dexie schema v3 中已定义，但全代码库此前无任何写入逻辑，
   * 导致库内分类数据永远为空。本方法在歌曲入库 / 变更后调用，重建分类索引：
   * - artists：按 artist 名称去重，id = `artist_${name}`（小写归一化）
   * - albums：按 (album, artist) 组合去重，id = `album_${artist}__${album}`（小写归一化）
   *
   * 与 DB 现有记录做 diff（本实例已有上一轮基线时只比较内存签名，不再读全表）：
   * - 内容有变化 / 新增的 → bulkPut
   * - 上一轮存在、本次派生不含的 → 删除（歌曲已不存在于库中）
   * 内容完全未变时零写入——扫描收尾 / 文件事件 / 编辑后都会调用本方法。
   *
   * 返回 { artists, albums } 供调用方直接替换内存 Map，避免二次全量读取。
   */
  async syncArtistsAndAlbums(songs: Song[]): Promise<{ artists: Artist[]; albums: Album[] }> {
    // 1. 从 songs 派生 artists（按 artist 名称归一化去重）
    const artistCount = new Map<string, { name: string; count: number }>()
    for (const s of songs) {
      const key = s.artist.trim().toLowerCase()
      const entry = artistCount.get(key)
      if (entry) {
        entry.count++
      } else {
        artistCount.set(key, { name: s.artist, count: 1 })
      }
    }
    const artists: Artist[] = []
    for (const [key, { name, count }] of artistCount) {
      artists.push({ id: `artist_${key}`, name, songCount: count })
    }

    // 2. 从 songs 派生 albums（按 (album, artist) 组合去重）
    const albumCount = new Map<string, { name: string; artist: string; artistId: string; count: number; cover?: string }>()
    for (const s of songs) {
      const artistKey = s.artist.trim().toLowerCase()
      const albumKey = s.album.trim().toLowerCase()
      const key = `album_${artistKey}__${albumKey}`
      const entry = albumCount.get(key)
      if (entry) {
        entry.count++
        // cover 取最后一个非空值（同专辑歌曲通常共享封面，后写的同样有效）
        if (s.cover) entry.cover = s.cover
      } else {
        albumCount.set(key, {
          name: s.album,
          artist: s.artist,
          artistId: `artist_${artistKey}`,
          count: 1,
          cover: s.cover,
        })
      }
    }
    const albums: Album[] = []
    for (const [key, { name, artistId, count, cover }] of albumCount) {
      const album: Album = { id: key, name, artistId, songCount: count }
      if (cover) album.cover = cover
      albums.push(album)
    }

    // 3. 增量落库：只写「新增 / 内容变化」的分类记录，删除「本次派生已不存在」的。
    //    旧实现每次都把全量 artists + albums bulkPut 一遍（上万曲库即数千次写），
    //    而它在扫描收尾、每次文件变更、每次编辑后都会被调用——重复写是「编辑 / 监听
    //    事件后界面发卡」的隐性来源。签名缓存记录上一轮已落库的内容，内容不变就零写入。
    const artistSig = new Map<string, string>()
    for (const a of artists) artistSig.set(a.id, `${a.name}\u0000${a.songCount}`)
    const albumSig = new Map<string, string>()
    for (const a of albums) albumSig.set(a.id, `${a.name}\u0000${a.artistId}\u0000${a.songCount}\u0000${a.cover ?? ''}`)

    const changedArtists: Artist[] = []
    const changedAlbums: Album[] = []
    const staleArtistIds: string[] = []
    const staleAlbumIds: string[] = []
    const prevArtists = this.lastArtistSig
    const prevAlbums = this.lastAlbumSig
    if (prevArtists && prevAlbums) {
      for (const a of artists) if (prevArtists.get(a.id) !== artistSig.get(a.id)) changedArtists.push(a)
      for (const a of albums) if (prevAlbums.get(a.id) !== albumSig.get(a.id)) changedAlbums.push(a)
      for (const id of prevArtists.keys()) if (!artistSig.has(id)) staleArtistIds.push(id)
      for (const id of prevAlbums.keys()) if (!albumSig.has(id)) staleAlbumIds.push(id)
    } else {
      // 本实例首次同步：与库中现有记录对齐（只读一次全表，用于求差）
      const [dbArtists, dbAlbums] = await Promise.all([
        this.db.artists.toArray(),
        this.db.albums.toArray(),
      ])
      const dbArtistMap = new Map(dbArtists.map((a) => [a.id, a]))
      const dbAlbumMap = new Map(dbAlbums.map((a) => [a.id, a]))
      for (const a of artists) {
        const cur = dbArtistMap.get(a.id)
        if (!cur || cur.name !== a.name || cur.songCount !== a.songCount) changedArtists.push(a)
      }
      for (const a of albums) {
        const cur = dbAlbumMap.get(a.id)
        if (
          !cur ||
          cur.name !== a.name ||
          cur.artistId !== a.artistId ||
          cur.songCount !== a.songCount ||
          (cur.cover ?? '') !== (a.cover ?? '')
        ) {
          changedAlbums.push(a)
        }
      }
      for (const a of dbArtists) if (!artistSig.has(a.id)) staleArtistIds.push(a.id)
      for (const a of dbAlbums) if (!albumSig.has(a.id)) staleAlbumIds.push(a.id)
    }

    if (
      changedArtists.length > 0 ||
      changedAlbums.length > 0 ||
      staleArtistIds.length > 0 ||
      staleAlbumIds.length > 0
    ) {
      await this.db.transaction('rw', [this.db.artists, this.db.albums], async () => {
        if (changedArtists.length > 0) await this.db.artists.bulkPut(changedArtists)
        if (changedAlbums.length > 0) await this.db.albums.bulkPut(changedAlbums)
        if (staleArtistIds.length > 0) await this.db.artists.bulkDelete(staleArtistIds)
        if (staleAlbumIds.length > 0) await this.db.albums.bulkDelete(staleAlbumIds)
      })
    }
    // 仅在事务成功后更新基线，失败时下次仍会全量对齐
    this.lastArtistSig = artistSig
    this.lastAlbumSig = albumSig

    return { artists, albums }
  }

  /**
   * 更新单首歌曲（带版本号 CAS）。
   *
   * @param expectedVersion 调用方读取到的版本；不匹配即抛 VersionConflictError。
   *   所有用户编辑、清理回滚均走此入口，配合 KeyedMutex 串行化，
   *   避免同一进程内并发读改写导致丢更新。
   */
  async updateSong(
    id: string,
    updates: Partial<Song>,
    expectedVersion?: number,
  ): Promise<void> {
    await this.init()
    await entityMutex.run(`song:${id}`, async () => {
      await this.db.transaction('rw', this.db.songs, async () => {
        const current = await this.db.songs.get(id)
        if (!current) return
        const actual = entityVersion(current)
        assertEntityVersion('song', id, expectedVersion, actual)
        await this.db.songs.update(id, {
          ...updates,
          version: actual + 1,
          updatedAt: updates.updatedAt ?? Date.now(),
        })
      })
    })
  }

  /**
   * 批量清空封面字段（保留歌曲本身）。
   * 用于"封面文件不存在"的脏数据清理；逐条 CAS 校验，冲突即中止整个事务。
   */
  async clearSongCovers(items: Array<{ songId: string; version: number }>): Promise<number> {
    if (items.length === 0) return 0
    await this.init()
    return entityMutex.run('song:covers', async () => {
      let cleared = 0
      await this.db.transaction('rw', this.db.songs, async () => {
        const existing = await this.db.songs.bulkGet(items.map((item) => item.songId))
        for (let i = 0; i < items.length; i++) {
          const cur = existing[i]
          if (!cur) continue
          assertEntityVersion('song', items[i].songId, items[i].version, entityVersion(cur))
        }
        for (let i = 0; i < items.length; i++) {
          const cur = existing[i]
          if (!cur) continue
          await this.db.songs.update(items[i].songId, {
            cover: '',
            version: entityVersion(cur) + 1,
            updatedAt: Date.now(),
          })
          cleared++
        }
      })
      return cleared
    })
  }

  async searchSongs(query: string): Promise<Song[]> {
    const q = query.toLowerCase().trim()
    if (!q) return []
    // M3：searchKey 单字段 O(n) contains 匹配（前缀 + 子串均可命中）。
    // P0-A 说明：where('searchKey').startsWith 只能走索引优化前缀场景，但本方法语义是
    // 「标题 / 艺术家 / 专辑任意位置子串」，startsWith 会丢失子串命中（如「Perf Artist 42」）。
    // 全表读 + 单字段 includes 已是 M3 优化后的最优形态（避免旧实现 3 字段各做 toLowerCase）；
    // 真正的「去全表扫」在 P1-B 检索闭环落地为「按平台 / 专辑筛选」（走 where 前缀 + 反向列），
    // 而非本通用搜索框。故此处保留 M3 行为，不过度收窄。
    const all = await this.db.songs.toArray()
    const prefixHits = new Set<string>()
    const result: Song[] = []
    for (const s of all) {
      const key = (s.searchKey ?? `${s.title} ${s.artist} ${s.album}`.toLowerCase())
      if (!prefixHits.has(s.id) && key.includes(q)) {
        prefixHits.add(s.id)
        result.push(s)
      }
    }
    return result
  }

  // ========================================================================
  // 从文件路径列表生成歌曲元数据（先文件名推断，再 ID3 标签补全）
  // ========================================================================

  /**
   * 根据音频文件路径列表生成 Song 对象数组。
   * 先用文件名推断 title/artist/album（同原逻辑），
   * 再异步读取每个文件头部的 ID3v2 / FLAC Vorbis 标签，
   * 有真实标签时覆盖推断值（ID3 优先）。
   *
   * 读取失败（文件不存在 / 权限不足 / 非音频文件）时静默退化为推断值，不影响主流程。
   * 并发限制 4，避免同时打开大量文件句柄。
   *
   * @param onFallback P2-#4 降级统计回调：本次扫描中"未能读取到 ID3/FLAC 标签、
   *   只能用文件名推断元数据"的歌曲数量。调用方可据此在 UI 展示横幅。
   *   降级原因包括：扩展名不支持（非 mp3/aac/flac）、文件无标签、文件不可读 / IPC 失败。
   */
  static async songsFromPaths(
    paths: string[],
    onProgress?: (done: number, total: number) => void,
    onFallback?: (fallbackCount: number, total: number) => void,
  ): Promise<Song[]> {
    // 1) 先用文件名推断（同步，保证基本可用）
    const songs = MusicLibrary.inferSongsFromPaths(paths)

    // 2) 异步补全 ID3 标签（真实 title/artist/album/year/genre）
    await MusicLibrary.enrichWithId3Tags(songs, onProgress, onFallback)

    // 2.5) 自动封面：同名图片 / 目录封面 / 内嵌封面（已有 cover 的歌曲不覆盖）
    await MusicLibrary.enrichAutoCovers(songs)

    // 3) ID3 补全后重算 searchKey（title/artist/album 可能已被覆盖）
    for (const s of songs) {
      s.searchKey = generateSearchKey(s.title, s.artist, s.album)
    }

    return songs
  }

  /**
   * 自动识别并填充封面（仅针对 `cover` 为空的歌曲，不覆盖用户已设置的封面）。
   *
   * 优先级（具体 → 通用，且前两级零文件读取）：
   * 1. 同名图片：`01 - Artist - Title.jpg` 等（与音频同名同目录）
   * 2. 目录封面：`cover.jpg` / `folder.jpg` / `front.jpg` / `album.jpg` / `albumart.jpg`（含 png/jpeg/webp）
   * 3. 内嵌封面：主进程提取 ID3v2 APIC / FLAC PICTURE / MP4 covr / APEv2 Cover Art / WMA WM/Picture，
   *    落盘到 `covers/embedded/{songId}.{ext}` 后返回路径（命中缓存时直接复用，不重复读盘）
   *
   * 1、2 合并为一次批量 stat；只有前两级均未命中的歌曲才触发主进程提取（并发 4）。
   * 所有步骤对单首失败静默跳过，不抛出异常。
   */
  static async enrichAutoCovers(songs: Song[]): Promise<void> {
    const api = window.electronAPI
    if (!api || songs.length === 0) return
    const targets = songs.filter((s) => !s.cover)
    if (targets.length === 0) return

    // 1) 同名图片 + 目录封面：批量 stat 一次判定存在性（按候选顺序取第一个命中）
    const candidatesBySong = new Map<string, string[]>()
    const allCandidates = new Set<string>()
    for (const song of targets) {
      const candidates = [...inferCoverCandidates(song.path), ...inferFolderCoverCandidates(song.path)]
      candidatesBySong.set(song.id, candidates)
      for (const c of candidates) allCandidates.add(c)
    }
    let stats: Map<string, FileStatEntry> = new Map()
    if (allCandidates.size > 0 && typeof api.statFiles === 'function') {
      try {
        stats = await statFilesChunked([...allCandidates])
      } catch {
        stats = new Map()
      }
    }

    const remaining: Song[] = []
    for (const song of targets) {
      const hit = firstExistingCoverFromStats(candidatesBySong.get(song.id) ?? [], stats)
      if (hit) {
        song.cover = hit
        song.updatedAt = Date.now()
      } else {
        remaining.push(song)
      }
    }
    if (remaining.length === 0) return

    // 2) 内嵌封面：主进程提取并落盘缓存，渲染层只拿路径（跨 IPC 不传图片字节）
    if (typeof api.extractEmbeddedCover !== 'function') return
    const extract = api.extractEmbeddedCover
    const CONCURRENCY = 4
    const total = remaining.length
    let head = 0
    let active = 0
    await new Promise<void>((resolveAll) => {
      const next = (): void => {
        if (head >= total && active === 0) { resolveAll(); return }
        while (active < CONCURRENCY && head < total) {
          const song = remaining[head++]
          active++
          extract(song.id, song.path)
            .then((coverPath) => {
              if (coverPath) {
                song.cover = coverPath
                song.updatedAt = Date.now()
              }
            })
            .catch(() => {
              // 单首提取失败（文件不可读 / IPC 异常）静默跳过，保留无封面状态
            })
            .finally(() => {
              active--
              next()
            })
        }
      }
      next()
    })
  }

  /**
   * 仅按文件名同步推断 Song（不读 ID3）。
   *
   * 用途：文件系统新增事件要求 100ms 内可见。主流程先用本方法生成占位条目
   * 立即写入渲染数据源，再由 songsFromPaths 异步补全标签后替换。
   */
  static inferSongsFromPaths(paths: string[]): Song[] {
    return paths.map((path) => {
      const nameOnly = basenameNoExt(path)
      const folder = path.split(/[\\/]/).slice(0, -1).join('/')
      const dashMatch = nameOnly.match(/^(.+?)\s+-\s+(.+)$/)
      const artist = dashMatch ? dashMatch[1].trim() : '未知艺术家'
      return {
        id: generateSafeId(path),
        path,
        title: nameOnly,
        artist,
        album: nameOnly,
        duration: 0,
        addedAt: Date.now(),
        updatedAt: Date.now(),
        // L3 口径修正：入库不再写入「按同名推断」的 lyricPath——该值不查磁盘，
        // 对全部受支持音频恒有值，会误导统计/筛选成「全部有歌词」。
        // 歌词真实存在性统一由 lyricExistence（LyricExistenceService，文件监听/手动关联失效）维护。
        // lyricPath 仅承载用户手动关联路径（updateSong({lyricPath}) 写入）。
        // 注：历史入库数据可能仍残留推断 lyricPath，消费方一律经 lyricExistence 判定，不受影响。
        lyricPath: undefined,
        _folder: folder,
        // M3：生成检索键（小写拼接），enrichWithId3Tags 覆盖 title/artist/album 后会重算
        searchKey: generateSearchKey(nameOnly, artist, nameOnly),
        version: 1,
      }
    })
  }

  /**
   * 把主进程展开的 CUE 分轨结果转换为虚拟歌曲。
   *
   * - Song.path 仍指向真实音频文件（封面 / 歌词 / 时长探测 / 播放器加载共用同一条链路）
   * - cuePath / cueStartSec / cueEndSec / cueTrackNo 标记虚拟曲目与分轨区间
   * - id 由 cue 路径 + TRACK 号稳定生成（重扫不产生重复条目）
   * - duration 由分轨区间算出；末轨结束未知时保持 0，由后续时长回填按整轨时长补齐
   * - 元数据直接取自 CUE（TITLE / PERFORMER / 专辑 / GENRE / DATE）
   */
  static cueExpansionsToSongs(expansions: CueExpansion[]): Song[] {
    const songs: Song[] = []
    const now = Date.now()
    for (const exp of expansions) {
      if (!exp.ok) continue
      for (const t of exp.tracks) {
        const hasEnd = t.endSec > t.startSec + 0.001
        const duration = hasEnd ? Math.round((t.endSec - t.startSec) * 1000) / 1000 : 0
        const folder = t.audioPath.split(/[\\/]/).slice(0, -1).join('/')
        const song: Song = {
          id: generateSafeId(`${exp.cuePath}#${t.trackNo}`),
          path: t.audioPath,
          title: t.title,
          artist: t.artist,
          album: t.album,
          duration,
          addedAt: now,
          updatedAt: now,
          year: t.year,
          genre: t.genre,
          _folder: folder,
          searchKey: generateSearchKey(t.title, t.artist, t.album),
          cuePath: exp.cuePath,
          cueStartSec: t.startSec,
          cueEndSec: hasEnd ? t.endSec : 0,
          cueTrackNo: t.trackNo,
          version: 1,
        }
        if (song.year === undefined) delete song.year
        if (song.genre === undefined) delete song.genre
        songs.push(song)
      }
    }
    return songs
  }

  /**
   * CUE 虚拟曲目的整轨音频标签兜底：CUE 未显式提供 TITLE / PERFORMER / 专辑 / 流派 / 年份时，
   * 从 CUE 引用的整轨音频标签补齐，避免原本整轨单曲能解析出的标签因分轨而退化为
   * "Track NN" / "未知艺术家"。CUE 显式元数据始终优先；同一整轨只解析一次（按路径缓存）。
   */
  static async enrichCueMetadataFromAudio(songs: Song[]): Promise<void> {
    const api = window.electronAPI
    if (!api?.readAudioHeader || songs.length === 0) return
    const tagsByPath = new Map<string, Record<string, string | number>>()
    const textOf = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

    for (const song of songs) {
      let fields = tagsByPath.get(song.path)
      if (!fields) {
        fields = {}
        try {
          const header = await api.readAudioHeader(song.path, 16384)
          if (header) Object.assign(fields, parseAudioHeader(new Uint8Array(header), song.path))
          if (mayHaveTailTags(song.path) && (!Object.keys(fields).length || shouldMergeTail(song.path))) {
            const tail = await api.readAudioTail?.(song.path, 128 * 1024)
            if (tail) {
              const tailFields = parseAudioTailDetailed(new Uint8Array(tail), {
                searchId3v2: true,
                filePath: song.path,
              }).fields
              for (const [k, v] of Object.entries(tailFields)) {
                if (!(k in fields)) fields[k] = v
              }
            }
          }
        } catch {
          // 单首读取失败：保持 CUE 原有元数据
        }
        tagsByPath.set(song.path, fields)
      }
      if (Object.keys(fields).length === 0) continue

      const cueStem = song.cuePath
        ? (song.cuePath.split(/[\\/]/).pop() ?? '').replace(/\.[^.]+$/, '')
        : ''
      // CUE 未写单曲 TITLE 时解析器给 "Track NN" 占位；未写 PERFORMER 时给 "未知艺术家"
      if (/^Track \d{1,3}$/.test(song.title)) {
        const t = textOf(fields.title)
        if (t) song.title = t
      }
      if (song.artist === '未知艺术家') {
        const a = textOf(fields.artist)
        if (a) song.artist = a
      }
      if (!song.album || song.album === cueStem) {
        const al = textOf(fields.album)
        if (al) song.album = al
      }
      if (!song.genre) {
        const g = textOf(fields.genre)
        if (g) song.genre = g
      }
      if (song.year === undefined && typeof fields.year === 'number') song.year = fields.year
      song.searchKey = generateSearchKey(song.title, song.artist, song.album)
      song.updatedAt = Date.now()
    }
  }

  /**
   * 读取一批歌曲对应文件头部的 ID3 标签，覆盖文件名推断值。
   * 并发 4；单文件失败时静默跳过，不影响其余歌曲。
   * @param onProgress 可选进度回调（已完成数 / 总数），供 UI 展示扫描进度
   * @param onFallback P2-#4 降级统计回调：统计"未能读取到任何标签"的歌曲数。
   *   降级原因（扩展名不支持 / 无标签 / 读取失败）在实现内统一计数，调用方据此展示横幅。
   */
  static async enrichWithId3Tags(
    songs: Song[],
    onProgress?: (done: number, total: number) => void,
    onFallback?: (fallbackCount: number, total: number) => void,
  ): Promise<void> {
    if (songs.length === 0) {
      onFallback?.(0, 0)
      return
    }
    const CONCURRENCY = 4
    const total = songs.length
    let head = 0 // 头指针替代 Array.shift（O(n)→O(1)，避免 O(n²) 退化）
    let active = 0
    let done = 0
    // P2-#4: 统计"未能读取到标签"的歌曲数（降级为文件名推断）
    let fallbackCount = 0

    const enrichOne = async (song: Song): Promise<void> => {
      let gotTags = false
      /** 把解析到的字段写回歌曲；无字段返回 false（保持文件名推断值） */
      const applyMeta = (meta: Record<string, string | number>): boolean => {
        if (Object.keys(meta).length === 0) return false
        for (const [key, value] of Object.entries(meta)) {
          if (key === 'sortKey') continue // 排序键暂不映射到 Song 字段
          if (key === 'releaseDate') {
            // Song.releaseDate 是 epoch ms（number）；标签里的完整日期（ID3 TDRC/TDRL、
            // FLAC DATE/DATERELEASED）是 ISO 字符串，归一化后再入库，
            // 否则曲库筛选的数值比较与详情页日期控件都不生效
            const ms = parseReleaseDateTag(value)
            if (ms !== undefined) song.releaseDate = ms
            continue
          }
          ;(song as unknown as Record<string, unknown>)[key] = value
        }
        song.updatedAt = Date.now()
        return true
      }
      try {
        // H2 修复：首读提到 16KB（主进程 readAudioHeader 上限）。原 4KB 截断会导致
        // 带大封面/长标签的 MP3（ID3 tag > 4KB）整包解析失败而全部丢失。
        const header = await window.electronAPI?.readAudioHeader(song.path, 16384)
        if (header) {
          gotTags = applyMeta(parseAudioHeader(new Uint8Array(header), song.path))
        }
        // APE / AIFF / DSF / MKA 的标签通常在文件尾部（APEv2 / 尾部 ID3v2）；
        // M4A / ALAC 在 moov 后置（非 faststart）、WAV 的 LIST/INFO 与 id3 chunk 在 data 之后时同理：
        // 头部没有标签时回退读一段尾部，避免这些格式全部退化为文件名推断。
        // MKA / WAV 头部可能只有标题等少量字段，仍读尾部合并完整标签。
        if (mayHaveTailTags(song.path) && (!gotTags || shouldMergeTail(song.path))) {
          const tail = await window.electronAPI?.readAudioTail?.(song.path, 128 * 1024)
          if (tail) {
            const tailFields = parseAudioTailDetailed(new Uint8Array(tail), {
              searchId3v2: true,
              filePath: song.path,
            }).fields
            if (applyMeta(tailFields)) gotTags = true
          }
        }
      } catch {
        // 文件不可读 / IPC 失败：静默跳过，保留文件名推断值
      } finally {
        if (!gotTags) fallbackCount++
        done++
        onProgress?.(done, total)
      }
    }

    await new Promise<void>((resolveAll) => {
      const next = (): void => {
        if (head >= total && active === 0) { resolveAll(); return }
        while (active < CONCURRENCY && head < total) {
          const song = songs[head++]
          active++
          enrichOne(song).finally(() => { active--; next() })
        }
      }
      next()
    }).then(() => {
      // P2-#4: 全部完成后上报降级总数，供调用方决定是否展示横幅
      onFallback?.(fallbackCount, total)
    })
  }

  /**
   * 用 <audio> 元素异步探测一批路径的真实 duration（秒）。
   * 零依赖：走已注册的 local-media:// 协议，不引入 ID3 解析库。
   * 返回 Map<原路径, duration>，探测失败（文件不存在 / 格式不支持）时不收录。
   * 并发 4，避免同时打开大量 <audio> 标签耗尽系统资源。
   *
   * P1 修复：
   * - 单次调用内的失败路径记入局部 Set，同一批次中的重复路径直接跳过，避免 8s 超时拖累；
   *   黑名单不跨调用保留——磁盘临时不可用导致的失败会在下次扫描时重试（修复根因 4：
   *   永久黑名单会把瞬时失败放大为本次会话永不重试）
   * - <audio> 元素池复用（CONCURRENCY 个），避免反复创建/销毁 DOM 节点
   * @param perSongTimeout 单首探测超时（ms），默认 8000
   */
  static async probeDurations(paths: string[], perSongTimeout: number = 8000): Promise<Map<string, number>> {
    const CONCURRENCY = 4
    const results = new Map<string, number>()
    const total = paths.length
    let head = 0 // 头指针替代 Array.shift（O(n)→O(1)）
    let active = 0

    // P1：本批次失败路径（局部 Set，不跨调用保留，瞬时失败可在下次扫描重试）
    const failedPaths = new Set<string>()

    // P1：<audio> 元素池复用（CONCURRENCY 个），避免反复创建 DOM 节点。
    // 空闲槽显式管理：旧实现取 `audioPool[active % CONCURRENCY]`（active 先自增），
    // 第 5 个任务会拿到正在探测中的槽位，两个探测互相覆盖 src / onloadedmetadata，
    // 先来的那个只能等超时（3~5s）被判失败——坏文件多的库会因此大量时长探测失败，
    // 且扫描结束后仍长时间占用磁盘（用户表现为「扫描完了还卡」）。
    const freeAudios: HTMLAudioElement[] = []
    for (let i = 0; i < CONCURRENCY; i++) {
      const audio = document.createElement('audio')
      audio.preload = 'metadata'
      freeAudios.push(audio)
    }

    const probeOne = (path: string, audio: HTMLAudioElement): Promise<void> =>
      new Promise<void>((resolve) => {
        // 本批次内同一路径已失败过则跳过
        if (failedPaths.has(path)) {
          resolve()
          return
        }
        const timeout = setTimeout(() => {
          failedPaths.add(path)
          audio.src = ''
          resolve()
        }, perSongTimeout)
        audio.onloadedmetadata = () => {
          clearTimeout(timeout)
          const d = audio.duration
          if (d > 0 && Number.isFinite(d)) results.set(path, d)
          else failedPaths.add(path)
          audio.src = ''
          resolve()
        }
        audio.onerror = () => {
          clearTimeout(timeout)
          failedPaths.add(path)
          audio.src = ''
          resolve()
        }
        audio.src = toMediaUrl(path)
      })

    return new Promise<void>((resolveAll) => {
      const next = (): void => {
        if (head >= total && active === 0) { resolveAll(); return }
        while (active < CONCURRENCY && head < total) {
          const audio = freeAudios.pop()
          // 所有槽位都在探测中：由完成回调再次调度，绝不复用使用中的元素
          if (!audio) return
          const path = paths[head++]
          active++
          probeOne(path, audio).finally(() => {
            active--
            freeAudios.push(audio)
            next()
          })
        }
      }
      next()
    }).then(() => results)
  }

  /**
   * T17：对 <audio> 探测仍为 0 的歌曲补时长，分两级兜底：
   * 1) 文件头容器解析估算（WAV/RIFF、MP4、FLAC、AIFF/AIFC、DSF、DFF/DSDIFF），零额外进程；
   * 2) 头部仍推不出的（WMA / APE / MKA / moov 后置 M4A 等）交给随包 mpv 解复用读真实时长
   *    （主进程 IPC，单批上限 500，mpv 缺失/未授权时直接返回空，不影响其它路径）。
   * 探测失败不收录，调用方保持 0，UI 显示 --:--。
   * @returns Map<原路径, duration(秒)>
   */
  static async estimateHeaderDurations(paths: string[]): Promise<Map<string, number>> {
    const results = new Map<string, number>()
    const unresolved: string[] = []
    for (const path of paths) {
      let resolved = false
      try {
        const header = await window.electronAPI?.readAudioHeader(path, 16384)
        if (header) {
          const d = estimateDurationFromHeader(new Uint8Array(header))
          if (d !== null && d > 0 && Number.isFinite(d)) {
            results.set(path, d)
            resolved = true
          }
        }
      } catch {
        // 单首失败（文件不可读 / IPC 缺失）静默跳过，继续走 mpv 兜底
      }
      if (!resolved) unresolved.push(path)
    }
    if (unresolved.length > 0) {
      try {
        const probed = await window.electronAPI?.probeMpvDurations?.(unresolved)
        if (probed) {
          for (const [path, d] of Object.entries(probed)) {
            if (typeof d === 'number' && d > 0 && Number.isFinite(d)) results.set(path, d)
          }
        }
      } catch {
        // mpv 探测失败：保持未收录，不影响已估算出的结果
      }
    }
    return results
  }

  /**
   * M4：批量更新歌曲 duration + updatedAt。
   * 在单个 rw 事务内逐条 update（避免每条各开独立事务导致多次提交开销，
   * 同时保证原子性）。
   * @param updates 歌曲 id → { duration, updatedAt } 映射
   */
  async updateDurations(updates: Map<string, { duration: number; updatedAt: number }>): Promise<void> {
    if (updates.size === 0) return
    const entries: Array<{ id: string; duration: number; updatedAt: number }> = []
    for (const [id, val] of updates) {
      entries.push({ id, duration: val.duration, updatedAt: val.updatedAt })
    }
    await this.db.transaction('rw', this.db.songs, async () => {
      for (const e of entries) {
        await this.db.songs.update(e.id, { duration: e.duration, updatedAt: e.updatedAt })
      }
    })
  }

  /**
   * 对曲库中所有歌曲执行双维度去重（名称 + 时长），
   * 删除重复条目（保留每组中首个出现的最早条目），返回被删除的歌曲列表。
   *
   * 去重规则：
   * - 仅当 title（忽略大小写/首尾空白）相同，且时长差值 ≤ DURATION_TOLERANCE_SEC 时判定为重复
   * - 不要求艺术家相同——同一歌曲可能由不同歌手翻唱，名称+时长一致即视为重复
   * - 双方 duration 均为 0（未探测到时长）时不判定为重复，保留两者
   * - 保留的是数组中首次出现的条目（按 addedAt 升序排序后，最早添加的优先保留）
   */
  async removeDuplicates(): Promise<Song[]> {
    const all = await this.db.songs.toArray()
    // 与治理引擎共用 findDuplicateSongs：保留最早添加的条目
    const removed = findDuplicateSongs(all)
    if (removed.length === 0) return []
    await this.db.transaction('rw', this.db.songs, async () => {
      for (const s of removed) {
        await this.db.songs.delete(s.id)
      }
    })
    return removed
  }

  // ========================================================================
  // 数据一致性校验（A4）
  // ========================================================================

  /**
   * A4：对给定歌曲列表做五类规则校验，返回结构化问题列表（纯检测，不修改数据）。
   *
   * 规则：
   * 1) orphan          文件不存在（改名/删除的残留条目）
   * 2) stale_duration  duration===0 且文件可读（时长未探测）
   * 3) missing_meta    artist 为「未知艺术家」（ID3 标签缺失，退化为文件名推断）
   * 4) broken_cover    cover 路径文件不存在
   * 5) dup             与同名同长歌曲重复（复用 deduplicateSongs 的判定）
   *
   * 孤儿条目的实际清理由调用方（libraryStore.validateLibrary）复用 pruneStaleSongs 完成，
   * 避免在此处重复实现删除逻辑。
   */
  async validate(songs: Song[]): Promise<ValidationResult> {
    const issues: ValidationIssue[] = []
    if (songs.length === 0) return { ok: true, issues }

    // 分批 IPC 取「歌曲文件 + 封面文件」的存在性（statFiles 已含 covers 目录）。
    // 启动校验与 30min 巡检都会走这里；一次性丢上万个路径会长时间占住主进程事件循环，
    // 分批后每批之间让出，且统计阶段仍能响应取消/窗口操作。
    const targets: string[] = []
    for (const s of songs) {
      targets.push(s.path)
      if (s.cover) targets.push(s.cover)
    }
    const stats = await statFilesChunked(targets)
    const statAvailable = stats.size > 0
    // 仅明确缺失（ENOENT/ENOTDIR）才报孤儿/封面失效；权限/I/O 等未知故障与未返回路径不误报
    const fileMissing = (p: string): boolean => stats.get(p)?.missing === true

    for (const s of songs) {
      if (statAvailable && fileMissing(s.path)) {
        issues.push({ type: 'orphan', songId: s.id, detail: `文件不存在：${s.path}` })
        continue
      }
      if (s.duration === 0) {
        issues.push({ type: 'stale_duration', songId: s.id, detail: '时长未探测（duration=0）' })
      }
      if (s.artist === '未知艺术家') {
        issues.push({ type: 'missing_meta', songId: s.id, detail: '艺术家标签缺失，已退化为文件名推断' })
      }
      if (statAvailable && s.cover && fileMissing(s.cover)) {
        issues.push({ type: 'broken_cover', songId: s.id, detail: `封面文件不存在：${s.cover}` })
      }
    }

    // 重复检测：与 removeDuplicates 同判定（保留最早添加者，其余记为重复）
    const sorted = [...songs].sort((a, b) => a.addedAt - b.addedAt)
    const keptSet = new Set(deduplicateSongs(sorted))
    for (const s of songs) {
      if (!keptSet.has(s)) {
        issues.push({ type: 'dup', songId: s.id, detail: `与同名同长歌曲重复：${s.title}` })
      }
    }

    return { ok: issues.length === 0, issues }
  }

  // ========================================================================
  // C-1：侵权取证记录（infringementReports）
  //
  // 产品边界：软件只登记用户手动填写的库外证据，不做任何自动判定。
  // 本地歌曲重复属于数据治理（governance 去重），不在此表。
  // 附件文件由主进程 song:save-infringement-attachment 写入
  // userData/attachments/{songId}/infringement/，删歌时 attachment:cascade-remove
  // 整体回收该目录（含 infringement/ 子目录），本表记录随之级联清理。
  // ========================================================================

  /**
   * 登记一条侵权取证记录（用户手动填写平台 / 来源 URL / 备注 / 附件 / 状态）。
   * 返回带 id / createdAt / version 的完整记录。
   */
  async addInfringementReport(
    input: Omit<InfringementReport, 'id' | 'createdAt' | 'updatedAt' | 'version'>,
  ): Promise<InfringementReport> {
    const now = Date.now()
    const report: InfringementReport = {
      ...input,
      id: generateId(),
      createdAt: now,
      updatedAt: now,
      version: 1,
    }
    await this.db.infringementReports.put(report)
    return report
  }

  /** 某首歌的全部侵权取证记录（按登记时间倒序） */
  async getInfringementReportsBySong(songId: string): Promise<InfringementReport[]> {
    const all = await this.db.infringementReports.where('songId').equals(songId).toArray()
    return all.sort((a, b) => b.createdAt - a.createdAt)
  }

  /** 单条取证记录（删除前取附件路径 / 详情刷新用）；不存在返回 undefined */
  async getInfringementReport(id: string): Promise<InfringementReport | undefined> {
    return this.db.infringementReports.get(id)
  }

  /** 全库取证记录（工具页列表 / 证据包导出用） */
  async getAllInfringementReports(): Promise<InfringementReport[]> {
    const all = await this.db.infringementReports.toArray()
    return all.sort((a, b) => b.createdAt - a.createdAt)
  }

  /**
   * 更新记录字段（状态 / 平台 / 来源 / 备注 / 附件），带版本号 CAS。
   * @param expectedVersion 缺省不校验（兼容旧调用）；不匹配抛 VersionConflictError。
   */
  async updateInfringementReport(
    id: string,
    updates: Partial<Omit<InfringementReport, 'id' | 'createdAt' | 'version' | 'updatedAt'>>,
    expectedVersion?: number,
  ): Promise<void> {
    await this.db.transaction('rw', this.db.infringementReports, async () => {
      const current = await this.db.infringementReports.get(id)
      if (!current) return
      assertEntityVersion('infringement', id, expectedVersion, entityVersion(current))
      await this.db.infringementReports.update(id, {
        ...updates,
        version: entityVersion(current) + 1,
        updatedAt: Date.now(),
      })
    })
  }

  /** 删除单条记录 */
  async removeInfringementReport(id: string): Promise<void> {
    await this.db.infringementReports.delete(id)
  }

  /**
   * 删歌级联：回收该歌曲的全部取证记录（文件附件由主进程 attachment:cascade-remove 处理）。
   * 返回删除条数。
   */
  async removeAllInfringementReportsBySong(songId: string): Promise<number> {
    const ids = await this.db.infringementReports.where('songId').equals(songId).primaryKeys()
    if (ids.length === 0) return 0
    await this.db.infringementReports.bulkDelete(ids)
    return ids.length
  }

  /**
   * 备份导入：按 id 补齐缺失的取证记录（本地已有同 id 记录不覆盖，本地优先）。
   * songId 指向的歌曲不在曲库内的孤儿记录跳过，不重建悬空引用。返回实际新增条数。
   */
  async importInfringementReports(reports: InfringementReport[]): Promise<number> {
    if (reports.length === 0) return 0
    const songIds = new Set((await this.db.songs.toArray()).map((s) => s.id))
    let added = 0
    await this.db.transaction('rw', this.db.infringementReports, async () => {
      for (const report of reports) {
        if (!songIds.has(report.songId)) continue
        if (await this.db.infringementReports.get(report.id)) continue
        await this.db.infringementReports.put(report)
        added++
      }
    })
    return added
  }

  /** 备份回滚：按快照原值覆盖写回取证记录 */
  async restoreInfringementReports(reports: InfringementReport[]): Promise<void> {
    if (reports.length === 0) return
    await this.db.transaction('rw', this.db.infringementReports, async () => {
      for (const report of reports) await this.db.infringementReports.put(report)
    })
  }

  /** 备份回滚：删除本次导入新增的取证记录，返回删除条数 */
  async removeInfringementReports(ids: string[]): Promise<number> {
    if (ids.length === 0) return 0
    let removed = 0
    await this.db.transaction('rw', this.db.infringementReports, async () => {
      for (const id of ids) {
        if (!(await this.db.infringementReports.get(id))) continue
        await this.db.infringementReports.delete(id)
        removed++
      }
    })
    return removed
  }

  // ========================================================================
  // 清理
  // ========================================================================

  async clear(): Promise<void> {
    await this.db.songs.clear()
    await this.db.artists.clear()
    await this.db.albums.clear()
    // C-1：取证记录挂歌曲外键，清库时一并回收（否则残留孤儿记录指向已不存在的 songId）
    await this.db.infringementReports.clear()
    // 表已清空：分类基线一并重置，否则下次同步会误以为「内容未变」而跳过写入
    this.lastArtistSig = null
    this.lastAlbumSig = null
  }

  async getCount(): Promise<number> {
    return this.db.songs.count()
  }

  // ========================================================================
  // 导出全部数据
  // ========================================================================

  async getAll(): Promise<{
    songs: Song[]
    artists: Artist[]
    albums: Album[]
    folders: Map<string, Song[]>
  }> {
    return {
      songs: await this.db.songs.toArray(),
      artists: await this.db.artists.toArray(),
      albums: await this.db.albums.toArray(),
      folders: new Map(),
    }
  }
}

// ============================================================================
// 工具函数
// ============================================================================

/** 从路径中提取不带扩展名的文件名 */
export function basenameNoExt(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path
  return base.replace(/\.[^/.]+$/, '')
}

/**
 * B4：生成安全 ID——64 位 FNV-1a 哈希（替代 32 位 JS 原生哈希，显著降低碰撞概率）。
 * 保留路径长度后缀作为额外区分位。
 */
export function generateSafeId(path: string): string {
  const offset = 0xcbf29ce484222325n
  const prime = 0x00000100000001b3n
  const mask = (1n << 64n) - 1n
  let h = offset
  for (let i = 0; i < path.length; i++) {
    h ^= BigInt(path.charCodeAt(i))
    h = (h * prime) & mask
  }
  const hex = h.toString(36).padStart(13, '0')
  return 'song_' + hex + '_' + path.length
}

/**
 * M3：生成检索键——小写拼接 `${title} ${artist} ${album}`，用于 where 前缀搜索。
 * 在 upsertSongs / importFromPaths 生成歌曲时自动计算并写入。
 */
export function generateSearchKey(title: string, artist: string, album: string): string {
  return `${title} ${artist} ${album}`.toLowerCase().trim()
}

export default MusicLibrary
