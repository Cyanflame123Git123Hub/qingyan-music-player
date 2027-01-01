/**
 * Zustand Store - 音乐库状态
 */

import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { Song, Artist, Album, InfringementReport, ValidationResult, FileStatEntry } from '@/types'
import { MusicLibrary, generateSearchKey } from '@/services/MusicLibrary'
import { useQueueStore } from '@/stores/queueStore'
import { useAudioStore } from '@/stores/audioStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { err } from '@/utils/helpers'
import { syncMonitor } from '@/services/governance/realtime'
import { entityVersion, VersionConflictError } from '@/services/governance/versioning'
import { requestChangeCleanup } from '@/services/governance/triggers'
import { applyLockedArtistToSong, lockedArtistNameForPath } from '@/stores/artistCenterStore'
import { findDuplicateSongs } from '@/utils/songIdentity'
import { statFilesChunked } from '@/utils/statFilesChunked'
import {
  refreshLyricExistence as refreshLyricExistenceService,
  invalidateLyricExistencePaths,
  isLyricFilePath,
  type LyricExistenceEntry,
} from '@/services/LyricExistenceService'
import { isAudioFile, isCueFile } from '../../shared/audio-formats'

/** L3：歌词存在性刷新代际令牌（并发刷新只采纳最后一次发起的结果） */
let lyricExistenceSeq = 0

/**
 * MusicLibrary 单例：Dexie 数据库连接池有限（每个实例都打开一个 DB 连接），
 * 反复 new 会浪费连接资源且可能导致 IndexedDB 事务冲突。
 * 模块级单例在整个生命周期内共享同一数据库连接。
 */
let _library: MusicLibrary | null = null
function getLibrary(): MusicLibrary {
  if (!_library) _library = new MusicLibrary()
  return _library
}

/** 供数据治理宿主 / 回滚流程复用同一个 Dexie 连接 */
export function getMusicLibrary(): MusicLibrary {
  return getLibrary()
}

/**
 * 优先使用带版本快照的删除入口；测试 / 旧实现未提供该能力时退回兼容入口。
 * 生产环境会走 CAS，测试替身仍可保持单参数契约。
 */
async function removeSongsVersioned(
  library: MusicLibrary,
  ids: string[],
  versions: Map<string, number>,
): Promise<number> {
  const candidate = library as unknown as {
    removeStaleSongsVersioned?: (ids: string[], versions: Map<string, number>) => Promise<number>
  }
  if (typeof candidate.removeStaleSongsVersioned === 'function') {
    return candidate.removeStaleSongsVersioned(ids, versions)
  }
  return library.removeStaleSongs(ids)
}

/**
 * 曲库稳定展示序比较器：按标题（中文 locale）排序，标题相同时按路径兜底。
 *
 * 三个视图（LibraryView / PlaylistView / PlayerView）提取 songs 时必须经此函数排序，
 * 否则列表 / 播放队列退化为 Map 哈希序（无稳定序）。
 */
export function compareSongsByTitle(a: Song, b: Song): number {
  return a.title.localeCompare(b.title, 'zh') || a.path.localeCompare(b.path)
}

/**
 * 曲库排序结果的增量缓存（供 LibraryView / PlaylistView / PlayerView / 歌词库复用）。
 *
 * 背景：扫描期每 200ms 合并刷新一次歌曲 Map，各视图若每次都 `Array.from(...).sort()`，
 * 就是「每次刷新都全库重排」。实测 2 万首单次 localeCompare 排序约 67ms、5 万首约 170ms，
 * 相当于每 200ms 就吃掉主线程三分之一到全部时间——这是大库扫描时界面卡顿的主因。
 *
 * 做法：保留上一次的排序结果，只在「对象引用未变」的条目上复用其相对顺序；
 * 变动条目先排序，再二分定位插入点并**一次线性归并**写入新数组。
 * 相比旧实现「逐条 kept.splice(lo, 0, song)」：
 * - 旧实现在 loadLibrary / enrichDurations / handleFsChanged 整批替换对象引用时
 *   kept 为空、touched=N，N 次中间插入退化为 O(N²) 内存搬移（2 万首冻结数秒）；
 * - 新实现最坏 O(N + m·log N)（m = 变动数），零 splice 搬移，
 *   且结果与全量排序完全一致。
 */
interface SortedSongsCache {
  source: Map<string, Song>
  sorted: Song[]
  ids: Set<string>
}

let _sortedSongsCache: SortedSongsCache | null = null

/** 返回曲库的稳定展示序（标题排序，同名按路径兜底），带增量缓存 */
export function selectSortedSongs(songs: Map<string, Song>): Song[] {
  const cache = _sortedSongsCache
  if (cache && cache.source === songs) return cache.sorted

  if (!cache) {
    const sorted = Array.from(songs.values()).sort(compareSongsByTitle)
    _sortedSongsCache = { source: songs, sorted, ids: new Set(songs.keys()) }
    return sorted
  }

  // 复用仍然是同一对象（未被改写）的条目顺序；被替换 / 新增的条目收集后重新定位
  const kept: Song[] = []
  const touched: Song[] = []
  for (const song of cache.sorted) {
    const cur = songs.get(song.id)
    if (cur === song) kept.push(song)
    else if (cur) touched.push(cur)
  }
  for (const [id, song] of songs) {
    if (!cache.ids.has(id)) touched.push(song)
  }

  let sorted: Song[]
  if (touched.length === 0) {
    sorted = kept
  } else {
    // touched 有序 ⇒ 二分得到的插入点 at 单调非降，同 at 保留 touched 原序（稳定性）
    touched.sort(compareSongsByTitle)
    const insertions: Array<{ at: number; song: Song }> = []
    for (const song of touched) {
      let lo = 0
      let hi = kept.length
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (compareSongsByTitle(kept[mid], song) <= 0) lo = mid + 1
        else hi = mid
      }
      insertions.push({ at: lo, song })
    }
    sorted = new Array<Song>(kept.length + touched.length)
    let src = 0
    let dst = 0
    for (const ins of insertions) {
      while (src < ins.at) sorted[dst++] = kept[src++]
      sorted[dst++] = ins.song
    }
    while (src < kept.length) sorted[dst++] = kept[src++]
  }

  _sortedSongsCache = { source: songs, sorted, ids: new Set(songs.keys()) }
  return sorted
}

/**
 * 统一路径分隔符，保证 Windows 反斜杠路径可按目录前缀匹配。
 * Windows 盘符路径大小写不敏感（realpath 可能返回 `E:\...`，对话框/扫描路径可能是 `e:\...`），
 * 降为小写后才能让 watcher 事件与曲库条目稳定对齐；POSIX 路径保持大小写敏感。
 */
function normalizePath(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  return /^[a-zA-Z]:\//.test(normalized) ? normalized.toLowerCase() : normalized
}

/**
 * 为「不在音乐库文件夹内」的导入文件授权所在目录（持久化）。
 *
 * 主进程对 mpv 加载与 local-media 协议都做路径白名单校验，只有被用户
 * 显式授权（添加音乐文件夹）或本次会话由系统转交的路径才可读。导入一首
 * 其他文件夹的歌属于用户显式操作，但其目录此前不在白名单里：不授权的话
 * 重启后从队列恢复这些歌会加载失败（界面显示在播但无声/无反应）。
 */
async function authorizeExternalDirs(songs: Song[]): Promise<void> {
  const api = window.electronAPI
  if (!api?.authorizeDirectory) return
  const folders = useSettingsStore.getState().musicFolders.map((f) => normalizePath(f).replace(/\/+$/, ''))
  const dirs = new Set<string>()
  for (const song of songs) {
    const dir = normalizePath(song.path).replace(/\/[^/]*$/, '')
    if (folders.some((f) => dir === f || dir.startsWith(f + '/'))) continue
    dirs.add(dir)
  }
  if (dirs.size === 0) return
  try {
    await Promise.all([...dirs].map((dir) => api.authorizeDirectory(dir)))
  } catch {
    // 授权失败不阻断导入：本次会话内仍可按原路径播放（主进程会话授权兜底）
  }
}

// ============================================================================
// 刷新/扫描的并发与竞态守卫（修复"多次重复刷新后状态异常"）
//
// 根因：loadLibrary / scanFolder / importFiles 都是普通 async 函数，没有互斥。
// 多次触发会互相交错：
//   - loadLibrary 整表替换 Map，可能覆盖一个正在进行的 scanFolder 写入的结果；
//   - 并发的 scanFolder 之间 last-setter-wins，进度/结果标志互相踩踏，
//     同时多个 stat + ID3 + IndexedDB 写事务争抢主线程与磁盘，表现为「音乐库卡住」。
//
// 两层守卫：
// 1) enqueueLibraryTask：FIFO 串行队列，所有重任务按序执行、绝不丢弃任务；
//    scanFolder / importFiles 走此队列（多目录重扫不再并发叠 I/O）。
// 2) runExclusiveRefresh：仅 loadLibrary 的「同任务合并」包装——
//    并发 loadLibrary 复用同一个在途 Promise（保持既有测试语义），
//    但仍作为队列中的一个任务，不与 scanFolder / importFiles 交错。
// 注：enrichDurations 刻意不使用代际令牌——其 DB 写入按 id 定点更新（记录已删
//   则为 no-op）、内存合并经 setState(prev=>...) 逐首检查存在性，两者自守卫；
//   代际丢弃会让已完成的探测结果在并发 loadLibrary 时整体丢失（时长停留 0:00）。
// ============================================================================
let _refreshPromise: Promise<void> | null = null
let _taskTail: Promise<unknown> = Promise.resolve()

/** 串行执行曲库重任务：任何任务都不会被后续任务抢占或跳过 */
function enqueueLibraryTask<T>(task: () => Promise<T>): Promise<T> {
  const run = _taskTail.then(task, task)
  _taskTail = run.then(() => {}, () => {})
  return run
}

/**
 * 扫描取消标志（模块级，单实例）：
 * - 置位后 scanFolder 在「stat 结束 / 每批解析结束」处收尾；
 * - 同时经 fs:cancel-scan 通知主进程，让遍历在下一个检查点返回部分结果。
 * 每次 scanFolder 开始都会重置，无需代际令牌。
 */
let _scanCancelRequested = false
/** 扫描任务是否已在队列头开始执行（区分「排队期间取消」与「执行期间取消」） */
let _scanRunning = false
/** 排队期间用户点了取消：任务开始执行时恢复取消态并向主进程补发信号 */
let _cancelRequestedWhileQueued = false

/** 供 UI / 测试查询当前是否处于取消请求中 */
export function isScanCancelRequested(): boolean {
  return _scanCancelRequested
}

/** 在串行队列内执行 loadLibrary：重入时复用当前在途 Promise，避免交错与重复全表读。 */
function runExclusiveRefresh(task: () => Promise<void>): Promise<void> {
  if (_refreshPromise) return _refreshPromise
  _refreshPromise = enqueueLibraryTask(task).finally(() => {
    _refreshPromise = null
  })
  return _refreshPromise
}

