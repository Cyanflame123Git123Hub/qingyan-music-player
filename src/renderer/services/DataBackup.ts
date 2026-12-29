/**
 * DataBackup - 统一数据备份/恢复服务
 *
 * 覆盖全部持久化介质，产出单一可迁移的 JSON 备份文件：
 * - Dexie 曲库（songs / artists / albums）、侵权取证记录（infringementReports）与歌单（playlists）
 * - localStorage 各 zustand persist 块（settings / ui / audio / queue / diary）
 *
 * 导入安全合并语义（不删除本地独有数据）：
 * - 先做字段级 schema 校验（services/backupSchema），畸形备份整份拒绝，不写持久层
 * - 写入前采集快照，任一阶段失败按快照回滚（曲库 / 取证记录 / 歌单 / 偏好 / 内存），全有或全无
 * - 歌曲：upsertSongs(override=false)——补缺 + 只填充 undefined 字段，
 *   本地用户编辑值永不覆盖；artists/albums 由全量歌曲重新派生
 * - 侵权取证记录：只补本地缺失的 id（同 id 本地优先）；songId 不在曲库内的记录跳过
 * - 歌单：importMissing——只补齐本地缺失的（本地编辑优先）
 * - storage 块：按键合并写回 localStorage，本地已有字段优先；
 *   diary 的 dailyRecords/posts 按 key/id 并集（两边都保留）
 *
 * 不包含插件数据：`plugin:*`（插件配置、续播位置、播放统计等）与 `plugin_manager_state`
 * （启用 / 移除记录）不在此备份范围内，插件数据请使用 `plugins/pluginDataTransfer`
 * （设置 → 插件「导出插件数据 / 导入插件数据」）单独迁移。
 *
 * 兼容：主进程 D7 曲库快照（无 format 字段、仅 songs/artists/albums）
 * 可被识别并导入（playlists/storage 视为空）。
 */

import { getMusicLibrary, useLibraryStore } from '@/stores/libraryStore'
import { getPlaylistService } from '@/services/PlaylistService'
import { usePlaylistStore } from '@/stores/playlistStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUIStore, normalizeSpectrumMode } from '@/stores/uiStore'
import { useAudioStore } from '@/stores/audioStore'
import { useQueueStore } from '@/stores/queueStore'
import { useDiaryStore } from '@/stores/diaryStore'
import { validateBackupPayload } from '@/services/backupSchema'
import type { Song, InfringementReport } from '@/types/base'
import type { Playlist } from '@/types/playlist'
import {
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  BACKUP_STORAGE_KEYS,
  type DataBackup,
  type BackupImportResult,
  type BackupStorageKey,
} from '@/types/backup'
import { err, log } from '@/utils/helpers'

// ============================================================================
// localStorage 块读写（zustand persist 信封 { state, version }）
// ============================================================================

interface PersistEnvelope {
  state: Record<string, unknown>
  version?: number
}

function readEnvelope(key: BackupStorageKey): PersistEnvelope | null {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === 'object' && 'state' in (parsed as Record<string, unknown>)) {
      const env = parsed as PersistEnvelope
      return { state: (env.state ?? {}) as Record<string, unknown>, version: env.version }
    }
    return null
  } catch {
    return null
  }
}

function writeEnvelope(key: BackupStorageKey, envelope: PersistEnvelope): void {
  localStorage.setItem(key, JSON.stringify(envelope))
}

// ============================================================================
// 构建备份
// ============================================================================

/** 读主进程注入的应用版本（构建期冻结的真源），不可用时降级 */
async function resolveAppVersion(): Promise<string> {
  try {
    const info = await window.electronAPI?.getAppInfo?.()
    if (info?.version) return info.version
  } catch { /* 通道不可用 */ }
  return 'unknown'
}

