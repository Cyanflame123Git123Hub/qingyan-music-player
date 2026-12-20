/**
 * 脏数据 / 过时数据清理引擎
 *
 * 双重触发：
 * - 周期检测（调度器在 governanceStore 中维护）→ trigger='scheduled'
 * - 变更触发（文件系统事件 / 用户数据操作后）→ trigger='fs-change' | 'mutation'
 * - 启动 / 手动 → trigger='startup' | 'manual'
 *
 * 规则：
 * 1. missing_file：磁盘上不存在的歌曲条目
 * 2. duplicate_song：同名同时长重复条目（保留最早添加）
 * 3. playlist_missing_ref：歌单引用了不存在 / 已下架的歌曲 id
 * 4. broken_cover：封面路径不存在（仅清空封面，不删歌曲）
 * 5. expired_play_stats：超过保留期的播放统计（临时播放记录）
 * 6. expired_resume：超过保留期的断点续播记录
 * 7. expired_audit_log：超过保留期 / 条数上限的清理审计日志
 *
 * 非阻塞：所有遍历经 runChunked 分片，单切片预算默认 50ms；DB / IPC 均为异步。
 * 可回滚：执行前生成完整快照，写入审计日志；上层可调用回滚恢复。
 */

import type { FileStatEntry, Song } from '@/types'
import type { Playlist } from '@/types/playlist'
import type {
  CleanupCounts,
  CleanupLogEntry,
  CleanupReport,
  CleanupRuleId,
  CleanupRuleOutcome,
  CleanupSnapshot,
  CleanupTrigger,
  DataGovernanceConfig,
  PlaylistChangeSnapshot,
} from '@/types/governance'
import {
  AuditLogService,
  buildCleanupLog,
  createCleanupLogId,
  createEmptySnapshot,
} from './auditLog'
import { runChunked, type ChunkedRunResult } from './scheduler'
import { entityVersion, VersionConflictError } from './versioning'
import { normalizeSongTitle, isDuplicateSong } from '@/utils/songIdentity'

// ============================================================================
// Host 接口（由 cleanupHost 用真实 store 实现；测试可注入内存实现）
// ============================================================================

export interface PlayStatsEntry {
  path: string
  title?: string
  artist?: string
  count?: number
  lastPlayed?: number
  [key: string]: unknown
}

export interface PlayStatsSnapshot {
  totalPlays?: number
  totalTime?: number
  songs?: PlayStatsEntry[]
  artists?: unknown
  mostPlayed?: unknown
  lastPlayed?: { timestamp?: number; [key: string]: unknown } | null
  [key: string]: unknown
}

export interface ResumeSnapshot {
  songPath?: string | null
  position?: number
  savedAt?: number
}

export interface CleanupHost {
  /** 库是否已完成加载：未完成时不做"歌单引用"清理，避免误删 */
  isLibraryReady(): boolean
  listSongs(): Promise<Song[]>
  listPlaylists(): Promise<Playlist[]>
  statFiles(paths: string[]): Promise<Map<string, FileStatEntry>>
  /** 批量删除歌曲（DB + 内存 + 播放队列 / 当前播放） */
  removeSongs(ids: string[]): Promise<void>
  /** 从歌单移除失效引用；返回更新后的歌单，冲突时由实现重读重试，失败返回 undefined */
  removePlaylistSongIds(
    playlistId: string,
    songIds: string[],
    expectedVersion: number,
  ): Promise<Playlist | undefined>
  /** 清空封面（保留歌曲） */
  clearSongCovers(items: Array<{ songId: string; version: number }>): Promise<void>
  readPlayStats(): PlayStatsSnapshot | null
  purgePlayStats(paths: string[], clearLastPlayed: boolean): Promise<void>
  readResume(): ResumeSnapshot | null
  clearResume(): Promise<void>
}

// ============================================================================
// 纯检测辅助
// ============================================================================

interface SliceMetrics {
  maxSliceMs: number
  overBudgetSlices: number
  slices: number
}

function emptyMetrics(): SliceMetrics {
  return { maxSliceMs: 0, overBudgetSlices: 0, slices: 0 }
}

function mergeMetrics(target: SliceMetrics, run: ChunkedRunResult): void {
  target.maxSliceMs = Math.max(target.maxSliceMs, run.maxSliceMs)
  target.overBudgetSlices += run.overBudgetSlices
  target.slices += run.slices
}

