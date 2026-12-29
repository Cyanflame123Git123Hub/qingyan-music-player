/**
 * 统一数据备份/恢复 类型定义
 *
 * 覆盖全部持久化介质：
 * - Dexie 曲库（songs / artists / albums）+ 侵权取证记录（infringementReports）+ 歌单（playlists）
 * - localStorage 各 zustand persist 块（settings / ui / audio / queue / diary）
 *
 * 兼容：主进程 D7 曲库快照（library:export-snapshot 产物，无 format 字段、
 * 仅 songs/artists/albums）可被识别并导入（playlists/storage 视为空）。
 *
 * 不包含插件数据（plugin:* 与 plugin_manager_state）：插件配置 / 沙盒数据请使用
 * 设置 → 插件「导出插件数据 / 导入插件数据」单独迁移。
 */

import type { Song, Artist, Album, InfringementReport } from './base'
import type { Playlist } from './playlist'

/** 备份文件魔数 */
export const BACKUP_FORMAT = 'qy-backup'
/** 备份格式版本（结构不兼容变更时 +1） */
export const BACKUP_FORMAT_VERSION = 1

/** 参与备份的 localStorage zustand persist 键（与各自 store 的 persist.name 对应） */
export const BACKUP_STORAGE_KEYS = [
  'qingyan-settings',
  'qingyan-ui',
  'qingyan-audio',
  'qingyan-queue',
  'qingyan-diary',
] as const

export type BackupStorageKey = (typeof BACKUP_STORAGE_KEYS)[number]

/** 完整数据备份（导出产物 / 自动备份落盘内容） */
export interface DataBackup {
  format: typeof BACKUP_FORMAT
  version: number
  exportedAt: string
  appVersion: string
  songs: Song[]
  artists: Artist[]
  albums: Album[]
  playlists: Playlist[]
  /**
   * 侵权取证记录（C-1）。旧版备份没有该字段，导入时视为空（不影响兼容）；
   * 记录里的附件路径（attachmentPath）指向本机附件目录，附件文件本身不在备份内。
   */
  infringementReports?: InfringementReport[]
  /** localStorage persist 块原样（zustand persist 信封 { state, version }） */
  storage: Partial<Record<BackupStorageKey, unknown>>
}

/** 导入结果统计 */
export interface BackupImportStats {
  /** 曲库歌曲：新增 */
  songsAdded: number
  /** 曲库歌曲：合并更新（不覆盖本地编辑字段） */
  songsUpdated: number
  /** 歌单：新增（本地缺失的才导入） */
  playlistsAdded: number
  /** 侵权取证记录：新增（本地已有同 id 记录不覆盖；songId 已不存在的孤儿记录跳过） */
  infringementReportsAdded: number
  /** 写回并应用到内存的 localStorage 块键名 */
  storageMerged: string[]
}

export interface BackupImportResult {
  ok: boolean
  errors: string[]
  stats: BackupImportStats
  /**
   * 导入失败时是否已回滚到导入前状态。
   * true = 本次改动全部撤销（数据未被破坏）；false = 未写入或回滚未完全成功。
   */
  rolledBack: boolean
}