/** 构建全量备份（从 Dexie 与 localStorage 读权威源，避免内存 Map 漏更新） */
export async function buildBackup(): Promise<DataBackup> {
  const library = getMusicLibrary()
  await library.init()
  const [libData, playlists, infringementReports] = await Promise.all([
    library.getAll(),
    getPlaylistService().getAll('name'),
    library.getAllInfringementReports(),
  ])

  const storage: DataBackup['storage'] = {}
  for (const key of BACKUP_STORAGE_KEYS) {
    const env = readEnvelope(key)
    if (env) storage[key] = env
  }

  return {
    format: BACKUP_FORMAT,
    version: BACKUP_FORMAT_VERSION,
    exportedAt: new Date().toISOString(),
    appVersion: await resolveAppVersion(),
    songs: libData.songs,
    artists: libData.artists,
    albums: libData.albums,
    playlists,
    infringementReports,
    storage,
  }
}

// ============================================================================
// 导入备份（字段级校验 + 全有或全无 + 失败回滚）
// ============================================================================

/** 导入前的持久层 + 内存快照：任一阶段失败时据此整份还原 */
interface BackupSnapshot {
  songs: Song[]
  playlists: Playlist[]
  /** 取证记录（C-1）；缺省表示旧调用未采集，回滚时跳过该步 */
  infringementReports?: InfringementReport[]
  storage: Partial<Record<BackupStorageKey, PersistEnvelope>>
  /** 内存 store 状态（含动作引用；回滚时整体 setState 回去） */
  stores: {
    settings: ReturnType<typeof useSettingsStore.getState>
    ui: ReturnType<typeof useUIStore.getState>
    audio: ReturnType<typeof useAudioStore.getState>
    queue: ReturnType<typeof useQueueStore.getState>
    diary: ReturnType<typeof useDiaryStore.getState>
  }
}

/** 回滚所需的持久层入口（默认取真实服务；单测注入替身验证回滚顺序） */
export interface BackupRollbackDeps {
  getAllSongs: () => Promise<Song[]>
  /** 删除本次导入新增的歌曲（只删记录） */
  removeSongs: (ids: string[]) => Promise<number>
  /** 用快照里的原始记录覆盖写回 */
  restoreSongs: (songs: Song[]) => Promise<void>
  /** 重新派生 artists / albums */
  syncTaxonomy: () => Promise<void>
  getAllPlaylists: () => Promise<Playlist[]>
  deletePlaylist: (id: string) => Promise<void>
  getAllInfringementReports: () => Promise<InfringementReport[]>
  /** 删除本次导入新增的取证记录 */
  removeInfringementReports: (ids: string[]) => Promise<number>
  /** 用快照原值覆盖写回取证记录 */
  restoreInfringementReports: (reports: InfringementReport[]) => Promise<void>
  writeStorage: (key: BackupStorageKey, envelope: PersistEnvelope) => void
  removeStorage: (key: BackupStorageKey) => void
  /** 内存 store / 列表复位 */
  reloadMemory: (snapshot: BackupSnapshot) => Promise<void>
}

function defaultRollbackDeps(): BackupRollbackDeps {
  return {
    getAllSongs: () => getMusicLibrary().getAllSongs(),
    removeSongs: (ids) => getMusicLibrary().removeStaleSongs(ids),
    restoreSongs: (songs) => getMusicLibrary().addSongs(songs),
    syncTaxonomy: async () => {
      const library = getMusicLibrary()
      await library.syncArtistsAndAlbums(await library.getAllSongs())
    },
    getAllPlaylists: () => getPlaylistService().getAll(),
    deletePlaylist: (id) => getPlaylistService().delete(id),
    getAllInfringementReports: () => getMusicLibrary().getAllInfringementReports(),
    removeInfringementReports: (ids) => getMusicLibrary().removeInfringementReports(ids),
    restoreInfringementReports: (reports) => getMusicLibrary().restoreInfringementReports(reports),
    writeStorage: (key, envelope) => writeEnvelope(key, envelope),
    removeStorage: (key) => localStorage.removeItem(key),
    reloadMemory: async (snapshot) => {
      // 偏好块：直接回到导入前的内存状态（zustand persist 会顺带把同一份数据写回）
      useSettingsStore.setState(snapshot.stores.settings)
      useUIStore.setState(snapshot.stores.ui)
      useAudioStore.setState(snapshot.stores.audio)
      useQueueStore.setState(snapshot.stores.queue)
      useDiaryStore.setState(snapshot.stores.diary)
      // 曲库 / 歌单：以 DB 为权威源重新加载
      await useLibraryStore.getState().loadLibrary()
      await usePlaylistStore.getState().loadPlaylists()
    },
  }
}