/**
 * 分片查找重复歌曲（与 MusicLibrary 同一判定口径）。
 * 先按标题归一化分组（O(n)），再对每组按 addedAt 升序两两比较，
 * 避免全库 O(n²)，且每条记录的处理都在 runChunked 预算内。
 */
export async function detectDuplicatesChunked(
  songs: readonly Song[],
  config: DataGovernanceConfig,
  metrics: SliceMetrics,
  now: () => number,
): Promise<Song[]> {
  const groups = new Map<string, Song[]>()
  const grouping = await runChunked(
    songs,
    (song) => {
      const key = normalizeSongTitle(song.title)
      const group = groups.get(key)
      if (group) group.push(song)
      else groups.set(key, [song])
    },
    {
      budgetMs: config.performance.taskBudgetMs,
      chunkSize: config.performance.chunkSize,
      now,
    },
  )
  mergeMetrics(metrics, grouping)

  const groupList = [...groups.values()]
  const duplicates: Song[] = []
  const scanning = await runChunked(
    groupList,
    (group) => {
      if (group.length < 2) return
      group.sort((a, b) => a.addedAt - b.addedAt)
      const kept: Song[] = []
      for (const song of group) {
        let duplicate = false
        for (const existing of kept) {
          if (isDuplicateSong(song, existing)) {
            duplicate = true
            break
          }
        }
        if (duplicate) duplicates.push(song)
        else kept.push(song)
      }
    },
    {
      budgetMs: config.performance.taskBudgetMs,
      chunkSize: config.performance.chunkSize,
      now,
    },
  )
  mergeMetrics(metrics, scanning)
  return duplicates
}

// ============================================================================
// 执行结果
// ============================================================================

export interface RunCleanupResult {
  report: CleanupReport
  entry: CleanupLogEntry
}

export interface RunCleanupOptions {
  config: DataGovernanceConfig
  trigger: CleanupTrigger
  host: CleanupHost
  audit: AuditLogService
  now?: () => number
  /** 便于测试注入固定 id */
  logId?: string
}

interface DetectedState {
  missingSongs: Map<string, Song>
  duplicateSongs: Map<string, Song>
  playlistRefs: Array<{ playlist: Playlist; missingIds: string[] }>
  covers: Array<{ song: Song; cover: string }>
  statsRemoved: Array<{ path: string; entry: PlayStatsEntry }>
  statsClearLastPlayed: boolean
  statsLastPlayed: unknown
  resumePresent: boolean
  resumeSnapshot: ResumeSnapshot | null
  ruleOutcomes: Map<CleanupRuleId, CleanupRuleOutcome>
}

function outcome(
  id: CleanupRuleId,
  detected: number,
  applied: number,
  skipped?: string,
): CleanupRuleOutcome {
  return skipped ? { id, detected, applied, skipped } : { id, detected, applied }
}

function toReport(entry: CleanupLogEntry): CleanupReport {
  const { snapshot: _snapshot, ...report } = entry
  void _snapshot
  return report
}

// ============================================================================
// 主流程
// ============================================================================