interface LibraryStore {
  // State
  songs: Map<string, Song>
  artists: Map<string, Artist>
  albums: Map<string, Album>
  folders: Map<string, Song[]>
  isLoading: boolean
  lastScanTime: number | null
  error: string | null
  /** 扫描进度（已处理 / 总数），null 表示未在扫描 */
  scanProgress: { done: number; total: number } | null
  /**
   * 是否正在扫描（与 isLoading 分离）：扫描不再把整表切成「加载中」占位，
   * 列表保持可见并随分批入库增量刷新，仅用状态条展示进度。
   */
  scanning: boolean
  /**
   * 多目录扫描时的范围（第 index / 共 total 个文件夹，folder 为当前路径）。
   * 单个目录添加时为 1/1；不在扫描时为 null。
   */
  scanScope: { index: number; total: number; folder: string } | null
  /**
   * 遍历阶段心跳（深层 / 多级目录）：已访问目录数、已发现音频数、当前目录，
   * 以及「跳过的系统目录 / 读取失败目录 / 忽略的非音频文件」计数。
   * 遍历结束后由主进程收尾推送，解析阶段为 null。
   */
  scanTraversal: {
    files: number
    dirs: number
    skippedDirs: number
    failedDirs: number
    skippedFiles: number
    currentDir: string
  } | null
  /** P2-#4: 最近一次扫描中"未能读取到 ID3/FLAC 标签、只能用文件名推断"的歌曲数（0 = 无降级） */
  id3Fallback: number
  /** P2-#6: 最近一次扫描结果（已扫过 / 本次新增），用于在 UI 反馈；null 表示尚无结果 */
  scanResult: {
    scanned: number
    added: number
    existing: number
    /** 跳过（系统 / 程序目录）的目录数 */
    skippedDirs: number
    /** 读取失败被跳过的目录数 */
    failedDirs: number
    /** 忽略的非音频文件数（只收音频格式的直接证据） */
    skippedFiles: number
    /** 读取失败的具体目录路径（最多前 3 条，供用户定位「为什么少扫了」） */
    failedPaths: string[]
    /** 结果是否完整（未取消且没有任何目录读取失败）；false = 可能有遗漏 */
    complete: boolean
    /** 是否被用户取消（已入库部分保留） */
    cancelled: boolean
  } | null

  /**
   * L3：曲库级歌词文件真实存在性（songId → has/missing/unknown + 命中路径）。
   * 由 refreshLyricExistence 批量 stat 候选文件增量维护，供音乐库有/无歌词筛选与界面徽标使用。
   */
  lyricExistence: Map<string, LyricExistenceEntry>
  /** L3：刷新歌词真实存在性（已探测路径走缓存，仅 stat 新候选） */
  refreshLyricExistence: () => Promise<void>

  // Actions
  setSongs: (songs: Song[]) => void
  addSongs: (songs: Song[]) => void
  removeSong: (id: string) => void
  /** 批量删除歌曲（数据治理 / 文件变更共用）：DB + 内存 + 队列 + 当前播放一次性收敛 */
  removeSongsByIds: (ids: string[]) => Promise<void>
  updateSong: (id: string, updates: Partial<Song>) => Promise<void>
  /**
   * C-1：登记一条侵权取证记录（挂歌曲外键；证据附件先经 saveInfringementAttachment
   * 存到 attachments/{songId}/infringement/，把返回路径作为 attachmentPath 传入）。
   */
  addInfringementReport: (
    songId: string,
    input: Omit<InfringementReport, 'id' | 'songId' | 'createdAt' | 'updatedAt' | 'version'>,
  ) => Promise<InfringementReport>
  /** C-1：某首歌的全部取证记录（按登记时间倒序） */
  getInfringementReportsBySong: (songId: string) => Promise<InfringementReport[]>
  /** C-1：全库取证记录（工具页列表 / 证据包导出） */
  getAllInfringementReports: () => Promise<InfringementReport[]>
  /** C-1：更新取证记录（状态 / 平台 / 来源 / 备注 / 附件），带版本号 CAS */
  updateInfringementReport: (
    id: string,
    updates: Partial<Omit<InfringementReport, 'id' | 'createdAt' | 'version' | 'updatedAt'>>,
    expectedVersion?: number,
  ) => Promise<void>
  /** C-1：删除单条取证记录 */
  removeInfringementReport: (id: string) => Promise<void>
  /** C-1：删歌级联——回收该歌曲全部取证记录（附件目录由 attachmentCascadeRemove 整体移除） */
  removeAllInfringementReportsBySong: (songId: string) => Promise<number>
  setArtists: (artists: Artist[]) => void
  setAlbums: (albums: Album[]) => void
  setFolders: (folders: Map<string, Song[]>) => void
  setLoading: (loading: boolean) => void
  setError: (error: string | null) => void
  setLastScanTime: (time: number) => void
  /** P2-#4: 设置最近一次扫描的 ID3 降级数（scanFolder / importFiles 调用） */
  setFallback: (count: number) => void

  // Computed
  getAllSongs: () => Song[]
  /** 按艺术家名称过滤（Song 只存名称，不存 artistId） */
  getSongsByArtist: (artistName: string) => Song[]
  /** 按专辑 ID 过滤 */
  getSongsByAlbum: (albumId: string) => Song[]
  searchSongs: (query: string) => Song[]

  // 持久化操作
  loadLibrary: () => Promise<void>
  scanFolder: (folderPath: string, scope?: { index: number; total: number }) => Promise<void>
  /**
   * 重新扫描全部音乐文件夹：逐个执行、收集失败但不中断后续文件夹。
   * 供音乐库页「重新扫描」与音乐库设置面板共用，避免两处各写一套易分叉。
   */
  rescanAllFolders: (folders: string[]) => Promise<{
    failed: Array<{ folder: string; reason: string }>
  }>
  /**
   * 取消当前正在进行的扫描：遍历侧经 IPC 让主进程收尾，解析侧在当前批次后停止。
   * 已入库的歌曲保留（不做回滚），扫描结果标记 cancelled。
   */
  cancelScan: () => void
  /** 导入外部转交的音频文件（文件关联双击、命令行参数），返回新增的歌曲 */
  importFiles: (paths: string[]) => Promise<Song[]>
  clearLibrary: () => Promise<void>
  /**
   * 清理已失效的歌曲条目（磁盘文件已改名/删除、目录已移除）。
   * 对全部歌曲路径做一次批量存在性检查，不存在的条目从 IndexedDB 与内存 Map 中删除。
   * 这是修复"已改名/已删除目录的歌曲残留"的核心动作：
   * 因为 id = hash(path)，改名/删目录后旧条目成为孤儿，只能靠存在性检查回收。
   * 返回 { checked, removed }：checked=检查的路径数，removed=删除的条目数。
   */
  pruneStaleSongs: () => Promise<{ checked: number; removed: number }>
  /**
   * 预检失效条目（只读，不删除）：批量 stat 后返回「主进程明确判定文件缺失」的歌曲，
   * 供设置面板在清理前展示确认。判定口径与 pruneStaleSongs 完全一致。
   * 同时把结论写入 staleIds，列表随即显示「文件缺失」标识。
   */
  previewStaleSongs: () => Promise<Song[]>
  /** 已判定文件缺失的歌曲 id（用于行内标识与右键「移除失效条目」） */
  staleIds: Set<string>
  /**
   * T16：手动去重（名称 + 时长双维度），供音乐库设置面板一键调用。
   * 删除重复条目后同步内存 Map、播放队列与当前播放，返回被删条数。
   */
  dedupeNow: () => Promise<{ removed: number }>
  /**
   * 预检重复条目（只读，不删除）：按「名称 + 时长」双维度找出将被去重删除的歌曲，
   * 供设置面板在真正删除前展示确认。基于内存 Map，与列表所见一致。
   */
  previewDuplicates: () => Promise<Song[]>
  /**
   * T16：对 duration 仍为 0 的歌曲重新探测时长（<audio> 优先，失败时容器头兜底），
   * 供音乐库设置面板一键重探。返回本次参与探测的歌曲数。
   */
  probeMissingDurations: () => Promise<number>
  /**
   * 个人中心：把「锁定专属目录」内的现有歌曲艺术家名一次性修正为锁定名称。
   * 新入库（扫描 / 导入 / 文件监听）的歌曲已在入库链路自动修正，此入口
   * 用于用户新增目录或修改锁定名称后对存量歌曲补做修正。
   * 返回 { scanned, updated }：scanned=曲库总曲目数，updated=实际改写条数。
   */
  applyArtistLocks: () => Promise<{ scanned: number; updated: number }>
  /**
   * 处理 chokidar 文件系统变更事件（主进程 fs:changed 广播）。
   * - added：增量扫描新增音频文件（ID3 解析 + upsert + 异步探测 duration）
   * - removed：删除对应歌曲条目（IndexedDB + 内存 Map + 播放队列）
   * - changed：重读 ID3 标签并字段级覆盖（配合 upsertSongs 的 override 语义）
   * 返回本次处理结果统计，供调用方反馈 UI。
   */
  handleFsChanged: (payload: {
    added: string[]
    removed: string[]
    changed: string[]
    /** 主进程最早检测到事件的时间（epoch ms），用于端到端 100ms SLA 度量 */
    detectedAt?: number
    /** 主进程广播时间（epoch ms） */
    emittedAt?: number
  }) => Promise<{
    addedCount: number
    removedCount: number
    changedCount: number
  }>
  /**
   * A4：运行曲库数据一致性校验（五类规则），返回结构化问题列表。
   * 检出孤儿条目时自动清理（复用 pruneStaleSongs 的删除链路）。
   * 启动时调用一次；主进程 30min 定时巡检也通过此入口触发。
   */
  validateLibrary: () => Promise<ValidationResult>
}

const initialState = {
  songs: new Map<string, Song>(),
  artists: new Map<string, Artist>(),
  albums: new Map<string, Album>(),
  folders: new Map<string, Song[]>(),
  /**
   * 已判定「磁盘文件缺失」的歌曲 id（内存态，不落库）。
   * 由 previewStaleSongs / pruneStaleSongs 的全库 stat 结论填充，
   * 列表据此显示「文件缺失」标识，右键菜单据此提供「移除失效条目」。
   */
  staleIds: new Set<string>(),
  lyricExistence: new Map<string, LyricExistenceEntry>(),
  isLoading: false,
  lastScanTime: null,
  error: null,
  scanProgress: null,
  scanning: false,
  scanScope: null,
  scanTraversal: null,
  id3Fallback: 0,
  scanResult: null,
}