/** 采集导入前快照（只读，不产生副作用） */
async function captureSnapshot(): Promise<BackupSnapshot> {
  const library = getMusicLibrary()
  await library.init()
  const storage: Partial<Record<BackupStorageKey, PersistEnvelope>> = {}
  for (const key of BACKUP_STORAGE_KEYS) {
    const env = readEnvelope(key)
    if (env) storage[key] = env
  }
  return {
    songs: await library.getAllSongs(),
    playlists: await getPlaylistService().getAll(),
    infringementReports: await library.getAllInfringementReports(),
    storage,
    stores: {
      settings: useSettingsStore.getState(),
      ui: useUIStore.getState(),
      audio: useAudioStore.getState(),
      queue: useQueueStore.getState(),
      diary: useDiaryStore.getState(),
    },
  }
}

/**
 * 按快照回滚一次导入：删除本次新增的歌曲 / 歌单，覆盖写回原始记录，
 * 还原 localStorage 块与内存 store。
 *
 * 返回回滚过程中新的失败项（空数组 = 回滚完全成功）。
 * 顺序：先曲库（含派生表），再歌单，最后偏好与内存，任一步失败不影响其余步骤继续。
 */
export async function rollbackImport(
  snapshot: BackupSnapshot,
  overrides: Partial<BackupRollbackDeps> = {},
): Promise<string[]> {
  const deps = { ...defaultRollbackDeps(), ...overrides }
  const failures: string[] = []
  const describe = (e: unknown): string => (e instanceof Error ? e.message : String(e))

  try {
    const beforeIds = new Set(snapshot.songs.map((s) => s.id))
    const current = await deps.getAllSongs()
    const addedIds = current.filter((s) => !beforeIds.has(s.id)).map((s) => s.id)
    if (addedIds.length > 0) await deps.removeSongs(addedIds)
    // 原值覆盖写回：被本次导入补字段 / 改版本的记录都回到导入前
    if (snapshot.songs.length > 0) await deps.restoreSongs(snapshot.songs)
    await deps.syncTaxonomy()
  } catch (e) {
    failures.push(`曲库回滚失败：${describe(e)}`)
  }

  if (snapshot.infringementReports !== undefined) {
    try {
      const beforeIds = new Set(snapshot.infringementReports.map((r) => r.id))
      const current = await deps.getAllInfringementReports()
      const addedIds = current.filter((r) => !beforeIds.has(r.id)).map((r) => r.id)
      if (addedIds.length > 0) await deps.removeInfringementReports(addedIds)
      // 原值覆盖写回：被本次导入补写 / 改版本的记录都回到导入前
      if (snapshot.infringementReports.length > 0) {
        await deps.restoreInfringementReports(snapshot.infringementReports)
      }
    } catch (e) {
      failures.push(`取证记录回滚失败：${describe(e)}`)
    }
  }

  try {
    const beforeIds = new Set(snapshot.playlists.map((p) => p.id))
    const current = await deps.getAllPlaylists()
    for (const playlist of current) {
      if (!beforeIds.has(playlist.id)) await deps.deletePlaylist(playlist.id)
    }
  } catch (e) {
    failures.push(`歌单回滚失败：${describe(e)}`)
  }

  for (const key of BACKUP_STORAGE_KEYS) {
    try {
      const env = snapshot.storage[key]
      if (env) deps.writeStorage(key, env)
      else deps.removeStorage(key)
    } catch (e) {
      failures.push(`${key} 回滚失败：${describe(e)}`)
    }
  }

  try {
    await deps.reloadMemory(snapshot)
  } catch (e) {
    failures.push(`内存状态复位失败：${describe(e)}`)
  }

  return failures
}

/** 深合并 state 对象：backup 填充本地缺失的字段，本地已有字段优先 */
function mergeState(local: Record<string, unknown>, backup: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...backup }
  for (const [k, v] of Object.entries(local)) {
    if (v === undefined) continue
    if (k in backup) {
      // 两边都有：对象则再深一层，其它本地优先
      if (v && typeof v === 'object' && !Array.isArray(v) && backup[k] && typeof backup[k] === 'object' && !Array.isArray(backup[k])) {
        merged[k] = { ...(backup[k] as Record<string, unknown>), ...(v as Record<string, unknown>) }
      } else {
        merged[k] = v
      }
    } else {
      merged[k] = v
    }
  }
  return merged
}