export async function runCleanup(options: RunCleanupOptions): Promise<RunCleanupResult> {
  const { config, trigger, host, audit } = options
  const now = options.now ?? (() => Date.now())
  const startedAt = now()
  const id = options.logId ?? createCleanupLogId(startedAt)
  const metrics = emptyMetrics()
  const errors: string[] = []

  let songs: Song[]
  let playlists: Playlist[]
  const snapshot: CleanupSnapshot = createEmptySnapshot()
  const counts: CleanupCounts = {
    removedSongs: 0,
    playlistsUpdated: 0,
    coversCleared: 0,
    playStatsPurged: 0,
    resumeCleared: 0,
    logsPruned: 0,
  }
  const detected: DetectedState = {
    missingSongs: new Map(),
    duplicateSongs: new Map(),
    playlistRefs: [],
    covers: [],
    statsRemoved: [],
    statsClearLastPlayed: false,
    statsLastPlayed: null,
    resumePresent: false,
    resumeSnapshot: null,
    ruleOutcomes: new Map(),
  }
  let fatalError: string | undefined

  try {
    songs = await host.listSongs()
    playlists = await host.listPlaylists()

    // ---------- 文件存在性（一次批量 IPC，异步非阻塞） ----------
    const needStat =
      songs.length > 0 &&
      (config.rules.missing_file.enabled || config.rules.broken_cover.enabled)
    let stats = new Map<string, FileStatEntry>()
    let statAvailable = false
    if (needStat) {
      const targets: string[] = []
      for (const song of songs) {
        targets.push(song.path)
        if (song.cover) targets.push(song.cover)
      }
      try {
        stats = await host.statFiles(targets)
        // 契约：正常应返回每个请求路径的条目。全空视为通道不可用（而非"全部消失"），
        // 避免一次 IPC 故障把整个曲库误判为失效。
        statAvailable = targets.length > 0 && stats.size > 0
      } catch {
        statAvailable = false
      }
    }

    // ---------- 规则 1：失效文件 ----------
    if (!config.rules.missing_file.enabled) {
      detected.ruleOutcomes.set('missing_file', outcome('missing_file', 0, 0, 'disabled'))
    } else if (!statAvailable) {
      detected.ruleOutcomes.set(
        'missing_file',
        outcome('missing_file', 0, 0, needStat ? 'stat-unavailable' : 'empty-library'),
      )
    } else {
      const run = await runChunked(
        songs,
        (song) => {
          const entry = stats.get(song.path)
          // 仅明确缺失（ENOENT/ENOTDIR）才判定失效；权限/I/O 等未知故障与未返回条目一律保留
          if (entry && entry.missing === true) detected.missingSongs.set(song.id, song)
        },
        {
          budgetMs: config.performance.taskBudgetMs,
          chunkSize: config.performance.chunkSize,
          now,
        },
      )
      mergeMetrics(metrics, run)
      detected.ruleOutcomes.set('missing_file', outcome('missing_file', detected.missingSongs.size, 0))
    }

    // ---------- 规则 2：重复条目 ----------
    if (!config.rules.duplicate_song.enabled) {
      detected.ruleOutcomes.set('duplicate_song', outcome('duplicate_song', 0, 0, 'disabled'))
    } else {
      const duplicates = await detectDuplicatesChunked(songs, config, metrics, now)
      for (const song of duplicates) detected.duplicateSongs.set(song.id, song)
      detected.ruleOutcomes.set('duplicate_song', outcome('duplicate_song', duplicates.length, 0))
    }

    // ---------- 规则 3：歌单失效引用 ----------
    if (!config.rules.playlist_missing_ref.enabled) {
      detected.ruleOutcomes.set(
        'playlist_missing_ref',
        outcome('playlist_missing_ref', 0, 0, 'disabled'),
      )
    } else if (!host.isLibraryReady() || songs.length === 0) {
      detected.ruleOutcomes.set(
        'playlist_missing_ref',
        outcome('playlist_missing_ref', 0, 0, 'library-not-ready'),
      )
    } else {
      const existingIds = new Set(songs.map((song) => song.id))
      const run = await runChunked(
        playlists,
        (playlist) => {
          const missingIds = playlist.songIds.filter((songId) => !existingIds.has(songId))
          if (missingIds.length > 0) detected.playlistRefs.push({ playlist, missingIds })
        },
        {
          budgetMs: config.performance.taskBudgetMs,
          chunkSize: config.performance.chunkSize,
          now,
        },
      )
      mergeMetrics(metrics, run)
      const refCount = detected.playlistRefs.reduce((sum, item) => sum + item.missingIds.length, 0)
      detected.ruleOutcomes.set(
        'playlist_missing_ref',
        outcome('playlist_missing_ref', refCount, 0),
      )
    }

    // ---------- 规则 4：失效封面 ----------
    if (!config.rules.broken_cover.enabled) {
      detected.ruleOutcomes.set('broken_cover', outcome('broken_cover', 0, 0, 'disabled'))
    } else if (!statAvailable) {
      detected.ruleOutcomes.set('broken_cover', outcome('broken_cover', 0, 0, 'stat-unavailable'))
    } else {
      const run = await runChunked(
        songs,
        (song) => {
          if (!song.cover) return
          const entry = stats.get(song.cover)
          if (entry && entry.missing === true) detected.covers.push({ song, cover: song.cover })
        },
        {
          budgetMs: config.performance.taskBudgetMs,
          chunkSize: config.performance.chunkSize,
          now,
        },
      )
      mergeMetrics(metrics, run)
      detected.ruleOutcomes.set('broken_cover', outcome('broken_cover', detected.covers.length, 0))
    }

    // ---------- 规则 5：过期播放统计 ----------
    if (!config.rules.expired_play_stats.enabled) {
      detected.ruleOutcomes.set('expired_play_stats', outcome('expired_play_stats', 0, 0, 'disabled'))
    } else {
      const playStats = host.readPlayStats()
      const cutoff = now() - config.retention.playbackStatsDays * 24 * 60 * 60 * 1000
      let clearLastPlayed = false
      if (playStats) {
        const entries = Array.isArray(playStats.songs) ? playStats.songs : []
        if (entries.length > 0) {
          const run = await runChunked(
            entries,
            (entry) => {
              if (!entry || typeof entry.path !== 'string') return
              const lastPlayed = typeof entry.lastPlayed === 'number' ? entry.lastPlayed : 0
              if (lastPlayed > 0 && lastPlayed < cutoff) {
                detected.statsRemoved.push({ path: entry.path, entry })
              }
            },
            {
              budgetMs: config.performance.taskBudgetMs,
              chunkSize: config.performance.chunkSize,
              now,
            },
          )
          mergeMetrics(metrics, run)
        }
        const lastPlayedAt = playStats.lastPlayed?.timestamp
        detected.statsLastPlayed = playStats.lastPlayed ?? null
        if (typeof lastPlayedAt === 'number' && lastPlayedAt > 0 && lastPlayedAt < cutoff) {
          clearLastPlayed = true
        }
      }
      detected.statsClearLastPlayed = clearLastPlayed
      const detectedCount = detected.statsRemoved.length + (clearLastPlayed ? 1 : 0)
      detected.ruleOutcomes.set(
        'expired_play_stats',
        outcome('expired_play_stats', detectedCount, 0),
      )
    }

    // ---------- 规则 6：过期续播记录 ----------
    if (!config.rules.expired_resume.enabled) {
      detected.ruleOutcomes.set('expired_resume', outcome('expired_resume', 0, 0, 'disabled'))
    } else {
      const resume = host.readResume()
      detected.resumeSnapshot = resume
      const cutoff = now() - config.retention.resumeRecordDays * 24 * 60 * 60 * 1000
      const savedAt = typeof resume?.savedAt === 'number' ? resume.savedAt : 0
      detected.resumePresent = !!resume && savedAt > 0 && savedAt < cutoff
      detected.ruleOutcomes.set(
        'expired_resume',
        outcome('expired_resume', detected.resumePresent ? 1 : 0, 0),
      )
    }

    // ---------- 快照（执行前构建，确保回滚数据完整） ----------
    const removals = new Map<string, Song>()
    for (const [songId, song] of detected.missingSongs) removals.set(songId, song)
    for (const [songId, song] of detected.duplicateSongs) removals.set(songId, song)
    snapshot.songs = [...removals.values()]

    snapshot.playlists = detected.playlistRefs.map<PlaylistChangeSnapshot>(({ playlist, missingIds }) => {
      const missing = new Set(missingIds)
      const after: Playlist = {
        ...playlist,
        songIds: playlist.songIds.filter((songId) => !missing.has(songId)),
        updatedAt: now(),
        version: entityVersion(playlist) + 1,
      }
      return { id: playlist.id, before: playlist, after, missingSongIds: missingIds }
    })

    snapshot.covers = detected.covers.map(({ song, cover }) => ({
      songId: song.id,
      cover,
      songVersion: entityVersion(song),
    }))

    snapshot.playStats = detected.statsRemoved.map((item) => ({ path: item.path, entry: item.entry }))
    snapshot.playStatsLastPlayed = detected.statsClearLastPlayed ? detected.statsLastPlayed : null
    snapshot.resume = detected.resumePresent ? detected.resumeSnapshot : null

    // ---------- 执行变更（全部为异步 IO，不阻塞主线程） ----------
    let removalSucceeded = false
    if (snapshot.songs.length > 0) {
      try {
        await host.removeSongs(snapshot.songs.map((song) => song.id))
        counts.removedSongs = snapshot.songs.length
        removalSucceeded = true
      } catch (error) {
        errors.push(`removeSongs: ${errorText(error)}`)
      }
    }
    const missingOutcome = detected.ruleOutcomes.get('missing_file')
    if (missingOutcome) {
      missingOutcome.applied = removalSucceeded ? detected.missingSongs.size : 0
    }
    const dupOutcome = detected.ruleOutcomes.get('duplicate_song')
    if (dupOutcome) {
      dupOutcome.applied = removalSucceeded ? detected.duplicateSongs.size : 0
    }

    let playlistRefApplied = 0
    for (const change of snapshot.playlists) {
      try {
        const updated = await host.removePlaylistSongIds(
          change.before.id,
          change.missingSongIds ?? change.before.songIds.filter((songId) => !change.after.songIds.includes(songId)),
          entityVersion(change.before),
        )
        if (updated) {
          counts.playlistsUpdated++
          playlistRefApplied += change.before.songIds.length - updated.songIds.length
        }
      } catch (error) {
        if (!(error instanceof VersionConflictError)) {
          errors.push(`playlist ${change.before.id}: ${errorText(error)}`)
        }
      }
    }
    const playlistOutcome = detected.ruleOutcomes.get('playlist_missing_ref')
    if (playlistOutcome) playlistOutcome.applied = playlistRefApplied

    if (snapshot.covers.length > 0) {
      try {
        await host.clearSongCovers(
          snapshot.covers.map((item) => ({ songId: item.songId, version: item.songVersion })),
        )
        counts.coversCleared = snapshot.covers.length
      } catch (error) {
        errors.push(`clearCovers: ${errorText(error)}`)
      }
    }
    const coverOutcome = detected.ruleOutcomes.get('broken_cover')
    if (coverOutcome) coverOutcome.applied = counts.coversCleared

    if (detected.statsRemoved.length > 0 || detected.statsClearLastPlayed) {
      try {
        await host.purgePlayStats(
          detected.statsRemoved.map((item) => item.path),
          detected.statsClearLastPlayed,
        )
        counts.playStatsPurged =
          detected.statsRemoved.length + (detected.statsClearLastPlayed ? 1 : 0)
      } catch (error) {
        errors.push(`purgePlayStats: ${errorText(error)}`)
      }
    }
    const statsOutcome = detected.ruleOutcomes.get('expired_play_stats')
    if (statsOutcome) statsOutcome.applied = counts.playStatsPurged

    if (detected.resumePresent) {
      try {
        await host.clearResume()
        counts.resumeCleared = 1
      } catch (error) {
        errors.push(`clearResume: ${errorText(error)}`)
      }
    }
    const resumeOutcome = detected.ruleOutcomes.get('expired_resume')
    if (resumeOutcome) resumeOutcome.applied = counts.resumeCleared

    // ---------- 规则 7：审计日志自身的保留期淘汰 ----------
    if (!config.rules.expired_audit_log.enabled) {
      detected.ruleOutcomes.set('expired_audit_log', outcome('expired_audit_log', 0, 0, 'disabled'))
    } else {
      try {
        const pruned = await audit.prune(config.retention)
        snapshot.prunedLogIds = pruned.prunedIds
        counts.logsPruned = pruned.prunedIds.length
        detected.ruleOutcomes.set(
          'expired_audit_log',
          outcome('expired_audit_log', pruned.prunedIds.length, pruned.prunedIds.length),
        )
      } catch (error) {
        errors.push(`pruneAuditLog: ${errorText(error)}`)
        detected.ruleOutcomes.set('expired_audit_log', outcome('expired_audit_log', 0, 0, 'error'))
      }
    }
  } catch (error) {
    fatalError = errorText(error)
    errors.push(fatalError)
  }

  const finishedAt = now()
  const rules: CleanupRuleOutcome[] = [...detected.ruleOutcomes.values()]
  // 保证规则顺序稳定（便于 UI / 报告阅读）
  const ruleOrder: CleanupRuleId[] = [
    'missing_file',
    'duplicate_song',
    'playlist_missing_ref',
    'broken_cover',
    'expired_play_stats',
    'expired_resume',
    'expired_audit_log',
  ]
  rules.sort((a, b) => ruleOrder.indexOf(a.id) - ruleOrder.indexOf(b.id))
  const incomplete = rules.some((rule) => rule.applied < rule.detected)
  const status: CleanupLogEntry['status'] = fatalError
    ? 'failed'
    : errors.length > 0 || incomplete
      ? 'partial'
      : 'success'

  const entry = buildCleanupLog({
    id,
    trigger,
    startedAt,
    finishedAt,
    status,
    rules,
    counts,
    maxSliceMs: metrics.maxSliceMs,
    overBudgetSlices: metrics.overBudgetSlices,
    snapshot,
    error: errors.length > 0 ? errors.join(' | ') : undefined,
  })

  try {
    await audit.append(entry)
  } catch {
    // 审计写入失败不能让清理结果丢失：仍返回 report，由上层提示
  }

  return { report: toReport(entry), entry }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