/**
 * 异步补全一批歌曲的真实 duration（用 <audio> 探测，不引入 ID3 库），
 * 探测成功后批量写回 IndexedDB 并更新内存 Map。
 * 探测失败（文件不存在 / 格式不支持）时静默跳过，不影响主流程。
 *
 * 自守卫回写（无代际令牌）：
 * - DB 写入经 updateDurations 按 id 定点 update，记录已被 clearLibrary 删除时
 *   Dexie update 返回 0（no-op），不会复活已删条目；
 * - 内存合并经 setState(prev=>...) 读取当前 Map 并逐首检查存在性，
 *   并发 loadLibrary 替换 Map 后仅对仍存在的歌曲补时长——探测结果不丢失，
 *   修复「代际守卫误丢弃已完成探测、时长停留 0:00」的问题。
 *
 * 不再在时长补全后自动去重：名称 + 时长判重不区分扩展名/路径，
 * 同名不同格式（如 song.mp3 与 song.wav）会被静默删掉其中一首；
 * 去重统一交给 T16 手动去重（带预检确认）执行。
 */
async function enrichDurations(songs: Song[], library: MusicLibrary): Promise<void> {
  // 只为「时长缺失」的歌曲探测：重扫 / 标签变更的歌曲通常已有 duration，
  // 再让 <audio> 逐个加载一遍纯属重复 I/O（大库重扫时这一项最拖慢后续操作）。
  const targets = songs.filter((s) => !(s.duration > 0))
  if (targets.length === 0) return
  // 分批补时长：一次探测上千首会让 <audio> / 磁盘长时间满负荷，
  // 叠加扫描本身造成「添加大目录后界面卡死」。每批写回后立刻刷新内存并让出一帧。
  // 待探测数量固定分批（150/批），批间让出一帧，界面与播放不被后台探测抢占。
  const DURATION_CHUNK = 150
  // 单首探测超时：坏标签 / Chromium 解不了的格式每个会占满一个并发槽直到超时。
  // 默认 8s 时，几十个坏文件就能让后台探测拖几分钟（扫描结束后仍持续占磁盘），
  // 批量场景收紧到 3s，小批量保留 5s 给网络盘等慢设备留余量。
  const probeTimeout = targets.length > 300 ? 3000 : 5000
  // 连续空批计数：整批都探测不出时长通常是格式不支持（WMA 等）或磁盘异常，
  // 继续逐批探测只会长时间占用磁盘与并发槽（扫描结束后仍「卡」）；连续两批为空即停止本轮。
  let emptyChunks = 0
  try {
    for (let offset = 0; offset < targets.length; offset += DURATION_CHUNK) {
      const chunk = targets.slice(offset, offset + DURATION_CHUNK)
      const durations = await MusicLibrary.probeDurations(chunk.map((s) => s.path), probeTimeout)
      // T17：对 <audio> 探测未成功（durations 无此 key）的歌曲补时长：
      // 先做容器头估算，仍推不出的交给随包 mpv 兜底（estimateHeaderDurations 内部完成两级）
      const missingPaths = chunk.filter((s) => !durations.has(s.path)).map((s) => s.path)
      if (missingPaths.length > 0) {
        const headerDurations = await MusicLibrary.estimateHeaderDurations(missingPaths)
        for (const [p, d] of headerDurations) durations.set(p, d)
      }
      if (durations.size > 0) {
        const now = Date.now()
        // CUE 虚拟曲目：探测到的是整轨文件总时长；结束未知（末轨）时换算成
        // 分轨时长 = 整轨时长 - 起点，而不是把整轨时长写成本曲时长
        const cueDurationOf = (s: Song, raw: number): number =>
          s.cuePath && !((s.cueEndSec ?? 0) > (s.cueStartSec ?? 0))
            ? Math.max(0, raw - (s.cueStartSec ?? 0))
            : raw
        const updates = new Map<string, { duration: number; updatedAt: number }>()
        for (const s of chunk) {
          const raw = durations.get(s.path)
          if (raw === undefined) continue
          const d = cueDurationOf(s, raw)
          if (d > 0) updates.set(s.id, { duration: d, updatedAt: now })
        }
        if (updates.size > 0) await library.updateDurations(updates)
        // 同步刷新内存 Map，UI 立即看到真实时长
        useLibraryStore.setState((prev) => {
          const newSongs = new Map(prev.songs)
          for (const s of chunk) {
            const raw = durations.get(s.path)
            if (raw !== undefined) {
              const d = cueDurationOf(s, raw)
              const cur = newSongs.get(s.id)
              if (cur && d > 0) newSongs.set(s.id, { ...cur, duration: d, updatedAt: now })
            }
          }
          return { songs: newSongs }
        })
        emptyChunks = 0
      } else {
        emptyChunks++
        if (emptyChunks >= 2) break
      }
      await yieldToRender()
    }

  } catch {
    // 探测失败（如 local-media:// 协议尚未注册）静默跳过，不影响歌曲可用性
  }
}

/** 仅供测试重置模块级竞态守卫状态 */
export function _resetRefreshGuard(): void {
  _refreshPromise = null
  _taskTail = Promise.resolve()
}

/**
 * 自动封面回填（后台旁路，不阻塞启动）：
 * 已入库但尚无封面的存量歌曲（旧库 / 此前自动识别未命中的新增歌曲）按
 * 「同名图片 → 目录封面 → 内嵌封面」补全，并写回 IndexedDB 与内存 Map。
 * 内嵌封面由主进程落盘缓存（无封面也写空结果标记），重复启动不会重复读音频。
 * 仅在主进程暴露 extractEmbeddedCover 时执行（测试 / 旧预加载脚本环境直接跳过）。
 */
async function backfillAutoCovers(songs: Song[], library: MusicLibrary): Promise<void> {
  const api = window.electronAPI
  if (typeof api?.extractEmbeddedCover !== 'function') return
  const targets = songs.filter((s) => !s.cover)
  if (targets.length === 0) return
  const BATCH = 50
  let anyApplied = false
  try {
    for (let offset = 0; offset < targets.length; offset += BATCH) {
      const working = targets.slice(offset, offset + BATCH).map((s) => ({ ...s }))
      await MusicLibrary.enrichAutoCovers(working)
      const applied: Array<{ id: string; cover: string }> = []
      for (const song of working) {
        if (!song.cover) continue
        const cur = useLibraryStore.getState().songs.get(song.id)
        if (!cur || cur.cover) continue
        try {
          await library.updateSong(song.id, { cover: song.cover }, entityVersion(cur))
          applied.push({ id: song.id, cover: song.cover })
        } catch {
          // 版本冲突 / 已被编辑：跳过，下次启动再补
        }
      }
      if (applied.length > 0) {
        anyApplied = true
        const now = Date.now()
        useLibraryStore.setState((state) => {
          const newSongs = new Map(state.songs)
          for (const { id, cover } of applied) {
            const cur = newSongs.get(id)
            if (cur && !cur.cover) {
              newSongs.set(id, { ...cur, cover, updatedAt: now, version: entityVersion(cur) + 1 })
            }
          }
          return { songs: newSongs }
        })
        // 当前播放歌曲尚无封面时同步（动态背景即刻生效）
        const audio = useAudioStore.getState()
        const cur = audio.currentSong
        if (cur && !cur.cover) {
          const hit = applied.find((a) => a.id === cur.id)
          if (hit) useAudioStore.setState({ currentSong: { ...cur, cover: hit.cover } })
        }
      }
      await yieldToRender()
    }
    // 专辑封面取自歌曲 cover，回填后同步一次分类表
    if (anyApplied) {
      void syncArtistsAlbumsInMemory(Array.from(useLibraryStore.getState().songs.values()), library)
    }
  } catch {
    // 回填失败不影响启动 / 扫描
  }
}

/** 删除歌曲后同步收敛原队列与插队队列，并停止仍在播放的被删歌曲 */
function removeSongsFromPlayback(removedIds: Set<string>): void {
  useQueueStore.setState((state) => {
    const items = state.items.filter((item) => !removedIds.has(item.song.id))
    return {
      items,
      currentIndex: Math.min(state.currentIndex, Math.max(0, items.length - 1)),
      interrupt: state.interrupt.filter((item) => !removedIds.has(item.song.id)),
      activeInterrupt: state.activeInterrupt && removedIds.has(state.activeInterrupt.song.id)
        ? null
        : state.activeInterrupt,
    }
  })
  const currentSong = useAudioStore.getState().currentSong
  if (currentSong && removedIds.has(currentSong.id)) {
    useAudioStore.setState({ currentSong: null, isPlaying: false })
  }
}

/**
 * 删歌级联回收（fire-and-forget，失败不影响主流程；可选调用兜底测试桩 / 旧 preload 未提供通道）：
 * - 封面关联与零引用专有副本（主进程 coverCascadeRemove）
 * - 附件目录 userData/attachments/{songId}/（证书 / 合同 / 侵权取证附件）
 * - 侵权取证记录（DB 级联；旧版 MusicLibrary 无该方法时静默跳过）
 * 所有删歌路径（逐条删除 / 失效清理 / 去重 / 清库）统一走这里，避免漏清孤儿数据。
 */
function cascadeCleanupRemovedSongs(library: MusicLibrary, ids: string[]): void {
  if (ids.length === 0) return
  void window.electronAPI.coverCascadeRemove?.(ids)?.catch(() => {})
  void window.electronAPI.attachmentCascadeRemove?.(ids)?.catch(() => {})
  for (const id of ids) {
    const fn = library.removeAllInfringementReportsBySong?.(id)
    if (fn) void fn.catch(() => {})
  }
}

/** 分类表浅比较：内容无变化时不替换 Map，避免无谓的 React 重渲染 */
function sameEntityMaps<T extends object>(
  prev: Map<string, T>,
  next: T[],
  idOf: (item: T) => string,
): boolean {
  if (prev.size !== next.length) return false
  for (const item of next) {
    const cur = prev.get(idOf(item))
    if (!cur) return false
    const keys = Object.keys(item) as (keyof T)[]
    if (keys.length !== Object.keys(cur).length) return false
    for (const k of keys) {
      if (cur[k] !== item[k]) return false
    }
  }
  return true
}

/**
 * F3：同步更新内存中的 artists / albums Map。
 * 在歌曲入库 / 变更后调用，将全量歌曲派生的分类数据写回 store；
 * 内容未变化时不 setState（扫描期高频调用时避免整页重渲染）。
 */
async function syncArtistsAlbumsInMemory(songs: Song[], library: MusicLibrary): Promise<void> {
  try {
    const { artists, albums } = await library.syncArtistsAndAlbums(songs)
    const prev = useLibraryStore.getState()
    const sameArtists = sameEntityMaps(prev.artists, artists, (a) => a.id)
    const sameAlbums = sameEntityMaps(prev.albums, albums, (a) => a.id)
    if (sameArtists && sameAlbums) return
    useLibraryStore.setState({
      artists: sameArtists ? prev.artists : new Map(artists.map((a) => [a.id, a])),
      albums: sameAlbums ? prev.albums : new Map(albums.map((a) => [a.id, a])),
    })
  } catch {
    // 分类同步失败不影响歌曲主流程
  }
}

