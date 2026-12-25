/**
 * 备份文件字段级 schema（导入前置校验 + 规范化）
 *
 * 背景：导入此前只判断「songs 是不是数组」，畸形条目（缺 id / duration 是字符串 /
 * path 为空）会一路写进 Dexie：脏记录既不能播放也不能清理，只能手动删库。
 * 现在导入前逐字段校验，任一字段不合规即**整份备份拒绝**（不做部分导入），
 * 并给出字段路径（如 `songs[3].duration`）让用户能定位到具体条目。
 *
 * 规范化：只保留 Song / Playlist 已知字段，未知字段丢弃，
 * 避免第三方备份把无关数据带进持久层。
 */

import type { Song } from '@/types/base'
import type { Playlist } from '@/types/playlist'
import { validateSmartRule } from '@/utils/smartRule'
import {
  BACKUP_FORMAT,
  BACKUP_STORAGE_KEYS,
  type BackupStorageKey,
} from '@/types/backup'

/** 单个字段问题：path 形如 `songs[3].duration`，可直接展示给用户 */
export interface BackupSchemaIssue {
  path: string
  message: string
}

/** zustand persist 信封（与 localStorage 存的 { state, version } 同形） */
export interface BackupStorageEnvelope {
  state: Record<string, unknown>
  version?: number
}

/** 通过校验并规范化后的备份内容 */
export interface ValidatedBackup {
  /** 来源：完整备份（带 format 魔数）/ D7 曲库快照（仅 songs） */
  source: 'full' | 'snapshot'
  songs: Song[]
  playlists: Playlist[]
  storage: Partial<Record<BackupStorageKey, BackupStorageEnvelope>>
}

export type BackupValidation =
  | { ok: true; backup: ValidatedBackup }
  | { ok: false; issues: BackupSchemaIssue[] }

/** 单次校验最多收集的问题数：畸形备份可能有上万条坏记录，避免提示刷屏 */
const MAX_ISSUES = 20

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 问题收集器：超过上限后只记数不再追加，避免万条坏记录拖垮提示与内存 */
class IssueCollector {
  readonly issues: BackupSchemaIssue[] = []
  private dropped = 0

  add(path: string, message: string): void {
    if (this.issues.length < MAX_ISSUES) this.issues.push({ path, message })
    else this.dropped++
  }

  get ok(): boolean {
    return this.issues.length === 0 && this.dropped === 0
  }

  get truncated(): boolean {
    return this.dropped > 0
  }

  toIssues(): BackupSchemaIssue[] {
    if (!this.truncated) return this.issues
    return [...this.issues, { path: '$', message: `另有 ${this.dropped} 处问题未列出` }]
  }
}

/** 可选字段类型表：出现即校验，缺省视为正常 */
const SONG_OPTIONAL_STRING_FIELDS = [
  'albumId', 'lyricPath', '_folder', 'genre', 'copyright',
  'releaseCompany', 'cover', 'searchKey',
] as const
const SONG_OPTIONAL_NUMBER_FIELDS = [
  'bitrate', 'sampleRate', 'year', 'releaseDate', 'fileMtime', 'fileSize', 'version',
] as const

/** 校验并规范化单首歌曲；不合规时把问题写进收集器并返回 null */
function normalizeSong(raw: unknown, path: string, issues: IssueCollector): Song | null {
  if (!isPlainObject(raw)) {
    issues.add(path, '期望对象')
    return null
  }
  const before = issues.issues.length
  if (!isNonEmptyString(raw.id)) issues.add(`${path}.id`, '缺少歌曲 id')
  if (!isNonEmptyString(raw.path)) issues.add(`${path}.path`, '缺少文件路径')
  for (const field of ['title', 'artist', 'album'] as const) {
    if (typeof raw[field] !== 'string') issues.add(`${path}.${field}`, '期望字符串')
  }
  for (const field of ['duration', 'addedAt', 'updatedAt'] as const) {
    if (!isFiniteNumber(raw[field])) issues.add(`${path}.${field}`, '期望有限数字')
  }
  for (const field of SONG_OPTIONAL_STRING_FIELDS) {
    const value = raw[field]
    if (value !== undefined && typeof value !== 'string') {
      issues.add(`${path}.${field}`, '期望字符串')
    }
  }
  for (const field of SONG_OPTIONAL_NUMBER_FIELDS) {
    const value = raw[field]
    if (value !== undefined && !isFiniteNumber(value)) {
      issues.add(`${path}.${field}`, '期望有限数字')
    }
  }
  if (issues.issues.length !== before) return null

  // 规范化：只保留已知字段（未知字段不进持久层）
  const song: Record<string, unknown> = {
    id: raw.id,
    path: raw.path,
    title: raw.title,
    artist: raw.artist,
    album: raw.album,
    duration: raw.duration,
    addedAt: raw.addedAt,
    updatedAt: raw.updatedAt,
  }
  for (const field of SONG_OPTIONAL_STRING_FIELDS) {
    if (raw[field] !== undefined) song[field] = raw[field]
  }
  for (const field of SONG_OPTIONAL_NUMBER_FIELDS) {
    if (raw[field] !== undefined) song[field] = raw[field]
  }
  return song as unknown as Song
}