/**
 * 按 id 并集合并数组（diary posts 用）：两边保留，同 id 时本地优先。
 */
function unionById<T extends { id: string }>(local: T[], backup: T[]): T[] {
  const byId = new Map<string, T>()
  for (const item of backup) byId.set(item.id, item)
  for (const item of local) byId.set(item.id, item)
  return [...byId.values()]
}

/** 普通对象 map 并集（diary dailyRecords 用）：两边保留，同 key 时本地优先 */
function unionRecordMap(local: unknown, backup: unknown): Record<string, unknown> {
  const l = local && typeof local === 'object' ? (local as Record<string, unknown>) : {}
  const b = backup && typeof backup === 'object' ? (backup as Record<string, unknown>) : {}
  return { ...b, ...l }
}

/** diary 块专用合并：dailyRecords 按日期键并集、posts 按 id 并集 */
function mergeDiary(local: Record<string, unknown>, backup: Record<string, unknown>): Record<string, unknown> {
  const merged = mergeState(local, backup)
  merged.dailyRecords = unionRecordMap(local.dailyRecords, backup.dailyRecords)
  merged.calendarEvents = unionRecordMap(local.calendarEvents, backup.calendarEvents)
  merged.posts = unionById(
    Array.isArray(local.posts) ? local.posts : [],
    Array.isArray(backup.posts) ? backup.posts : [],
  ) as never
  return merged
}

/**
 * 导入备份并应用到持久层 + 内存 store。
 *
 * 语义（A6）：全有或全无。
 * 1) 先做字段级 schema 校验，畸形备份整份拒绝（不写任何持久层）；
 * 2) 写入前采集快照，任一阶段抛错即按快照回滚（曲库 / 歌单 / 偏好 / 内存），
 *    结果里的 rolledBack 表明是否回滚成功；回滚本身失败时如实上报，不假装成功。
 */
export async function importBackup(data: unknown): Promise<BackupImportResult> {
  const validation = validateBackupPayload(data)
  if (!validation.ok) {
    const errors = validation.issues.map((i) => `${i.path}：${i.message}`)
    err('[DataBackup] 备份校验失败，已拒绝导入（未写入任何数据）：', errors)
    return { ok: false, errors, stats: emptyStats(), rolledBack: false }
  }
  const parsed = validation.backup

  // 写入前快照：只读采集，失败也不会留下半份数据
  let snapshot: BackupSnapshot
  try {
    snapshot = await captureSnapshot()
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e)
    return {
      ok: false,
      errors: [`读取当前数据失败，已取消导入：${reason}`],
      stats: emptyStats(),
      rolledBack: false,
    }
  }

  let songsAdded = 0
  let songsUpdated = 0
  let playlistsAdded = 0
  let infringementReportsAdded = 0
  const storageMerged: string[] = []

  try {
    // ── 1. 曲库：upsert 合并（不覆盖本地编辑）+ 重新派生 artists/albums ──
    if (parsed.songs.length > 0) {
      const library = getMusicLibrary()
      const result = await library.upsertSongs(parsed.songs, false)
      songsAdded = result.added
      songsUpdated = result.updated
      // 用合并后的全量歌曲重新派生 artists/albums，保持分类与歌曲一致
      await library.syncArtistsAndAlbums(await library.getAllSongs())
      // 内存同步：loadLibrary 从 IndexedDB 重读全表（含 artists/albums 派生）
      await useLibraryStore.getState().loadLibrary()
    }

    // ── 2. 侵权取证记录：只补缺失（本地已有同 id 不覆盖；依赖上一步歌曲已入库） ──
    if (parsed.infringementReports.length > 0) {
      infringementReportsAdded = await getMusicLibrary().importInfringementReports(parsed.infringementReports)
    }

    // ── 3. 歌单：只补缺失 ──
    if (parsed.playlists.length > 0) {
      playlistsAdded = await getPlaylistService().importMissing(parsed.playlists)
      await usePlaylistStore.getState().loadPlaylists()
    }

    // ── 4. localStorage 块：按键合并写回 + 应用到内存 store ──
    for (const key of BACKUP_STORAGE_KEYS) {
      const backupBlock = parsed.storage[key]
      if (!backupBlock) continue
      const localEnv = readEnvelope(key)
      const localState = localEnv?.state ?? {}
      const mergedState =
        key === 'qingyan-diary'
          ? mergeDiary(localState, backupBlock.state)
          : mergeState(localState, backupBlock.state)
      // 写失败（配额 / 隐私模式）会抛错 → 交给外层统一回滚
      writeEnvelope(key, { state: mergedState, version: localEnv?.version ?? backupBlock.version })
      storageMerged.push(key)
      applyMergedStorageToStores(key, mergedState)
    }
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e)
    const rollbackFailures = await rollbackImport(snapshot)
    const rolledBack = rollbackFailures.length === 0
    const errors = [
      rolledBack
        ? `导入失败（${reason}），本次改动已全部回滚，数据保持导入前状态`
        : `导入失败（${reason}），且回滚未完全成功，请核对曲库与设置`,
      ...rollbackFailures,
    ]
    err('[DataBackup] 导入失败：', errors)
    return {
      ok: false,
      errors,
      stats: { songsAdded, songsUpdated, playlistsAdded, infringementReportsAdded, storageMerged },
      rolledBack,
    }
  }

  if (storageMerged.length > 0) {
    log(`[DataBackup] storage 块已合并写回：${storageMerged.join(', ')}`)
  }
  log(
    `[DataBackup] 导入完成：歌曲 +${songsAdded}/~${songsUpdated}，歌单 +${playlistsAdded}，` +
      `取证记录 +${infringementReportsAdded}，storage ${storageMerged.length} 块`,
  )

  return {
    ok: true,
    errors: [],
    stats: { songsAdded, songsUpdated, playlistsAdded, infringementReportsAdded, storageMerged },
    rolledBack: false,
  }
}