/**
 * A3：为生成 / 刷新的歌曲写入文件指纹（mtimeMs + size）。
 *
 * 指纹用于后续扫描的变更检测：指纹未变则跳过 ID3 重读，变了则强制覆盖元数据。
 * `precomputed` 传入已取到的 stat 结果可避免二次 IPC（scanFolder 复用同一次批量 stat）。
 * stat 通道不可用时静默跳过，不写入残缺指纹。
 */
async function attachFingerprints(
  songs: Song[],
  precomputed?: Map<string, FileStatEntry>,
): Promise<void> {
  if (songs.length === 0) return
  let stats = precomputed
  if (!stats) {
    try {
      stats = await window.electronAPI.statFiles(songs.map((s) => s.path))
    } catch {
      return
    }
  }
  for (const s of songs) {
    const st = stats.get(s.path)
    if (st?.exists) {
      s.fileMtime = st.mtimeMs
      s.fileSize = st.size
    }
  }
}

/**
 * 扫描分批上限：每批最多解析 / 入库这么多首。
 *
 * 一次性解析数千首会让渲染层长时间无法绘制（用户反馈「添加文件夹后主界面卡顿」），
 * 分批后每批之间让出一帧，列表与进度随批次推进，界面始终可交互。
 */
const SCAN_BATCH_SIZE = 120

/** 进度节流间隔：ID3 解析每完成一首都会回调，逐首 set 会引发数千次渲染 */
const SCAN_PROGRESS_INTERVAL_MS = 120

/**
 * 列表刷新合并窗口：每批入库都整表复制 + set，会让渲染次数与批次数 1:1，
 * 大目录下反复重建歌曲 Map 是「扫描时界面发飘」的主因。批产出先进缓冲，
 * 距上次刷新超过该间隔才真正写入一次 store（扫描结束前强制 flush）。
 */
const SCAN_MERGE_INTERVAL_MS = 200

/** 让出一帧：使 React 完成本轮渲染再继续下一批，避免长任务挤占主线程 */
function yieldToRender(): Promise<void> {
  return new Promise<void>((resolve) => { setTimeout(resolve, 0) })
}

/** 遍历心跳订阅是否已绑定（应用生命周期内只绑定一次） */
let scanTraversalBound = false

/**
 * 订阅主进程的遍历心跳（fs:scan-audio-progress）。
 * 深层 / 多级目录遍历可能持续很久，此前界面只显示「准备中」；绑定后可在
 * 状态条展示「已访问 N 个目录 · 发现 M 首 · 当前目录」。
 */
function ensureScanTraversalListener(): void {
  if (scanTraversalBound || typeof window === 'undefined') return
  const api = window.electronAPI
  if (!api?.onScanTraversalProgress) return
  scanTraversalBound = true
  api.onScanTraversalProgress((payload) => {
    useLibraryStore.setState({ scanTraversal: payload })
  })
}