/** 校验并规范化歌单：id / name / songIds 必填，其余可选字段按类型校验 */
function normalizePlaylist(raw: unknown, path: string, issues: IssueCollector): Playlist | null {
  if (!isPlainObject(raw)) {
    issues.add(path, '期望对象')
    return null
  }
  const before = issues.issues.length
  if (!isNonEmptyString(raw.id)) issues.add(`${path}.id`, '缺少歌单 id')
  if (typeof raw.name !== 'string') issues.add(`${path}.name`, '期望字符串')
  if (!Array.isArray(raw.songIds)) {
    issues.add(`${path}.songIds`, '期望歌曲 id 数组')
  } else if (raw.songIds.some((id) => typeof id !== 'string')) {
    issues.add(`${path}.songIds`, '歌曲 id 必须是字符串')
  }
  if (!isFiniteNumber(raw.createdAt)) issues.add(`${path}.createdAt`, '期望有限数字')
  if (!isFiniteNumber(raw.updatedAt)) issues.add(`${path}.updatedAt`, '期望有限数字')
  if (raw.version !== undefined && !isFiniteNumber(raw.version)) issues.add(`${path}.version`, '期望有限数字')
  // 智能规则：白名单字段校验 + 规范化（未知字段丢弃；非法区间/上限整份拒绝）
  let normalizedRule: Playlist['rule']
  if (raw.rule !== undefined && raw.rule !== null) {
    const result = validateSmartRule(raw.rule)
    if (!result.ok) {
      issues.add(`${path}.rule`, result.errors[0] ?? '智能规则无效')
    } else {
      normalizedRule = result.rule
    }
  }
  if (issues.issues.length !== before) return null

  const playlist: Record<string, unknown> = {
    id: raw.id,
    name: raw.name,
    songIds: raw.songIds,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  }
  if (raw.version !== undefined) playlist.version = raw.version
  if (normalizedRule) playlist.rule = normalizedRule
  return playlist as unknown as Playlist
}

/** 校验 storage 块：必须是 { 已知键: { state: 对象, version?: 数字 } } */
function normalizeStorage(
  raw: unknown,
  issues: IssueCollector,
): Partial<Record<BackupStorageKey, BackupStorageEnvelope>> {
  if (raw === undefined || raw === null) return {}
  if (!isPlainObject(raw)) {
    issues.add('storage', '期望对象')
    return {}
  }
  const storage: Partial<Record<BackupStorageKey, BackupStorageEnvelope>> = {}
  for (const key of BACKUP_STORAGE_KEYS) {
    const block = raw[key]
    if (block === undefined) continue
    if (!isPlainObject(block)) {
      issues.add(`storage.${key}`, '期望对象')
      continue
    }
    if (!isPlainObject(block.state)) {
      issues.add(`storage.${key}.state`, '期望对象')
      continue
    }
    const version = block.version
    if (version !== undefined && !isFiniteNumber(version)) {
      issues.add(`storage.${key}.version`, '期望有限数字')
      continue
    }
    storage[key] = version === undefined
      ? { state: block.state }
      : { state: block.state, version: version as number }
  }
  return storage
}

/**
 * 校验备份载荷并规范化。
 *
 * 接受两种形态：
 * - 完整备份：`format === 'qy-backup'` 且 `version` 为数字（storage / playlists 可为空）
 * - D7 曲库快照（主进程 library:export-snapshot）：无 format，只带 songs，
 *   此时要求 songs 非空（否则视为空壳，拒绝导入）
 */
export function validateBackupPayload(data: unknown): BackupValidation {
  const issues = new IssueCollector()
  if (!isPlainObject(data)) {
    return { ok: false, issues: [{ path: '$', message: '不是 JSON 对象' }] }
  }

  // 1) 格式标识
  const hasFormat = data.format !== undefined
  if (hasFormat) {
    if (data.format !== BACKUP_FORMAT) {
      issues.add('format', `期望 "${BACKUP_FORMAT}"`)
    }
    if (!isFiniteNumber(data.version)) {
      issues.add('version', '期望数字')
    }
  }

  // 2) 曲库
  const songsRaw = data.songs
  const songs: Song[] = []
  if (!Array.isArray(songsRaw)) {
    issues.add('songs', '期望歌曲数组')
  } else {
    for (let i = 0; i < songsRaw.length; i++) {
      const song = normalizeSong(songsRaw[i], `songs[${i}]`, issues)
      if (song) songs.push(song)
    }
  }
  // 快照不允许是空壳；完整备份允许 songs 为空（只迁移偏好 / 歌单）
  if (!hasFormat && Array.isArray(songsRaw) && songsRaw.length === 0) {
    issues.add('songs', '缺少曲库数据（既非完整备份也非有效曲库快照）')
  }

  // 3) 歌单
  const playlists: Playlist[] = []
  if (data.playlists !== undefined) {
    if (!Array.isArray(data.playlists)) {
      issues.add('playlists', '期望歌单数组')
    } else {
      for (let i = 0; i < data.playlists.length; i++) {
        const playlist = normalizePlaylist(data.playlists[i], `playlists[${i}]`, issues)
        if (playlist) playlists.push(playlist)
      }
    }
  } else if (hasFormat) {
    // 完整备份允许缺省（视为空），与旧版本产物兼容
  }

  // 4) 偏好块
  const storage = normalizeStorage(data.storage, issues)

  if (!issues.ok) return { ok: false, issues: issues.toIssues() }
  return {
    ok: true,
    backup: { source: hasFormat ? 'full' : 'snapshot', songs, playlists, storage },
  }
}