/** 把合并后的 state 应用到对应内存 store（zustand persist 不监听外部 localStorage 变化）。
 * 各字段取自合并结果（可能 undefined），按各 store 的持久化字段逐字段收窄；
 * 未导出 store 接口，用 ReturnType<typeof getState> 派生 patch 类型。 */
function applyMergedStorageToStores(key: BackupStorageKey, state: Record<string, unknown>): void {
  switch (key) {
    case 'qingyan-settings': {
      type SP = Partial<ReturnType<typeof useSettingsStore.getState>>
      const s = state as Record<string, unknown>
      useSettingsStore.setState({
        theme: (s.theme as SP['theme']) ?? undefined,
        themePreset: (s.themePreset as SP['themePreset']) ?? undefined,
        accentColor: (s.accentColor as SP['accentColor']) ?? undefined,
        language: (s.language as SP['language']) ?? undefined,
        musicFolders: (s.musicFolders as SP['musicFolders']) ?? undefined,
        volume: (s.volume as SP['volume']) ?? undefined,
        globalShortcuts: (s.globalShortcuts as SP['globalShortcuts']) ?? undefined,
        rememberLastPosition: (s.rememberLastPosition as SP['rememberLastPosition']) ?? undefined,
        dynamicBackgroundEnabled: (s.dynamicBackgroundEnabled as SP['dynamicBackgroundEnabled']) ?? undefined,
        dynBgBlur: (s.dynBgBlur as SP['dynBgBlur']) ?? undefined,
        dynBgBrightness: (s.dynBgBrightness as SP['dynBgBrightness']) ?? undefined,
        dynBgTransitionMs: (s.dynBgTransitionMs as SP['dynBgTransitionMs']) ?? undefined,
        dynBgEffect: (s.dynBgEffect as SP['dynBgEffect']) ?? undefined,
        dynBgPulse: (s.dynBgPulse as SP['dynBgPulse']) ?? undefined,
        spectrumBackgroundEnabled: (s.spectrumBackgroundEnabled as SP['spectrumBackgroundEnabled']) ?? undefined,
        autoBackupEnabled: (s.autoBackupEnabled as SP['autoBackupEnabled']) ?? undefined,
        autoBackupIntervalDays: (s.autoBackupIntervalDays as SP['autoBackupIntervalDays']) ?? undefined,
        audioEngine: (s.audioEngine as SP['audioEngine']) ?? undefined,
        mpvAudioOutput: (s.mpvAudioOutput as SP['mpvAudioOutput']) ?? undefined,
        mpvDirectMode: (s.mpvDirectMode as SP['mpvDirectMode']) ?? undefined,
        mpvSpectrumEnabled: (s.mpvSpectrumEnabled as SP['mpvSpectrumEnabled']) ?? undefined,
      })
      break
    }
    case 'qingyan-ui': {
      // 只合并展示类字段，避免把备份里的 miniWindowVisible 镜像带偏（主进程为真相源）
      type UP = Partial<ReturnType<typeof useUIStore.getState>>
      // 旧版备份可能带 'bars' | 'wave' | 'circle'，归一化到新版 7 模式（与 uiStore.merge 同源）
      const restoredMode = state.spectrumMode
      useUIStore.setState({
        spectrumMode: restoredMode === undefined ? undefined : normalizeSpectrumMode(restoredMode),
        spectrumHintDismissed: (state.spectrumHintDismissed as UP['spectrumHintDismissed']) ?? undefined,
        playerCollapsed: (state.playerCollapsed as UP['playerCollapsed']) ?? undefined,
      })
      break
    }
    case 'qingyan-audio': {
      type AP = Partial<ReturnType<typeof useAudioStore.getState>>
      useAudioStore.setState({
        volume: (state.volume as AP['volume']) ?? undefined,
        isMuted: (state.isMuted as AP['isMuted']) ?? undefined,
        eqEnabled: (state.eqEnabled as AP['eqEnabled']) ?? undefined,
        eqPreset: (state.eqPreset as AP['eqPreset']) ?? undefined,
        eqBands: (state.eqBands as AP['eqBands']) ?? undefined,
        crossfadeDuration: (state.crossfadeDuration as AP['crossfadeDuration']) ?? undefined,
      })
      break
    }
    case 'qingyan-queue': {
      type QP = Partial<ReturnType<typeof useQueueStore.getState>>
      useQueueStore.setState({ mode: (state.mode as QP['mode']) ?? undefined })
      break
    }
    case 'qingyan-diary': {
      type DP = Partial<ReturnType<typeof useDiaryStore.getState>>
      useDiaryStore.setState({
        dailyRecords: (state.dailyRecords as DP['dailyRecords']) ?? undefined,
        posts: (state.posts as DP['posts']) ?? undefined,
        calendarEvents: (state.calendarEvents as DP['calendarEvents']) ?? undefined,
      })
      break
    }
  }
}