export const useLibraryStore = create<LibraryStore>()(
  persist(
    (set, get) => ({
      ...initialState,

      setSongs: (songs) =>
        set({
          songs: new Map(songs.map((s) => [s.id, s])),
          lastScanTime: Date.now(),
        }),

      addSongs: (songs) =>
        set((s) => {
          const newSongs = new Map(s.songs)
          songs.forEach((song) => newSongs.set(song.id, song))
          return { songs: newSongs, lastScanTime: Date.now() }
        }),

      removeSong: (id) =>
        set((s) => {
          const newSongs = new Map(s.songs)
          newSongs.delete(id)
          return { songs: newSongs }
        }),

      /**
       * 批量删除歌曲（数据治理清理 / 文件系统删除事件共用）。
       * 一次性同步完成内存视图、播放队列与当前播放的收敛，再异步落库，
       * 避免逐条删除造成列表长时间停留在旧状态。
       */
      removeSongsByIds: async (ids) => {
        if (ids.length === 0) return
        const idSet = new Set(ids)
        const library = getLibrary()
        const versions = new Map(
          ids.map((id) => [id, entityVersion(get().songs.get(id))]),
        )
        try {
          await library.init()
          await removeSongsVersioned(library, ids, versions)
        } catch {
          // 持久层失败不阻断内存收敛；下次启动 pruneStaleSongs 会再次校准
        }
        set((s) => {
          const newSongs = new Map(s.songs)
          for (const id of ids) newSongs.delete(id)
          // 删除成功后同步清掉失效标记，避免已移除条目继续占用 staleIds
          const staleIds = new Set(s.staleIds)
          for (const id of ids) staleIds.delete(id)
          // L3：同步清掉已删歌曲的歌词真实态条目，避免缓存残留影响统计与筛选
          const lyricExistence = new Map(s.lyricExistence)
          for (const id of ids) lyricExistence.delete(id)
          return { songs: newSongs, staleIds, lyricExistence, lastScanTime: Date.now() }
        })
        removeSongsFromPlayback(idSet)
        const remaining = Array.from(get().songs.values())
        if (remaining.length > 0) void syncArtistsAlbumsInMemory(remaining, library)
        else useLibraryStore.setState({ artists: new Map(), albums: new Map() })
        // 歌曲删除级联：封面关联 / 附件目录 / 侵权取证记录（fire-and-forget，失败不影响主流程）
        cascadeCleanupRemovedSongs(library, ids)
      },

      /**
       * C-1：登记一条侵权取证记录（落库；证据附件先经主进程通道存入 attachments/{songId}/infringement/）。
       */
      addInfringementReport: async (songId, input) => {
        const library = getLibrary()
        return library.addInfringementReport({ ...input, songId })
      },

      /** C-1：某首歌的全部取证记录（按登记时间倒序） */
      getInfringementReportsBySong: async (songId) => {
        const library = getLibrary()
        return library.getInfringementReportsBySong(songId)
      },

      /** C-1：全库取证记录 */
      getAllInfringementReports: async () => {
        const library = getLibrary()
        return library.getAllInfringementReports()
      },

      /** C-1：更新取证记录（状态 / 平台 / 来源 / 备注 / 附件），带版本号 CAS */
      updateInfringementReport: async (id, updates, expectedVersion) => {
        const library = getLibrary()
        await library.updateInfringementReport(id, updates, expectedVersion)
      },

      /** C-1：删除单条取证记录（先取记录 → 删库 → 回收其附件文件，避免磁盘残留孤儿文件） */
      removeInfringementReport: async (id) => {
        const library = getLibrary()
        const report = await library.getInfringementReport?.(id)
        await library.removeInfringementReport(id)
        if (report?.attachmentPath) {
          void window.electronAPI.removeAttachmentFile?.(report.attachmentPath)?.catch(() => {})
        }
      },

      /** C-1：删歌级联回收取证记录 */
      removeAllInfringementReportsBySong: async (songId) => {
        const library = getLibrary()
        return library.removeAllInfringementReportsBySong(songId)
      },

      /**
       * 更新单曲元数据（乐观更新 + 版本号 CAS）。
       *
       * 1. 立即写内存（渲染数据源）→ 满足 100ms 可见性；
       * 2. 以读取到的 version 作为 expectedVersion 落库；
       * 3. 冲突时重读最新记录、合并本次修改后重试一次（不丢更新）；
       * 4. 非冲突错误回滚内存并抛出。
       */
      updateSong: async (id, updates) => {
        const library = getLibrary()
        const beforeSongs = get().songs
        const before = beforeSongs.get(id)
        if (!before) return
        const expected = entityVersion(before)
        // T23：编辑标题/艺术家/专辑后同步重算 searchKey（入库时一次性生成的检索键会陈旧，
        // 播放页/歌词页搜索将漏命中新标题）；仅元数据变更时重写，其它编辑不动检索键
        const metaChanged = updates.title !== undefined || updates.artist !== undefined || updates.album !== undefined
        const dbUpdates: Partial<Song> = metaChanged
          ? {
              ...updates,
              searchKey: generateSearchKey(
                updates.title ?? before.title,
                updates.artist ?? before.artist,
                updates.album ?? before.album,
              ),
            }
          : updates
        const tx = syncMonitor.begin('library', 'update', 'user')
        set((s) => {
          const newSongs = new Map(s.songs)
          newSongs.set(id, {
            ...before,
            ...dbUpdates,
            version: expected + 1,
            updatedAt: dbUpdates.updatedAt ?? Date.now(),
          })
          return { songs: newSongs }
        })
        tx.commit(1)

        try {
          await library.updateSong(id, dbUpdates, expected)
        } catch (error) {
          if (error instanceof VersionConflictError) {
            const canonical = await library.getSongById(id)
            if (canonical) {
              set((s) => {
                const newSongs = new Map(s.songs)
                newSongs.set(id, {
                  ...canonical,
                  ...dbUpdates,
                  version: entityVersion(canonical) + 1,
                  updatedAt: dbUpdates.updatedAt ?? Date.now(),
                })
                return { songs: newSongs }
              })
              try {
                await library.updateSong(id, dbUpdates, entityVersion(canonical))
              } catch {
                // 二次冲突：保留内存中的合并结果，等待下次扫描 / 清理校准
              }
            }
          } else {
            set({ songs: beforeSongs })
            throw error
          }
        }

        // F3 补齐：手动编辑 artist/album/title 后同步派生分类表，
        // 否则 artists/albums 会残留编辑前的旧名称
        void syncArtistsAlbumsInMemory(Array.from(get().songs.values()), library)
        requestChangeCleanup('mutation')

        // L3：歌词关联路径变更 → 失效路径缓存并刷新真实存在性（关联立即可被筛选命中）
        if (updates.lyricPath !== undefined) {
          invalidateLyricExistencePaths(updates.lyricPath ? [updates.lyricPath] : undefined)
          void get().refreshLyricExistence()
        }

        // T13：跨列表同步——编辑后同步刷新「持有独立 Song 副本」的位置。
        // 播放页/歌单/歌词/封面直接读 songs Map（已随上方 set 自动重渲染）；
        // 但 audioStore.currentSong 与 queueStore.items 持有独立对象，须手动刷新，
        // 否则底部播放栏/迷你窗口/切歌仍显示编辑前的旧元数据。
        const merged = get().songs.get(id)
        if (merged) {
          const audio = useAudioStore.getState()
          if (audio.currentSong?.id === id) {
            // 仅覆盖元数据，保留 isPlaying / currentTime / volume 等运行时状态（进度不重置）
            useAudioStore.setState({ currentSong: merged })
          }
          useQueueStore.setState((s) => ({
            items: s.items.map((it) => (it.song.id === id ? { ...it, song: merged } : it)),
          }))
        }
      },

      setArtists: (artists) =>
        set({ artists: new Map(artists.map((a) => [a.id, a])) }),

      setAlbums: (albums) =>
        set({ albums: new Map(albums.map((a) => [a.id, a])) }),

      setFolders: (folders) => set({ folders }),

      setLoading: (isLoading) => set({ isLoading }),

      setError: (error) => set({ error }),

      setLastScanTime: (lastScanTime) => set({ lastScanTime }),

      // P2-#4: 设置最近一次扫描的 ID3 降级数
      setFallback: (count) => set({ id3Fallback: count }),

      getAllSongs: () => Array.from(get().songs.values()),

      getSongsByArtist: (artistName) =>
        Array.from(get().songs.values()).filter((s) => s.artist === artistName),

      getSongsByAlbum: (albumId) =>
        Array.from(get().songs.values()).filter((s) => s.albumId === albumId),

      searchSongs: (query) => {
        const q = query.toLowerCase()
        return Array.from(get().songs.values()).filter(
          (s) =>
            s.title.toLowerCase().includes(q) ||
            s.artist.toLowerCase().includes(q) ||
            s.album.toLowerCase().includes(q)
        )
      },

      loadLibrary: () => {
        set({ isLoading: true, error: null })
        return runExclusiveRefresh(async () => {
          try {
            const library = getLibrary()
            await library.init()
            const { songs, artists, albums, folders } = await library.getAll()
            set({
              songs: new Map(songs.map((s) => [s.id, s])),
              artists: new Map(artists.map((a) => [a.id, a])),
              albums: new Map(albums.map((a) => [a.id, a])),
              folders,
              lastScanTime: Date.now(),
              isLoading: false,
            })
            // F3：启动加载后同步一次 artists/albums 表，修复历史库未填充的问题
            if (songs.length > 0) {
              void syncArtistsAlbumsInMemory(songs, library)
            }
            // 时长回填：启动时探测仍为 0 的歌曲。duration 唯一来源是 probeDurations，
            // 任何曾探测失败（<audio> 解码不了 / 超时 / 文件当时被占用）而以 0 持久化的歌，
            // 否则每次启动都停留在 0:00。此处给它们一次自愈机会（enrichDurations 自守卫、
            // 异步非阻塞，写回 IndexedDB + 内存 Map，UI 即时看到真实时长）。
            const staleSongs = songs.filter((s) => s.duration <= 0)
            if (staleSongs.length > 0) {
              void enrichDurations(staleSongs, library)
            }
            // 自动封面回填：存量歌曲无封面时按同名图片 / 目录封面 / 内嵌封面补全（后台）
            if (songs.some((s) => !s.cover)) {
              void backfillAutoCovers(songs, library)
            }
          } catch (error) {
            set({
              error: error instanceof Error ? error.message : '加载音乐库失败',
              isLoading: false,
            })
          }
        })
      },

      /**
       * 清理磁盘上已不存在的歌曲条目（修复"已改名 / 已删除目录"的残留）。
       *
       * 根因：歌曲 id = FNV-1a(path)，文件改名或目录被删除后，旧 id 条目变成
       * IndexedDB / 内存 Map 中的孤儿——scanFolder 只增不删，永远不会回收。
       * 本方法对全部歌曲路径做批量 fs.stat（主进程），将"文件已消失"的条目
       * 从持久层与内存 Map 中一并移除。
       *
       * 安全语义：仅当主进程明确判定 `missing === true`（ENOENT/ENOTDIR，文件确实缺失）
       * 时才删除。权限拒绝、I/O 错误、网络盘断连、越权以及未返回条目的路径都视为
       * “无法判定”，一律保留，避免暂态故障把整个曲库元数据误删。
       */
      // 清理前预检：只读 stat，返回「文件确实缺失」的条目，不写 DB、不动队列
      previewStaleSongs: async () => {
        const songs = Array.from(get().songs.values())
        if (songs.length === 0) return []
        try {
          const stats = await statFilesChunked(songs.map((s) => s.path))
          // 全部批次失败 / 无回执：与 pruneStaleSongs 同口径视为无法判定，返回空
          if (stats.size === 0) return []
          const stale = songs.filter((s) => stats.get(s.path)?.missing === true)
          set({ staleIds: new Set(stale.map((s) => s.id)) })
          return stale
        } catch {
          return []
        }
      },

      pruneStaleSongs: async () => {
        const songs = Array.from(get().songs.values())
        if (songs.length === 0) return { checked: 0, removed: 0 }
        const paths = songs.map((s) => s.path)
        let stats: Map<string, FileStatEntry>
        try {
          // 分批 stat：整库上万路径一次性交给主进程会长时间占住其事件循环（UI 表现为未响应）
          stats = await statFilesChunked(paths)
        } catch {
          // stat 通道不可用（如老版本主进程 / 测试环境未提供）：跳过清理，不抛错
          return { checked: 0, removed: 0 }
        }
        // 全部批次都失败时主进程对任何路径都无回执（正常情况每个路径都会有条目），
        // 与旧实现同口径：视为通道不可用，宁可不清也不误删
        if (stats.size === 0 && paths.length > 0) return { checked: 0, removed: 0 }
        // 仅收集“明确不存在”的歌曲；未知故障/未返回路径保守保留
        const stale = songs.filter((s) => stats.get(s.path)?.missing === true)
        if (stale.length === 0) {
          // 全库 stat 已完成且无失效条目：清空历史标记
          set({ staleIds: new Set() })
          return { checked: paths.length, removed: 0 }
        }

        // 持久层删除（单事务）+ 内存 Map 删除（copy-on-write）
        const library = getLibrary()
        try {
          await library.init()
          // 携带读取到的版本快照，避免删除与用户编辑并发时静默覆盖
          const versions = new Map(stale.map((song) => [song.id, entityVersion(song)]))
          await removeSongsVersioned(library, stale.map((s) => s.id), versions)
        } catch {
          // 持久层删除失败不影响内存一致性，继续移除内存条目
        }
        set((s) => {
          const newSongs = new Map(s.songs)
          for (const song of stale) newSongs.delete(song.id)
          const staleIds = new Set(s.staleIds)
          for (const song of stale) staleIds.delete(song.id)
          return { songs: newSongs, staleIds, lastScanTime: Date.now() }
        })
        removeSongsFromPlayback(new Set(stale.map((song) => song.id)))
        // 失效歌曲同样走级联回收：封面关联 / 附件目录 / 侵权取证记录
        cascadeCleanupRemovedSongs(library, stale.map((s) => s.id))
        // F3：歌曲删除后同步 artists/albums，移除已无歌曲的分类条目
        const remaining = Array.from(get().songs.values())
        if (remaining.length > 0) {
          void syncArtistsAlbumsInMemory(remaining, library)
        } else {
          useLibraryStore.setState({ artists: new Map(), albums: new Map() })
        }
        return { checked: paths.length, removed: stale.length }
      },

      // T16：手动去重——名称 + 时长双维度匹配删重，删除后同步内存 / 队列 / 当前播放
      dedupeNow: async () => {
        const library = getLibrary()
        const removed = await library.removeDuplicates()
        if (removed.length === 0) return { removed: 0 }
        const removedIds = new Set(removed.map((r) => r.id))
        set((s) => {
          const newSongs = new Map(s.songs)
          for (const r of removed) newSongs.delete(r.id)
          return { songs: newSongs, lastScanTime: Date.now() }
        })
        removeSongsFromPlayback(removedIds)
        void syncArtistsAlbumsInMemory(Array.from(get().songs.values()), library)
        // 级联回收封面关联 / 附件目录 / 侵权取证记录（与 removeSongsByIds 同口径）
        cascadeCleanupRemovedSongs(library, Array.from(removedIds))
        return { removed: removed.length }
      },

      // 去重前预检：只读内存 Map，不写 DB、不动播放队列
      previewDuplicates: async () => findDuplicateSongs(Array.from(get().songs.values())),

      // T16：重探缺失时长——对 duration 仍为 0 的歌曲重新探测（<audio> 优先，失败容器头兜底）
      probeMissingDurations: async () => {
        const library = getLibrary()
        const stale = Array.from(get().songs.values()).filter((s) => s.duration <= 0)
        if (stale.length === 0) return 0
        await enrichDurations(stale, library)
        return stale.length
      },

      // 个人中心：对存量歌曲补做「锁定艺术家名称」修正（只影响锁定目录内歌曲）
      applyArtistLocks: async () => {
        const all = Array.from(get().songs.values())
        const changes: Array<{ song: Song; target: string }> = []
        for (const song of all) {
          const target = lockedArtistNameForPath(song.path)
          if (target && song.artist !== target) changes.push({ song, target })
        }
        if (changes.length === 0) return { scanned: all.length, updated: 0 }

        const now = Date.now()
        const updated = changes.map(({ song, target }) => ({
          ...song,
          artist: target,
          // 检索键随艺术家名重算，否则搜索仍按旧名命中
          searchKey: `${song.title} ${target} ${song.album}`.toLowerCase().trim(),
          updatedAt: now,
          version: entityVersion(song) + 1,
        }))

        // 1) 内存一次性收敛（列表即时刷新）
        const tx = syncMonitor.begin('library', 'update', 'user')
        set((s) => {
          const newSongs = new Map(s.songs)
          for (const song of updated) newSongs.set(song.id, song)
          return { songs: newSongs }
        })
        tx.commit(updated.length)

        // 2) 批量落库（override 只覆盖 ID3 来源字段，封面 / 时长 / 歌词等用户字段保留）
        const library = getLibrary()
        try {
          await library.init()
          await library.upsertSongs(updated, true)
        } catch (e) {
          err('[libraryStore] 艺术家名称锁定批量落库失败（内存已更新，下次扫描会重试）:', e)
        }

        // 3) 派生分类表 + 队列 / 当前播放的独立 Song 副本同步
        void syncArtistsAlbumsInMemory(Array.from(get().songs.values()), library)
        const updatedById = new Map(updated.map((s) => [s.id, s]))
        const audio = useAudioStore.getState()
        const playing = audio.currentSong ? updatedById.get(audio.currentSong.id) : undefined
        if (playing) useAudioStore.setState({ currentSong: playing })
        useQueueStore.setState((s) => ({
          items: s.items.map((it) => {
            const next = updatedById.get(it.song.id)
            return next ? { ...it, song: next } : it
          }),
        }))
        requestChangeCleanup('mutation')

        return { scanned: all.length, updated: updated.length }
      },

      scanFolder: async (folderPath: string, scope?: { index: number; total: number }) => {
        // 订阅遍历心跳（首次扫描时绑定，之后复用）
        ensureScanTraversalListener()
        // 扫描期间不再置 isLoading：整表切成「加载中...」占位会让界面在长扫描里
        // 长时间不可用（用户反馈的「添加文件夹后主界面卡顿」）。改为列表保持可见、
        // 分批增量入库 + 顶部进度条，用户能边扫边看。
        set({
          scanning: true,
          error: null,
          scanProgress: null,
          scanResult: null,
          scanScope: { index: scope?.index ?? 1, total: scope?.total ?? 1, folder: folderPath },
          scanTraversal: null,
        })
        // 串行入队：多目录重扫 / 添加文件夹 / 文件导入不并发叠 I/O
        return enqueueLibraryTask(async () => {
          _scanCancelRequested = _cancelRequestedWhileQueued
          _cancelRequestedWhileQueued = false
          _scanRunning = true
          if (_scanCancelRequested) {
            try { window.electronAPI.cancelScan?.() } catch { /* 通道不可用：解析侧仍会检查取消标志 */ }
          }
          try {
          // 通过 IPC 扫描文件夹中的音频文件（返回遍历统计：跳过目录 / 忽略非音频 / 是否取消）
          const scan = await window.electronAPI.scanAudioFiles(folderPath)
          // CUE 分轨：主进程解析 .cue 生成虚拟曲目，引用的整轨镜像不再作为单曲重复入库
          const cueFiles = Array.isArray(scan.cues) ? scan.cues : []
          let cueSongs: Song[] = []
          /** 本次解析失败 / 被跳过的 CUE：保留其已入库曲目，不当作失效清理 */
          const failedCuePaths = new Set<string>()
          if (cueFiles.length > 0 && typeof window.electronAPI.expandCues === 'function') {
            try {
              const expansions = await window.electronAPI.expandCues(cueFiles)
              cueSongs = MusicLibrary.cueExpansionsToSongs(expansions ?? [])
              for (const exp of expansions ?? []) {
                if (!exp.ok) failedCuePaths.add(normalizePath(exp.cuePath))
              }
            } catch {
              cueSongs = []
              for (const p of cueFiles) failedCuePaths.add(normalizePath(p))
            }
          } else if (cueFiles.length > 0) {
            for (const p of cueFiles) failedCuePaths.add(normalizePath(p))
          }
          const cuedAudioPaths = new Set(cueSongs.map((s) => normalizePath(s.path)))
          const rawAudioFileCount = scan.files.length
          const audioFiles = cuedAudioPaths.size > 0
            ? scan.files.filter((p) => !cuedAudioPaths.has(normalizePath(p)))
            : scan.files
          /** 遍历统计：结束态与空结果都带上，UI 能解释「为什么只扫到这些」 */
          const traversal = {
            skippedDirs: scan.skippedDirs,
            failedDirs: scan.failedDirs,
            skippedFiles: scan.skippedFiles,
            // 失败目录的具体路径（最多 3 条）：只报数量会让用户无从排查
            failedPaths: (scan.errors ?? []).slice(0, 3).map((e) => e.path),
            complete: scan.complete !== false,
          }
          const finishCancelled = (existing: number): void => {
            set({
              scanning: false,
              scanProgress: null,
              scanScope: null,
              scanTraversal: null,
              scanResult: {
                scanned: audioFiles.length,
                added: 0,
                existing,
                ...traversal,
                // 取消 = 本次结果不完整，UI 不能把它当作全量
                complete: false,
                cancelled: true,
              },
            })
          }
          /** 该文件夹下已收录的歌曲数（取消时也要给出准确的「已存在」） */
          const countExistingInFolder = (): number => {
            const prefix = normalizePath(folderPath).replace(/\/+$/, '') + '/'
            let count = 0
            for (const s of get().songs.values()) {
              if (normalizePath(s.path).startsWith(prefix)) count++
            }
            return count
          }

          // 用户已取消或目录里没有音频：不进入解析，直接给出可解释的结果
          if (scan.cancelled) {
            finishCancelled(countExistingInFolder())
            return
          }
          if (audioFiles.length === 0 && cueSongs.length === 0) {
            set({
              scanning: false,
              scanProgress: null,
              scanScope: null,
              scanTraversal: null,
              scanResult: { scanned: 0, added: 0, existing: 0, ...traversal, cancelled: false },
            })
            return
          }

          // A3：批量取文件指纹（mtimeMs + size），用于变更检测——
          // 指纹未变的已收录歌曲跳过 ID3 重读（避免大库重复解析），
          // 指纹变化的歌曲强制重读 ID3 并覆盖元数据（修复"第三方改标签后重扫不刷新"）。
          // 分批请求：上万路径一次性丢给主进程会长时间占用其事件循环。
          // 该阶段此前没有任何反馈（状态条停在「遍历中」像卡死），这里同步上报进度。
          let lastStatEmit = 0
          const stats = await statFilesChunked(audioFiles, (done, total) => {
            const now = Date.now()
            if (done < total && now - lastStatEmit < SCAN_PROGRESS_INTERVAL_MS) return
            lastStatEmit = now
            set({ scanProgress: { done, total }, scanTraversal: null })
          }, () => _scanCancelRequested)

          const existingByPath = new Map(
            Array.from(get().songs.values()).map((s) => [normalizePath(s.path), s]),
          )
          // 该文件夹下已收录的歌曲数（路径前缀匹配，需带分隔符避免 /music 误匹配 /music2），
          // 用于 UI 反馈"已扫过 N 首"
          const folderPrefix = normalizePath(folderPath).replace(/\/+$/, '') + '/'
          const existingInFolder = Array.from(get().songs.values()).filter((s) =>
            normalizePath(s.path).startsWith(folderPrefix),
          ).length

          // 分类：新增（库中不存在）/ 变更（库中存在但指纹变化）/ 回填（库中存在但无指纹）
          const newPaths: string[] = []
          const changedSongs: Song[] = []
          const backfillSongs: Song[] = []
          for (const p of audioFiles) {
            const cur = existingByPath.get(normalizePath(p))
            if (!cur) {
              newPaths.push(p)
              continue
            }
            const st = stats.get(p)
            if (!st || !st.exists) continue // 文件已消失或暂时无法判定，交由 pruneStaleSongs 保守处理
            if (cur.fileMtime !== undefined && cur.fileSize !== undefined) {
              if (cur.fileMtime !== st.mtimeMs || cur.fileSize !== st.size) changedSongs.push(cur)
            } else {
              // 首次引入指纹机制的存量歌曲：仅回填指纹，不重读 ID3
              // （避免用文件名推断值覆盖已有的用户元数据）
              backfillSongs.push(cur)
            }
          }

          const changedPathSet = new Set(changedSongs.map((s) => s.path))
          const toParsePaths = [...newPaths, ...changedPathSet]

          if (toParsePaths.length === 0 && backfillSongs.length === 0 && cueSongs.length === 0) {
            // 无新增 / 变更 / 回填：直接结束并反馈结果，不做 ID3 解析
            set({
              scanResult: {
                scanned: audioFiles.length,
                added: 0,
                existing: existingInFolder,
                ...traversal,
                complete: !_scanCancelRequested,
                cancelled: false,
              },
              lastScanTime: Date.now(),
              scanning: false,
              scanProgress: null,
              scanScope: null,
              scanTraversal: null,
            })
            return
          }

          const library = getLibrary()
          await library.init()

          // 分批解析 / 入库：每批最多 SCAN_BATCH_SIZE 首，批间让出一帧。
          // 既限制单次同步工作量，又让列表与进度在扫描过程中持续刷新（UI 同步更新）。
          const total = toParsePaths.length
          let processed = 0
          let lastEmit = 0
          /** 节流上报：ID3 每完成一首都会回调，逐首 set 会引发数千次渲染 */
          const reportProgress = (done: number): void => {
            const now = Date.now()
            if (done < total && now - lastEmit < SCAN_PROGRESS_INTERVAL_MS) return
            lastEmit = now
            // 进入解析阶段即收起遍历心跳：状态条从「已访问目录」切到「已处理 x/y 首」
            set({ scanProgress: { done: Math.min(done, total), total }, scanTraversal: null })
          }
          // P2-#4: 降级数按批累加（songsFromPaths 每批回一次）
          let fallbackSum = 0

          const parsedSongs: Song[] = []
          // 列表刷新合并缓冲：解析产出先进这里，按时间窗合并成一次 store 写入
          const pendingSongs: Song[] = []
          let lastMergeAt = 0
          const flushPendingSongs = (force = false): void => {
            if (pendingSongs.length === 0) return
            const at = Date.now()
            if (!force && at - lastMergeAt < SCAN_MERGE_INTERVAL_MS) return
            lastMergeAt = at
            const batch = pendingSongs.splice(0, pendingSongs.length)
            // 逐批合并进内存：列表 / 侧边栏计数随扫描推进同步增长
            set((s) => {
              const newSongs = new Map(s.songs)
              for (const song of batch) {
                const cur = newSongs.get(song.id)
                if (cur && changedPathSet.has(song.path)) {
                  // 已收录且内容变更：仅覆盖 ID3 标签来源字段，保留用户编辑的封面 / 时长等
                  newSongs.set(song.id, {
                    ...cur,
                    title: song.title,
                    artist: song.artist,
                    album: song.album,
                    year: song.year,
                    genre: song.genre,
                    copyright: song.copyright,
                    albumId: song.albumId,
                    searchKey: song.searchKey ?? cur.searchKey,
                    // 用户已设置 / 已清空（''）的封面保留；仅历史无封面（undefined）时采纳自动识别的封面
                    cover: cur.cover === undefined ? song.cover : cur.cover,
                    fileMtime: song.fileMtime,
                    fileSize: song.fileSize,
                    updatedAt: song.updatedAt,
                  })
                } else {
                  newSongs.set(song.id, song)
                }
              }
              return { songs: newSongs }
            })
          }

          for (let offset = 0; offset < total; offset += SCAN_BATCH_SIZE) {
            // 排队期间或 stat 阶段已取消：不再开始任何 ID3 解析批次
            if (_scanCancelRequested) break
            const chunk = toParsePaths.slice(offset, offset + SCAN_BATCH_SIZE)
            const songs = await MusicLibrary.songsFromPaths(
              chunk,
              (done) => reportProgress(offset + done),
              (fallbackCount) => {
                fallbackSum += fallbackCount
                set({ id3Fallback: fallbackSum })
              },
            )
            // A3：写入文件指纹（复用本次已取到的 stats，避免二次 IPC）
            await attachFingerprints(songs, stats)
            // 个人中心：锁定专属目录内的歌曲艺术家名统一修正为锁定名称（入库前原地改写）
            for (const song of songs) applyLockedArtistToSong(song)
            await library.upsertSongs(songs, true)

            parsedSongs.push(...songs)
            pendingSongs.push(...songs)
            // 时间窗内的多批合并为一次刷新（仍是边扫边出现，只是刷新更稀疏）
            flushPendingSongs()
            processed += chunk.length
            reportProgress(processed)
            await yieldToRender()
            // 取消检查点：每批结束后响应「取消扫描」，已入库部分保留
            if (_scanCancelRequested) break
          }
          // 收尾强制刷新：保证列表拿到本批全部结果再进入回填 / 结束
          flushPendingSongs(true)

          // 回填歌曲（库中已有但缺指纹）：只补指纹不重读 ID3，同样分批落库
          for (let offset = 0; offset < backfillSongs.length; offset += SCAN_BATCH_SIZE) {
            if (_scanCancelRequested) break
            const chunk = backfillSongs.slice(offset, offset + SCAN_BATCH_SIZE)
            await attachFingerprints(chunk, stats)
            await library.upsertSongs(chunk, true)
            set((s) => {
              const newSongs = new Map(s.songs)
              for (const b of chunk) {
                const cur = newSongs.get(b.id)
                if (cur) newSongs.set(b.id, { ...cur, fileMtime: b.fileMtime, fileSize: b.fileSize })
              }
              return { songs: newSongs }
            })
            await yieldToRender()
          }

          // CUE 分轨虚拟曲目入库：元数据来自 CUE；封面仍按音频路径自动推断（同名/目录/内嵌）
          const existingCueIds = new Set(
            Array.from(get().songs.values()).filter((s) => s.cuePath).map((s) => s.id),
          )
          if (cueSongs.length > 0) {
            // 整轨镜像已由 CUE 分轨接管：移除此前以单曲形式入库的同路径条目（旧库升级场景）
            const plainDuplicates = Array.from(get().songs.values()).filter(
              (s) => !s.cuePath && cuedAudioPaths.has(normalizePath(s.path)),
            )
            for (const dup of plainDuplicates) {
              try {
                await library.removeSong(dup.id)
              } catch { /* 单项清理失败不阻塞扫描 */ }
            }
            // CUE 已被修改 / 删除：清理该目录下不再存在的旧虚拟曲目（解析失败的 CUE 保留）
            const currentCueIds = new Set(cueSongs.map((s) => s.id))
            const pathPrefix = normalizePath(folderPath).replace(/\/+$/, '') + '/'
            const staleCueSongs = Array.from(get().songs.values()).filter((s) =>
              s.cuePath &&
              normalizePath(s.cuePath).startsWith(pathPrefix) &&
              !failedCuePaths.has(normalizePath(s.cuePath)) &&
              !currentCueIds.has(s.id),
            )
            for (const stale of staleCueSongs) {
              try {
                await library.removeSong(stale.id)
              } catch { /* 单项清理失败不阻塞扫描 */ }
            }
            const removedIds = new Set([...plainDuplicates, ...staleCueSongs].map((s) => s.id))
            if (removedIds.size > 0) {
              set((state) => {
                const newSongs = new Map(state.songs)
                for (const id of removedIds) newSongs.delete(id)
                return { songs: newSongs }
              })
            }
            const cuePaths = [...new Set(cueSongs.map((s) => s.cuePath!).filter(Boolean))]
            let cueStats: Map<string, FileStatEntry> = new Map()
            if (typeof window.electronAPI.statFiles === 'function') {
              try {
                cueStats = await statFilesChunked(cuePaths)
              } catch {
                cueStats = new Map()
              }
            }
            await MusicLibrary.enrichCueMetadataFromAudio(cueSongs)
            for (const s of cueSongs) {
              const st = s.cuePath ? cueStats.get(s.cuePath) : undefined
              if (st?.exists) {
                s.fileMtime = st.mtimeMs
                s.fileSize = st.size
              }
              applyLockedArtistToSong(s)
              s.searchKey = generateSearchKey(s.title, s.artist, s.album)
            }
            await MusicLibrary.enrichAutoCovers(cueSongs)
            for (const s of cueSongs) {
              s.searchKey = generateSearchKey(s.title, s.artist, s.album)
            }
            await library.upsertSongs(cueSongs, true)
            set((state) => {
              const newSongs = new Map(state.songs)
              for (const song of cueSongs) {
                const cur = newSongs.get(song.id)
                if (cur) {
                  newSongs.set(song.id, {
                    ...cur,
                    title: song.title,
                    artist: song.artist,
                    album: song.album,
                    year: song.year,
                    genre: song.genre,
                    duration: song.duration > 0 ? song.duration : cur.duration,
                    searchKey: song.searchKey ?? cur.searchKey,
                    cuePath: song.cuePath,
                    cueStartSec: song.cueStartSec,
                    cueEndSec: song.cueEndSec,
                    cueTrackNo: song.cueTrackNo,
                    cover: cur.cover === undefined ? song.cover : cur.cover,
                    fileMtime: song.fileMtime,
                    fileSize: song.fileSize,
                    updatedAt: song.updatedAt,
                  })
                } else {
                  newSongs.set(song.id, song)
                }
              }
              return { songs: newSongs }
            })
            parsedSongs.push(...cueSongs)
            await yieldToRender()
          }

          set((s) => {
            // 记录扫描的文件夹
            const newFolders = new Map(s.folders)
            if (!newFolders.has(folderPath)) newFolders.set(folderPath, [])
            const addedCount = parsedSongs.filter((song) =>
              song.cuePath
                ? !existingCueIds.has(song.id)
                : !existingByPath.has(normalizePath(song.path)),
            ).length
            return {
              folders: newFolders,
              lastScanTime: Date.now(),
              scanning: false,
              scanProgress: null,
              scanScope: null,
              scanTraversal: null,
              // P2-#6: 反馈本次扫描结果（已扫过 / 本次新增 / 跳过与忽略统计 / 是否取消）
              scanResult: {
                scanned: rawAudioFileCount + cueSongs.length,
                // 只统计真正新增的（取消时会存在部分解析结果，不能按计划数上报）
                added: addedCount,
                existing: existingInFolder,
                ...traversal,
                // 解析阶段用户点了取消：本次结果同样不完整
                complete: traversal.complete && !_scanCancelRequested,
                cancelled: _scanCancelRequested,
              },
            }
          })

          // 异步补全 duration（不阻塞 scanFolder 主流程，补全后回写 DB + 内存）
          void enrichDurations(parsedSongs, library)
          // F3：扫描完成后同步 artists/albums 表
          void syncArtistsAlbumsInMemory(Array.from(get().songs.values()), library)
        } catch (error) {
          // P1-#8: 记录 store.error（供 LibraryView 全局错误横幅渲染），
          // 并重新抛出以便调用方（如 handleRescan）收集失败文件夹并报告用户
          set({
            error: error instanceof Error ? error.message : '扫描文件夹失败',
            scanning: false,
            scanProgress: null,
            scanScope: null,
            scanTraversal: null,
          })
          throw error
        } finally {
          _scanRunning = false
        }
        })
      },

      rescanAllFolders: async (folders) => {
        const failed: Array<{ folder: string; reason: string }> = []
        for (const [i, folder] of folders.entries()) {
          try {
            // 传入序号：状态条显示「第 2/5 个文件夹」，而不是每个目录从 0 重来
            await get().scanFolder(folder, { index: i + 1, total: folders.length })
          } catch (e) {
            // 单个文件夹失败不中断其余文件夹；原因回传给调用方汇总展示
            failed.push({ folder, reason: e instanceof Error ? e.message : '未知错误' })
          }
        }
        return { failed }
      },

      cancelScan: () => {
        if (!get().scanning) return
        _scanCancelRequested = true
        if (!_scanRunning) {
          // 任务仍在串行队列等待：记录意图，任务开始执行时恢复并补发 IPC
          _cancelRequestedWhileQueued = true
          return
        }
        try {
          // 通知主进程让遍历在下一个检查点收尾（部分结果仍会返回）
          window.electronAPI.cancelScan?.()
        } catch {
          // 通道不可用不影响：解析侧在每批结束后同样会检查该标志
        }
      },

      importFiles: (paths) => {
        // 去重：同一文件被多次传入（如快速双击、文件关联重复触发）只处理一次
        const unique = [...new Set(paths)]
        if (unique.length === 0) return Promise.resolve([])
        // 与 scanFolder 串行：避免与在途扫描/重载争抢 stat、ID3 与 IndexedDB 事务
        return enqueueLibraryTask(async () => {
        // 与 scanFolder 同一条路径：生成 Song（含 ID3 补全）-> 落库 IndexedDB（upsert，不覆盖已编辑数据）-> 合并进内存 state
        // P2-#4: 同 scanFolder，统计降级数供 UI 展示
        const cuePaths = unique.filter((p) => isCueFile(p))
        const plainPaths = unique.filter((p) => !isCueFile(p))
        let cueSongs: Song[] = []
        const cuedAudioPaths = new Set<string>()
        if (cuePaths.length > 0 && typeof window.electronAPI.expandCues === 'function') {
          try {
            const expansions = await window.electronAPI.expandCues(cuePaths)
            cueSongs = MusicLibrary.cueExpansionsToSongs(expansions ?? [])
            for (const s of cueSongs) cuedAudioPaths.add(normalizePath(s.path))
            await MusicLibrary.enrichCueMetadataFromAudio(cueSongs)
            await MusicLibrary.enrichAutoCovers(cueSongs)
            for (const s of cueSongs) {
              applyLockedArtistToSong(s)
              s.searchKey = generateSearchKey(s.title, s.artist, s.album)
            }
          } catch {
            cueSongs = []
          }
        }
        const effectivePlain = plainPaths.filter((p) => !cuedAudioPaths.has(normalizePath(p)))
        const songs = effectivePlain.length > 0
          ? await MusicLibrary.songsFromPaths(
              effectivePlain,
              undefined,
              (fallbackCount) => {
                set({ id3Fallback: fallbackCount })
              },
            )
          : []
        const library = getLibrary()
        await library.init()
        // A3：导入的文件也写入指纹，后续扫描可据此判定是否被修改
        await attachFingerprints(songs)
        // 个人中心：锁定专属目录内的歌曲艺术家名统一修正为锁定名称
        for (const song of songs) applyLockedArtistToSong(song)
        if (cueSongs.length > 0) await library.upsertSongs(cueSongs, true)
        await library.upsertSongs(songs)
        get().addSongs([...songs, ...cueSongs])
        // 库外音频（文件关联 / 导入的其他文件夹）必须授权其所在目录：
        // mpv 加载与 local-media 协议都做白名单校验，未授权时播放会被拒绝
        // （重启后从播放队列恢复这些歌时表现为「点了没反应 / 卡住不播」）。
        void authorizeExternalDirs([...songs, ...cueSongs])
        // 异步补全 duration
        void enrichDurations([...songs, ...cueSongs], library)
        // F3：导入完成后同步 artists/albums 表
        void syncArtistsAlbumsInMemory(Array.from(get().songs.values()), library)
        return [...songs, ...cueSongs]
        })
      },

      clearLibrary: async () => {
        const library = getLibrary()
        // 删除前收集全部歌曲 id：清库后需级联清理封面关联与零引用专有副本
        const ids = Array.from(get().songs.keys())
        await library.clear()
        set({
          songs: new Map(),
          artists: new Map(),
          albums: new Map(),
          folders: new Map(),
          lyricExistence: new Map(),
          lastScanTime: null,
        })
        // 清理队列中所有歌曲引用（避免播放时访问孤儿条目），history 同为 Song 引用需一并清空
        useQueueStore.setState({ items: [], currentIndex: 0, history: [], interrupt: [], activeInterrupt: null })
        // 若当前正在播放的歌曲被删除，停止播放并清空
        const currentSong = useAudioStore.getState().currentSong
        if (currentSong) {
          useAudioStore.setState({ currentSong: null, isPlaying: false })
        }
        // 同 removeSongsByIds：级联清理封面关联 / 附件目录 / 侵权取证记录（清库前先收集 ids）
        cascadeCleanupRemovedSongs(library, ids)
      },

      /**
       * 处理 chokidar 文件系统变更事件（主进程 fs:changed 广播）。
       *
       * 100ms 实时链路：
       * 1) removed：同步从内存 / 播放队列 / 当前播放移除，立即 commit 遥测；
       * 2) added：同步写入文件名推断的占位条目（列表立即可见），再异步补全 ID3；
       * 3) changed：元数据补全属于后台 enrich，不计入 100ms 结构同步时限。
       * 持久化与 ID3 解析全部在 commit 之后异步执行，不阻塞首次可见刷新。
       */
      handleFsChanged: async (payload) => {
        const result = { addedCount: 0, removedCount: 0, changedCount: 0 }
        const library = getLibrary()
        // 不在结构同步热路径上 await DB 初始化/持久化：它们属于后台旁路，
        // 否则 detectedAt → qy:fs-applied 会把 ID3 解析与落库时间算进 100ms SLA。
        const occurredAt = payload.detectedAt ?? payload.emittedAt ?? Date.now()
        const tx = syncMonitor.begin('library', 'replace', 'fs', occurredAt)

        // ===== removed：先从内存视图移除（同步，满足 100ms） =====
        const staleIds: string[] = []
        let staleVersions = new Map<string, number>()
        if (payload.removed.length > 0) {
          // removed 可能是文件或目录路径；歌曲条目按 path 精确匹配，
          // 目录路径按前缀匹配。预计算目录前缀集合替代逐条 O(n×m) 遍历。
          const removedPathSet = new Set(payload.removed.map(normalizePath))
          const removedDirPrefixes = payload.removed
            .map((rp) => normalizePath(rp).replace(/\/+$/, '') + '/')
            .filter((p) => p.length > 1)
          for (const s of get().songs.values()) {
            const songPath = normalizePath(s.path)
            const exactHit = removedPathSet.has(songPath)
            const dirHit = removedDirPrefixes.some((prefix) => songPath.startsWith(prefix))
            if (exactHit || dirHit) staleIds.push(s.id)
          }
          if (staleIds.length > 0) {
            const staleSet = new Set(staleIds)
            staleVersions = new Map(
              staleIds.map((id) => [id, entityVersion(get().songs.get(id))]),
            )
            set((s) => {
              const newSongs = new Map(s.songs)
              for (const id of staleIds) newSongs.delete(id)
              return { songs: newSongs, lastScanTime: Date.now() }
            })
            // 清理队列中被删除的歌曲引用（避免播放时访问孤儿条目）
            removeSongsFromPlayback(staleSet)
            result.removedCount = staleIds.length
          }
        }

        // ===== added：同步写入占位条目（列表立即可见） =====
        let newPaths: string[] = []
        if (payload.added.length > 0) {
          const existingPathSet = new Set(
            Array.from(get().songs.values()).map((s) => normalizePath(s.path)),
          )
          newPaths = payload.added.filter(
            (p) => isAudioFile(p) && !existingPathSet.has(normalizePath(p)),
          )
          if (newPaths.length > 0) {
            const placeholders = MusicLibrary.inferSongsFromPaths(newPaths)
            // 个人中心：占位条目也按锁定目录修正艺术家名（列表首帧即显示正确名称）
            for (const song of placeholders) applyLockedArtistToSong(song)
            get().addSongs(placeholders)
            result.addedCount = placeholders.length
          }
        }

        // 结构变更已全部反映到渲染数据源：提交 100ms SLA 采样
        // changed 单独出现时没有结构变更，不产生一次空采样（其补全走 enrich 通道）
        if (result.removedCount + result.addedCount > 0) {
          tx.commit(result.removedCount + result.addedCount)
        }

        // L3：歌词文件（.lrc/.txt）或目录级变更 → 失效对应候选缓存并增量刷新歌词真实存在性
        const lyricTouched = [...payload.added, ...payload.removed, ...payload.changed].filter(
          (p) => isLyricFilePath(p) || !isAudioFile(p),
        )
        if (lyricTouched.length > 0) {
          invalidateLyricExistencePaths(lyricTouched)
          void get().refreshLyricExistence()
        }

        // 结构变更已全部反映到渲染数据源：立即返回，调用方据此提交 100ms SLA 采样。
        // 以下持久化 / ID3 补全 / changed enrich 全部放入后台旁路，不阻塞首次可见刷新，
        // 也不计入 detectedAt → qy:fs-applied 的结构同步延迟。
        const changedPaths = payload.changed.length > 0 ? [...payload.changed] : []
        if (staleIds.length > 0 || newPaths.length > 0 || changedPaths.length > 0) {
          void (async () => {
            try {
              await library.init()
            } catch (e) {
              err('[libraryStore] 文件变更后台同步：DB 初始化失败（保留内存状态）:', e)
              return
            }

            // ===== 异步持久化 / 元数据补全 =====
            if (staleIds.length > 0) {
              try {
                await removeSongsVersioned(library, staleIds, staleVersions)
              } catch {
                // 持久层删除失败不影响内存一致性；下次启动 pruneStaleSongs 校准
              }
              const remaining = Array.from(get().songs.values())
              if (remaining.length > 0) void syncArtistsAlbumsInMemory(remaining, library)
              else useLibraryStore.setState({ artists: new Map(), albums: new Map() })
            }

            if (newPaths.length > 0) {
              try {
                const newSongs = await MusicLibrary.songsFromPaths(
                  newPaths,
                  undefined,
                  (fallbackCount) => set({ id3Fallback: fallbackCount }),
                )
                await attachFingerprints(newSongs)
                // 个人中心：监听新增的歌曲同样按锁定目录修正艺术家名
                for (const song of newSongs) applyLockedArtistToSong(song)
                await library.upsertSongs(newSongs)
                // 用补全后的条目替换占位条目（保留 addedAt，避免列表顺序跳动）
                const byId = new Map(newSongs.map((song) => [song.id, song]))
                set((s) => {
                  const newMap = new Map(s.songs)
                  for (const [id, song] of byId) {
                    const cur = newMap.get(id)
                    if (!cur) continue
                    newMap.set(id, { ...cur, ...song, addedAt: cur.addedAt })
                  }
                  return { songs: newMap }
                })
                // 异步补全 duration（不阻塞本次事件处理）
                void enrichDurations(newSongs, library)
                // F3：新增歌曲后同步 artists/albums 表
                void syncArtistsAlbumsInMemory(Array.from(get().songs.values()), library)
              } catch (e) {
                // 解析失败时保留占位条目，下次扫描会重试
                err('[libraryStore] 新增文件元数据补全失败:', e)
              }
            }

            // ===== changed：重读 ID3 标签，字段级覆盖（后台 enrich，不计 SLA） =====
            if (changedPaths.length > 0) {
              const enrichTx = syncMonitor.begin('library', 'enrich', 'fs', Date.now(), false)
              // 仅处理已在库中的歌曲（path 精确匹配）
              const changedPathSet = new Set(changedPaths.map(normalizePath))
              const affected = Array.from(get().songs.values()).filter((s) =>
                changedPathSet.has(normalizePath(s.path)),
              )
              if (affected.length > 0) {
                try {
                  // 重读 ID3 标签：用 songsFromPaths 解析（含 ID3 补全），
                  // F2：用 upsertSongs(override=true) 覆盖 ID3 标签来源字段
                  const refreshed = await MusicLibrary.songsFromPaths(
                    affected.map((s) => s.path),
                    undefined,
                    (fallbackCount) => set({ id3Fallback: fallbackCount }),
                  )
                  await attachFingerprints(refreshed)
                  // 个人中心：标签重读后再次按锁定目录修正艺术家名（避免被文件标签改回）
                  for (const song of refreshed) applyLockedArtistToSong(song)
                  await library.upsertSongs(refreshed, true)
                  // 同步刷新内存 Map（仅覆盖 ID3 来源字段）
                  const refreshedById = new Map(refreshed.map((s) => [s.path, s]))
                  set((s) => {
                    const newSongs = new Map(s.songs)
                    for (const song of affected) {
                      const cur = newSongs.get(song.id)
                      const fresh = refreshedById.get(song.path)
                      if (cur && fresh) {
                        // 仅覆盖 ID3 标签来源字段（白名单），用户编辑字段保留
                        newSongs.set(song.id, {
                          ...cur,
                          title: fresh.title,
                          artist: fresh.artist,
                          album: fresh.album,
                          year: fresh.year,
                          genre: fresh.genre,
                          copyright: fresh.copyright,
                          // 仅历史无封面（undefined）时采纳本次自动识别的封面；用户封面 / 显式清空保留
                          cover: cur.cover === undefined ? fresh.cover : cur.cover,
                          fileMtime: fresh.fileMtime,
                          fileSize: fresh.fileSize,
                          updatedAt: Date.now(),
                          version: entityVersion(cur) + 1,
                        })
                      }
                    }
                    return { songs: newSongs, lastScanTime: Date.now() }
                  })
                  result.changedCount = affected.length
                  // F3：元数据变更后同步 artists/albums 表
                  void syncArtistsAlbumsInMemory(Array.from(get().songs.values()), library)
                } catch (e) {
                  err('[libraryStore] changed 文件元数据补全失败:', e)
                }
              }
              enrichTx.commit(result.changedCount)
            }
          })()
        }

        return result
      },

      /**
       * L3：刷新曲库级歌词文件真实存在性（候选文件批量 stat，已探测路径走缓存）。
       * 代际守卫：并发触发时只采纳最后一次发起的结果，避免旧结果覆盖新状态。
       */
      refreshLyricExistence: async () => {
        const songs = Array.from(get().songs.values())
        const seq = ++lyricExistenceSeq
        const next = await refreshLyricExistenceService(songs, (paths) => statFilesChunked(paths))
        if (seq !== lyricExistenceSeq) return
        set({ lyricExistence: next })
      },

      /**
       * A4：运行数据一致性校验并返回结构化问题列表。
       * 检出孤儿条目时复用 pruneStaleSongs 完成清理（含队列引用 / 分类表同步）。
       * 校验本身失败不影响主流程，返回空结果。
       */
      validateLibrary: async () => {
        const songs = Array.from(get().songs.values())
        if (songs.length === 0) return { ok: true, issues: [] }
        const library = getLibrary()
        let result: ValidationResult
        try {
          result = await library.validate(songs)
        } catch {
          return { ok: true, issues: [] }
        }
        // 孤儿条目（文件已改名/删除）直接按本次校验已取得的 stat 结果删除，
        // 不再调用 pruneStaleSongs——那会对全库再跑一次 stat，启动 / 巡检时
        // 两次全量 stat 叠加正是「启动后一段时间界面发卡」的主要来源。
        const orphanIds = result.issues
          .filter((issue) => issue.type === 'orphan')
          .map((issue) => issue.songId)
        if (orphanIds.length > 0) {
          try {
            await get().removeSongsByIds(orphanIds)
          } catch {
            // 清理失败不影响校验结果返回
          }
        }
        return result
      },
    }),
    {
      name: 'qingyan-library',
      // 不持久化歌曲数据（可能很大），只持久化元信息
      partialize: (s) => ({
        lastScanTime: s.lastScanTime,
      }),
    }
  )
)