function emptyStats() {
  return {
    songsAdded: 0, songsUpdated: 0, playlistsAdded: 0, infringementReportsAdded: 0,
    storageMerged: [] as string[],
  }
}

// ============================================================================
// 自动备份
// ============================================================================

/**
 * 判定是否需要立即执行一次自动备份。
 * @param enabled 自动备份开关
 * @param intervalDays 自动备份间隔天数
 * @param lastBackupMtimeMs 最近一次自动备份文件 mtime（毫秒）；无则传 0
 */
export function shouldRunAutoBackup(enabled: boolean, intervalDays: number, lastBackupMtimeMs: number): boolean {
  if (!enabled) return false
  if (!Number.isFinite(lastBackupMtimeMs) || lastBackupMtimeMs <= 0) return true
  // 间隔非法（0 / 负数 / NaN）时按最小 1 天兜底，避免 NaN 传播导致恒 false
  const days = Number.isFinite(intervalDays) && intervalDays > 0 ? intervalDays : 1
  const intervalMs = days * 86_400_000
  return Date.now() - lastBackupMtimeMs >= intervalMs
}

/**
 * 执行自动备份（构建 + 主进程落盘到 userData/backups，保留 10 份）。
 * 由 useAppBootstrap 在启动检查时调用；失败静默（不影响应用启动）。
 */
export async function runAutoBackup(): Promise<string | null> {
  try {
    const backup = await buildBackup()
    const result = await window.electronAPI?.writeAutoBackup(backup)
    if (result?.ok) return result.filePath ?? null
    return null
  } catch (e) {
    err('[DataBackup] 自动备份失败:', e)
    return null
  }
}

export default buildBackup
