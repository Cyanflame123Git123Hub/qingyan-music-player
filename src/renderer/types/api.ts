/**
 * 主进程 IPC API 类型声明
 */

import type { Song, PlayMode, ValidationResult, LibrarySnapshotInput } from './base'
import type { RealtimeWatcherConfig } from './governance'
import type { DataBackup } from './backup'
import type { PluginDataPackage } from './pluginData'
import type { LayoutMode } from '../../shared/layoutMode'

/**
 * fs:stat-files 单条结果（A3 文件指纹 + 存在性）。
 *
 * 区分“明确不存在”与“无法判定（权限/I/O/越权等暂态故障）”：
 * 只有 missing=true 才能作为删除/清理依据，未知故障必须保留条目。
 */
export interface FileStatEntry {
  exists: boolean
  /** 最后修改时间（浮点毫秒，避免整数秒精度带来的跨平台差异） */
  mtimeMs: number
  /** 文件字节大小 */
  size: number
  /** 仅当能确定文件缺失（ENOENT/ENOTDIR）时为 true；未知故障/越权/存在均为 false */
  missing: boolean
  /** 磁盘上的真实路径（大小写不敏感回退命中时与请求路径大小写不同），供后续读取使用 */
  realPath?: string
  /** 非存在时的失败原因，便于诊断 */
  error?: 'not_found' | 'unauthorized' | 'stat_failed'
}

/** 目录扫描（fs:scan-audio-files）返回的遍历统计 */
export interface ScanAudioResponse {
  /** 发现的音频文件绝对路径 */
  files: string[]
  /** 发现的 CUE 分轨索引绝对路径（可选：旧版本主进程/测试桩可能未提供） */
  cues?: string[]
  /** 实际访问的目录数（含读取失败的目录） */
  dirs: number
  /** 读取失败被跳过的目录数（权限 / 已删除 / 断连） */
  failedDirs: number
  /** 命中系统 / 程序目录排除规则而未遍历的目录数 */
  skippedDirs: number
  /** 已忽略的非音频文件数（封面 / 歌词 / 文档等） */
  skippedFiles: number
  /** 读取失败的目录详情（具体路径 + 系统错误码，最多 50 条） */
  errors: Array<{ path: string; code: string; message: string }>
  /** 错误详情是否被截断（failedDirs 仍是全量计数） */
  errorsTruncated: boolean
  /** 结果是否完整（未取消且无读取失败）；false 表示可能有遗漏 */
  complete: boolean
  /** 是否被用户取消（此时 files 为已发现的部分结果） */
  cancelled: boolean
  /** 遍历耗时（毫秒） */
  durationMs: number
}

/** cover:list 单条结果（封面图库条目） */
export interface CoverFileInfo {
  /** covers 目录内绝对路径（local-media:// 经此加载） */
  path: string
  /** 文件名（含扩展名） */
  name: string
  /** 小写扩展名（含点） */
  ext: string
  /** 字节大小 */
  size: number
  /** 修改时间（epoch ms） */
  mtime: number
  /** 引用该文件的歌曲 songId 列表（单图多歌共享场景的冲突检测依据） */
  associatedSongs: string[]
}

/** 单首歌曲的多图关联条目（一对多：order 展示顺序 + primary 默认主封面） */
export interface CoverAssociationEntry {
  order: string[]
  primary: string
}

/** cover:associate 返回结果 */
export interface AssociateCoverResult {
  /** 专有副本绝对路径 */
  path: string
  /** 主封面绝对路径（渲染层同步 song.cover 用） */
  primaryPath: string
  /** 该文件同时被其他歌曲引用的冲突提示 */
  sharedWith: Array<{ file: string; songIds: string[] }>
}

/** cover:add-to-song 返回结果（批量添加） */
export interface AddCoversResult {
  added: string[]
  primaryPath: string | null
  sharedWith: Array<{ file: string; songIds: string[] }>
  duplicates: string[]
}

/** 品牌自定义（安装后）持久化结构 */
export interface BrandingInfo {
  appName?: string
  iconPath?: string
  presetId?: string
}

/**
 * 应用全局设置
 */
/** 主题模式：system 跟随操作系统（matchMedia prefers-color-scheme） */
export type ThemeMode = 'dark' | 'light' | 'system'
/** 主题预设（仅覆盖核心背景与 accent，见 index.css [data-preset] 块与 theme/presets.ts） */
export type ThemePreset = 'default' | 'midnight' | 'forest' | 'sunset'
/** 动态背景效果模式：blur 模糊 / clear 清晰压暗 / gradient 模糊+径向渐变 */
export type DynBgEffect = 'blur' | 'clear' | 'gradient'

/**
 * 音乐库列表可选列（序号 / 标题 / 时长 / 操作固定显示，不在此列）。
 * 定义与取值见 utils/libraryColumns.ts。
 */
export type LibraryColumnKey =
  | 'artist'
  | 'album'
  | 'year'
  | 'genre'
  | 'bitrate'
  | 'sampleRate'
  | 'fileSize'
  | 'addedAt'
  | 'releaseDate'
  | 'releaseCompany'
  | 'copyright'

/**
 * R9：音乐库列表排序维度。
 * - title：默认标题序（selectSortedSongs 的增量缓存序，点标题表头即回到该序）；
 * - duration / addedAt：数值列，表头点击切换升降序（默认降序：长曲 / 新歌在前）。
 */
export type LibrarySortKey = 'title' | 'duration' | 'addedAt'

/** 音乐库排序偏好（持久化到设置，与 libraryColumns 同口径跨会话生效） */
export interface LibrarySort {
  key: LibrarySortKey
  dir: 'asc' | 'desc'
}

export const DEFAULT_LIBRARY_SORT: LibrarySort = { key: 'title', dir: 'asc' }

export interface AppSettings {
  theme: ThemeMode
  /** 主题预设，默认 default（紫夜空） */
  themePreset: ThemePreset
  accentColor: string
  language: 'zh-CN' | 'en-US'
  rememberLastPosition: boolean
  musicFolders: string[]
  volume: number
  globalShortcuts: Record<string, string>
  /** 动态背景：当前播放歌曲封面作为应用背景（模糊 + 渐变叠加），默认开启 */
  dynamicBackgroundEnabled: boolean
  /** 动态背景模糊量 px（0-60，默认 40；与亮度同为默认值时回落主题感知滤镜） */
  dynBgBlur: number
  /** 动态背景亮度（0.3-1.2，默认 0.55） */
  dynBgBrightness: number
  /** 动态背景切换过渡时长 ms（400-1500，默认 800） */
  dynBgTransitionMs: number
  /** 动态背景效果模式（默认 blur） */
  dynBgEffect: DynBgEffect
  /** 动态背景音频律动（低频能量驱动呼吸缩放），默认关闭 */
  dynBgPulse: boolean
  /** 频谱背景层：把实时频谱渲染为应用背景（任意视图透显），默认开启；关闭后回落纯色背景 */
  spectrumBackgroundEnabled: boolean
  /** 桌面背景窗口：独立透明窗口渲染实时频谱，作为系统级壁纸层，默认关闭 */
  desktopBackgroundEnabled: boolean
  /** 自动备份：启动时检查是否过期即写 userData/backups（保留 10 份），默认关闭 */
  autoBackupEnabled: boolean
  /** 自动备份间隔天数（1-30，默认 7） */
  autoBackupIntervalDays: number
  /** 正文基准字号 px（10-20，默认 13；全部 --fs-* 令牌乘 --font-scale 缩放，见 theme/fontScale.ts） */
  baseFontSize: number
  /** 减少动态效果：关闭界面动画、律动与轮播（默认跟随系统 prefers-reduced-motion，可在设置中手动切换） */
  reduceMotion: boolean
  /** 启动时显示问候页/欢迎页（仅在「个人中心」开启或关闭，关闭后启动直接进入应用） */
  showWelcome: boolean
  /** 启动后显示独立「使用提示」小窗（勾选「关闭此提示不再显示此页」后为 false，可在「帮助-使用教程」恢复） */
  showUsageTips: boolean
  /** E2 · 播放引擎：mpv（默认，真旁路/独占上限）或 legacy（回退旧 Web Audio） */
  audioEngine: 'mpv' | 'legacy'
  /** E2 · mpv 音频输出配置（设备/独占/采样格式/采样率） */
  mpvAudioOutput: MpvAudioOutputOptions
  /** E2 · 直通档：关闭 EQ + WASAPI 独占，与跨淡出互斥 */
  mpvDirectMode: boolean
  /** E2 · 实时频谱分析支路开关（关闭时主进程零开销） */
  mpvSpectrumEnabled: boolean
  /** 音乐库列表自定义列（默认仅艺术家 + 专辑；年份 / 流派默认隐藏） */
  libraryColumns: LibraryColumnKey[]
  /** R9 · 音乐库列表排序（标题默认升序；时长 / 加入时间点击表头切换，默认降序） */
  librarySort: LibrarySort
  /**
   * 极简模式：主界面只保留歌曲列表与底部播放栏，
   * 隐藏侧边栏 / 统计 / 筛选条 / 背景动效等装饰性内容
   */
  simpleMode: boolean
  /**
   * 更新提醒：启动时检查一次新版本，发现后在主窗口顶部横幅提示（仅提醒、不下载不安装，默认关闭）。
   * 独立于自动更新：自动更新是构建级能力（下载 / 安装），本项只控制是否主动提醒。
   */
  updateReminderEnabled: boolean
  /** 签约到期提醒提前天数（默认 7 天；App 挂载/曲库变化时扫描 licensingContracts） */
  contractRemindDays?: number
  /** 用户档案（首次引导填写；null = 未完成引导） */
  userProfile?: {
    /** 用户昵称（可空，问候语不称呼） */
    nickname?: string
    /** 用户生日 ISO "YYYY-MM-DD"（可空，跳过生日维度） */
    birthday?: string
    /** 个人签名 / 一句话座右铭（纯本地展示，不外送） */
    bio?: string
  }
  /** 自定义欢迎语（非空时覆盖默认问候语逻辑） */
  customGreeting?: string
}

/** 迷你窗口邻曲条目：只保留展示所需字段（整首 Song 跨进程传输过重） */
export interface MiniQueuePeekItem {
  id: string
  title: string
  artist: string
}

/**
 * 通过 contextBridge 暴露给渲染进程的 API
 */
/** E1 · mpv 音频输出配置（与主进程 MpvAudioOutputOptions 结构兼容） */
export interface MpvAudioOutputOptions {
  ao?: string
  exclusive?: boolean
  device?: string
  format?: string
  samplerate?: number
}

/** E2 · mpv 探测到的音频输出设备 */
export interface MpvAudioDevice {
  id: string
  name: string
}

/** E1 · mpv 影子状态（主进程广播，渲染侧镜像） */
export interface MpvStatePayload {
  engine: 'mpv'
  path: string | null
  isPlaying: boolean
  currentTime: number
  duration: number
  volume: number
  isMuted: boolean
  buffering: boolean
  connected: boolean
  /** mpv 进程是否真正加载了可播放媒体（file-loaded 后 true，end-file/stop/崩溃后 false） */
  mediaLoaded: boolean
  audioOutput: MpvAudioOutputOptions
  spectrumEnabled: boolean
}

/** E1 · 128 频点 + 256 波形帧（与主进程 SpectrumBridge 契约一致） */
export interface MpvSpectrumFrame {
  frequency: Uint8Array
  waveform: Uint8Array
  time: number
  active: boolean
}

/** E1 · 渲染侧访问主进程 mpv 引擎的唯一入口 */
export interface MpvApi {
  getState: () => Promise<MpvStatePayload | null>
  load: (filePath: string) => Promise<boolean>
  play: () => Promise<boolean>
  pause: () => Promise<void>
  seek: (time: number) => Promise<number | null>
  setVolume: (volume: number) => Promise<number | null>
  toggleMute: () => Promise<boolean | null>
  /** 跨淡出音量包络（0~1，缩放期望音量写 mpv；不回写影子状态音量） */
  setFadeVolume: (factor: number) => Promise<void>
  setEq: (graph: string | null) => Promise<void>
  getAudioParams: () => Promise<Record<string, unknown> | null>
  listAudioDevices: () => Promise<MpvAudioDevice[]>
  setSpectrumEnabled: (enabled: boolean) => Promise<MpvStatePayload | null>
  setAudioOutput: (options: MpvAudioOutputOptions) => Promise<MpvStatePayload | null>
  onState: (callback: (state: MpvStatePayload) => void) => () => void
  onEnded: (callback: (payload: { path: string | null }) => void) => () => void
  onError: (callback: (message: string) => void) => () => void
  onSpectrumFrame: (callback: (frame: MpvSpectrumFrame) => void) => () => void
  /** R2：加载失败终态事件（拒绝授权 / 命令失败 / 超时 / 解码错误），渲染层据此复位播放态 */
  onLoadFailed: (callback: (payload: { path: string; reason: string }) => void) => () => void
}

/**
 * 手动检查更新结果（只读，不下载/安装）。
 * - update-available：GitHub 最新正式版比当前构建新
 * - up-to-date：已是最新（或当前构建领先于已发布版本）
 * - error：网络/超时/响应异常，message 可直接展示
 */
export type UpdateCheckResult =
  | {
      status: 'update-available'
      currentVersion: string
      latestVersion: string
      releaseUrl: string
      publishedAt: string | null
    }
  | {
      status: 'up-to-date'
      currentVersion: string
      latestVersion: string
      releaseUrl: string
    }
  | {
      status: 'error'
      currentVersion: string
      message: string
    }

/** 手动获取发行信息建议值（预览确认后才写入曲库，绝不自动覆盖） */
export interface ReleaseMetadataSuggestion {
  /** epoch ms（本地零点）；未获取到时不返回 */
  releaseDate?: number
  /** 发行公司 / 厂牌；未获取到时不返回 */
  releaseCompany?: string
  /** 由发行平台链接域名本地识别出的平台名 */
  platformName?: string
  /** Cover Art Archive 封面地址（仅由 MusicBrainz release MBID 拼出） */
  coverUrl?: string
  /** 主进程取回的封面 data URL 预览（不落盘，符合渲染层 CSP） */
  coverPreview?: string
  /** LRCLIB 歌词建议值（同步 LRC 优先，纯文本兜底） */
  lyrics?: { synced?: string; plain?: string }
  source: 'musicbrainz' | 'itunes' | 'none'
  message?: string
}

/** 手动获取发行信息的查询参数 */
export interface ReleaseMetadataQuery {
  url?: string
  title: string
  artist: string
  album?: string
  duration?: number
}

/** 手动保存建议歌词的结果（skipped=true 表示已有 .lrc，未覆盖） */
export interface SaveFetchedLyricResult {
  path: string
  skipped: boolean
}

/**
 * 自动更新状态机（与 src/main/auto-update.ts 同口径）。
 * - disabled：未启用（开发态 / 未打包 / 环境变量未开启 / 更新源非 https），此时走手动检查链路
 * - idle：已启用待检查；checking：检查中
 * - not-available：已是最新；available：发现新版本（可下载）
 * - downloading：下载中（带进度）；downloaded：下载完成（可重启安装；安装失败保留此状态并带 error）
 * - error：检查 / 下载失败（error 为可展示文案）
 */
export type AutoUpdateStatus =
  | 'disabled'
  | 'idle'
  | 'checking'
  | 'not-available'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'error'

export interface AutoUpdateState {
  status: AutoUpdateStatus
  /** 当前应用版本 */
  currentVersion: string
  /** 检测到 / 已下载的新版本号 */
  version?: string
  /** 下载进度百分比 0-100（downloading 时提供） */
  percent?: number
  /** 已下载字节数（downloading 时提供） */
  transferred?: number
  /** 总字节数（downloading 时提供） */
  total?: number
  /** error 状态的可展示文案 */
  error?: string
  /** disabled 状态的原因 */
  disabledReason?: string
}

/** 主进程启动偏好（与 src/main/launch-prefs.ts 同口径） */
export interface LaunchPrefs {
  fileAssocMiniOnly: boolean
  miniAlwaysOnTop: boolean
  trayClickMini: boolean
  miniAutoHideOnMain: boolean
}

export interface ElectronAPI {
  // 窗口控制
  minimizeWindow: () => void
  maximizeWindow: () => void
  closeWindow: () => void
  /** 手动检查更新（主进程请求 GitHub Releases API；仅用户点击时发起，不下载不安装） */
  checkForUpdates: () => Promise<UpdateCheckResult>
  /** 触发一次静默更新检查（「更新提醒」开启时由渲染层调用；不下载不安装） */
  checkSilentUpdate: () => Promise<void>
  /** 静默更新检查结果推送（仅「发现新版本」才推送，写入 uiStore.updateNotice 供顶栏横幅展示）；返回取消订阅函数 */
  onSilentUpdateCheck: (callback: (result: UpdateCheckResult) => void) => () => void
  /** 自动更新：查询当前状态（未启用返回 disabled 与原因） */
  getAutoUpdateState: () => Promise<AutoUpdateState>
  /** 自动更新：触发一次检查（检查/下载中重入为空操作） */
  checkAutoUpdate: () => Promise<AutoUpdateState>
  /** 自动更新：下载已发现的新版本（仅 available 状态有效） */
  downloadAutoUpdate: () => Promise<AutoUpdateState>
  /** 自动更新：重启并安装已下载版本（仅 downloaded 状态生效，返回是否已触发） */
  installAutoUpdate: () => Promise<boolean>
  /** 自动更新：订阅主进程推送的状态变化，返回取消订阅函数 */
  onAutoUpdateStatus: (callback: (state: AutoUpdateState) => void) => () => void
  /** 应用信息（版本号单一真源：构建期冻结，回退运行时 app.getVersion()） */
  getAppInfo: () => Promise<{
    version: string
    name: string
    electron: string
    chrome: string
    node: string
    platform: string
    arch: string
    /** 运行时读到的版本（打包后 package.json）：与 version 对照可发现漂移 */
    runtimeVersion: string
  }>
  toggleMiniWindow: () => void
  closeMiniWindow: () => void
  /** 权威查询迷你窗口真实可见状态（主进程为真相源） */
  queryMiniWindowVisible: () => Promise<boolean>
  /** 订阅迷你窗口可见状态广播（幂等纠正渲染层镜像漂移） */
  onMiniWindowVisible: (callback: (visible: boolean) => void) => () => void
  /** 三态布局切换（完整 / 极简 / 迷你）：主进程统一编排窗口显隐并广播状态 */
  setLayoutMode: (mode: LayoutMode) => Promise<LayoutMode | null>
  /** 订阅主进程广播的三态布局状态 */
  onLayoutState: (callback: (mode: LayoutMode) => void) => () => void
  /** 桌面背景窗口：启用/关闭（主进程真相源为窗口可见状态） */
  setDesktopBackgroundEnabled: (enabled: boolean) => void
  /** 权威查询：桌面背景窗口真实启用状态（主进程为真相源） */
  queryDesktopBackgroundEnabled: () => Promise<boolean>
  /** 订阅扫描遍历进度（目录数 / 已发现音频数 / 跳过与失败目录数 / 忽略的非音频数 / 当前目录） */
  onScanTraversalProgress: (callback: (payload: {
    files: number
    dirs: number
    skippedDirs: number
    failedDirs: number
    skippedFiles: number
    currentDir: string
  }) => void) => () => void
  /** 订阅主进程广播的桌面背景窗口状态（幂等纠正，无副作用） */
  onDesktopBackgroundVisible: (callback: (visible: boolean) => void) => () => void
  /** 桌面背景订阅：主界面是否在前台（true 时挂起壁纸层绘制，避免与主界面争抢 GPU） */
  onDesktopMainActive: (callback: (active: boolean) => void) => () => void

  // 文件系统
  openDirectory: (defaultPath?: string) => Promise<string | null>
  /** 拖放的 File 对象 → 磁盘绝对路径（webUtils.getPathForFile 透传；渲染层自造的 File 返回空串） */
  getPathForFile: (file: File) => string
  /** 拖入目录预检 + 一次性授权令牌签发：返回 { ok } 或 { ok:false, reason }；仍需用户确认后 authorizeDirectory 消费 */
  prepareDroppedDirectory: (dirPath: string) => Promise<{ ok: boolean; reason?: string }>
  /** 拖入音频文件校验 + 会话级授权所在目录（不写 allowed-roots.json），返回通过 / 拒绝清单 */
  prepareDroppedAudioFiles: (paths: string[]) => Promise<{
    ok: string[]
    rejected: Array<{ path: string; reason: string }>
  }>
  /** C3：显式授权目录（持久化到 allowed-roots.json），仅接受主进程目录对话框刚返回的路径；返回是否授权成功 */
  authorizeDirectory: (dirPath: string) => Promise<boolean>
  /** 添加文件夹前的可扫描性预检：返回 { ok } 或 { ok:false, reason }（系统目录 / 整个磁盘 / 不可读） */
  validateMusicRoot: (dirPath: string) => Promise<{ ok: boolean; reason?: string }>
  /** 渲染进程未捕获错误上报（主进程写入按天日志，生产环境无 DevTools 时的取证通道） */
  reportRendererError: (message: string) => void
  openFiles: (
    defaultPath?: string,
    filters?: Record<string, string[]>
  ) => Promise<string[]>
  /** 扫描目录下的音频文件；返回遍历统计（跳过目录 / 忽略的非音频数 / 是否被取消） */
  scanAudioFiles: (folderPath: string) => Promise<ScanAudioResponse>
  /**
   * 展开 CUE 分轨索引：主进程解析 .cue 并返回虚拟曲目（音频绝对路径 + 起止秒 + 元数据）。
   * 单张失败返回 ok=false；通道缺失或越权路径时返回空数组。
   */
  expandCues?: (cuePaths: string[]) => Promise<import('../../shared/cue').CueExpansion[]>
  /** 取消当前窗口正在进行的目录扫描（遍历在下一个检查点收尾，已发现结果保留） */
  cancelScan: () => void
  /** 批量检查音频文件是否存在，返回 Map<原路径, { 是否存在, mtimeMs, size }>（A3 变更检测 / 清理残留用） */  statFiles: (paths: string[]) => Promise<Map<string, FileStatEntry>>
  readAudioHeader: (filePath: string, bytes?: number) => Promise<ArrayBuffer | null>
  /** 读取音频文件尾部字节（APE / AIFF / DSF 等标签位于尾部的格式） */
  readAudioTail?: (filePath: string, bytes?: number) => Promise<ArrayBuffer | null>
  /** 歌曲详情全量标签分析：头 2MB + 尾 128KB + 文件 stat；越权/失败返回 null */
  readAudioTagRegions: (filePath: string) => Promise<{
    head: ArrayBuffer
    tail: ArrayBuffer
    size: number
    mtimeMs: number
  } | null>
  /** 读取音频文件全部字节（ArrayBuffer），供构造 Blob objectURL 同源播放；越权/失败返回 null */
  readAudioFile: (filePath: string) => Promise<ArrayBuffer | null>
  /** 用随包 mpv 批量探测时长，返回 Map<原路径, 秒>；未授权 / mpv 缺失返回空对象 */
  probeMpvDurations?: (paths: string[]) => Promise<Record<string, number>>
  /**
   * 用随包 mpv 导出音频片段（48kHz 立体声 16bit PCM WAV 字节），从 startSec 起 durationSec 秒。
   * 覆盖 Chromium 解码器不支持的格式；越权 / mpv 缺失 / 解码失败返回 null。
   */
  extractAudioTrack?: (filePath: string, startSec: number, durationSec: number) => Promise<ArrayBuffer | null>
  readLyricFile: (filePath: string) => Promise<string | null>
  /** 写入歌词文件（编辑保存 / 手动关联后落盘）。越权 / 超大载荷 / 写失败均返回 false */
  writeLyricFile: (filePath: string, text: string) => Promise<boolean>
  /** 保存渲染层生成的 PNG/GIF/WebM 歌词分享卡片（dataURL）到用户选定路径；取消/主进程拒绝返回 null（T25） */
  saveLyricCard: (dataUrl: string, meta?: { label?: string }) => Promise<string | null>
  /**
   * 监听文件系统变更（chokidar 主进程监控广播）。
   * 载荷为去抖聚合后的事件：added=新增音频文件、removed=删除的文件/目录、changed=内容变更。
   * 返回清理函数。
   */
  onFsChanged: (
    callback: (payload: {
      added: string[]
      removed: string[]
      changed: string[]
      /** 主进程最早检测到事件的时间（epoch ms） */
      detectedAt: number
      /** 主进程广播时间（epoch ms） */
      emittedAt: number
    }) => void
  ) => () => void

  /**
   * 数据治理：下发实时采集参数（去抖窗口 / 写入稳定阈值 / 单批上限）。
   * 主进程会再次夹紧并返回实际生效值。
   */
  configureRealtimeSync: (config: RealtimeWatcherConfig) => Promise<RealtimeWatcherConfig>

  // ===== 数据一致性定时巡检（D6）=====
  /**
   * 监听主进程定时巡检请求（每 30min 一次）。
   * 渲染侧收到后运行 validateLibrary，再通过 reportInspectResult 回传结果。
   * 返回清理函数。
   */
  onInspectRun: (callback: () => void) => () => void
  /** 向主进程回传巡检结果（主进程负责日志与超阈值告警） */
  reportInspectResult: (result: ValidationResult) => void
  /**
   * 监听主进程超阈值告警（孤儿 > 10 或封面失效 > 5）。
   * 返回清理函数。
   */
  onInspectAlert: (callback: (result: ValidationResult) => void) => () => void

  // 歌曲封面处理
  saveSongCover: (songId: string, filePath: string) => Promise<string | null>
  /**
   * 提取音频内嵌封面并落盘到 `userData/covers/embedded/{songId}.{ext}`，返回绝对路径。
   * 支持 ID3v2 APIC / FLAC PICTURE / MP4 covr / APEv2 Cover Art / WMA WM/Picture；
   * 无内嵌封面、文件不可读或参数越权返回 null（主进程内部只传路径，不传图片字节）。
   */
  extractEmbeddedCover?: (songId: string, filePath: string) => Promise<string | null>
  /** 重命名封面（covers 副本）：封面图库「修改文件名」用；越权 / 非法扩展名返回 null */
  renameCover: (songId: string, currentCover: string, newBaseName: string) => Promise<string | null>

  // ===== 歌曲附件（版权证书 / 签约合同文件）=====
  /**
   * 保存歌曲附件：源文件须已授权目录内，扩展名限 图片 + PDF，复制到
   * `userData/attachments/{songId}/{fileName}` 并返回绝对路径；越权 / 非白名单 / 超 20MB / 非普通文件返回 null。
   * fileName 缺省取源文件基名（渲染层可传业务名如「音著协登记证书.pdf」）。
   */
  saveSongAttachment: (songId: string, filePath: string, fileName?: string) => Promise<string | null>
  /**
   * C-1：保存侵权取证附件（截图 / PDF）：源文件须已授权目录内，扩展名同 saveSongAttachment（图片 + PDF），
   * 复制到 `userData/attachments/{songId}/infringement/{fileName}` 并返回绝对路径；越权 / 非白名单 / 超 20MB / 非普通文件返回 null。
   * 与版权证书 / 合同附件目录平级共存，删歌时 attachmentCascadeRemove 整体回收（含 infringement 子目录）。
   */
  saveInfringementAttachment: (songId: string, filePath: string, fileName?: string) => Promise<string | null>
  /** 歌曲删除级联：回收该歌曲的附件目录（userData/attachments/{songId}/ 整体移除）；目录不存在静默忽略 */
  attachmentCascadeRemove: (songIds: string[]) => Promise<{ removed: number }>
  /** 打开单个歌曲附件（系统默认程序；仅 attachments 目录内图片 + PDF 白名单文件；越权 / 不存在返回 false） */
  openAttachment: (filePath: string) => Promise<boolean>
  /** 删除单个附件文件（移除取证记录时回收其附件；仅 attachments 目录内白名单文件；越权 / 不存在返回 false） */
  removeAttachmentFile: (filePath: string) => Promise<boolean>

  // ===== 封面图库 =====
  /** 列举 covers 目录全部封面（按修改时间降序；associatedSongs = 引用该文件的歌曲） */
  listCovers: () => Promise<CoverFileInfo[]>
  /** 删除 covers 目录内的一张封面（物理删除并级联清理全部关联引用） */
  deleteCover: (coverPath: string) => Promise<boolean>
  /** 手动关联：复制为歌曲专有副本并登记关联、设为主封面 */
  associateCover: (coverPath: string, targetSongId: string) => Promise<AssociateCoverResult | null>
  /** 图库直传：把用户选择的图片复制进 covers 目录（基名保留原名），供同名自动关联 */
  uploadCoverToGallery: (filePath: string) => Promise<string | null>

  // ===== 封面多图关联（一对多）=====
  /** 读取关联索引（Record<songId, { order, primary }>）；可传 legacy 做首访种子合并 */
  getCoverAssociations: (legacy?: Record<string, string>) => Promise<Record<string, CoverAssociationEntry>>
  /** 按歌曲查询全部关联封面（按展示顺序，剔除磁盘缺失项） */
  listCoversBySong: (songId: string) => Promise<CoverFileInfo[]>
  /** 批量添加：复制源图片为歌曲专有副本并登记关联（单批上限 20） */
  addCoversToSong: (songId: string, filePaths: string[]) => Promise<AddCoversResult>
  /**
   * 从图库选择已有封面并关联到歌曲（不复制文件，共享引用）。
   * primaryPath = 关联后的主封面绝对路径（歌曲原无主封面时取首张）。
   */
  linkCoversToSong: (songId: string, files: string[]) => Promise<AddCoversResult & { missing: string[] }>
  /** 设默认主封面；返回主封面绝对路径（渲染层同步 song.cover） */
  setPrimaryCover: (songId: string, file: string) => Promise<string | null>
  /** 重排歌曲封面展示顺序 */
  reorderSongCovers: (songId: string, files: string[]) => Promise<boolean>
  /** 从歌曲移除一张封面关联（文件保留在图库） */
  removeCoverFromSong: (songId: string, file: string) => Promise<boolean>
  /** 歌曲删除级联：移除关联并回收零引用专有副本 */
  coverCascadeRemove: (songIds: string[]) => Promise<{ orphanedFiles: string[] }>

  // ===== 品牌自定义（安装后）=====
  /** 读取当前品牌（appName / iconPath / presetId；空字段 = 未自定义） */
  getBranding: () => Promise<BrandingInfo>
  /** 设置品牌：iconPath 传源文件路径，iconDataUrl 传系统预设 PNG dataURL；返回生效结果或携带 error 原因 */
  setBranding: (patch: {
    appName?: string | null
    iconPath?: string | null
    iconDataUrl?: string | null
    presetId?: string | null
  }) => Promise<BrandingMutationResult>
  /** 清除全部自定义，名称/图标/快捷方式回落默认 */
  resetBranding: () => Promise<BrandingMutationResult>
  resetBrandingName: () => Promise<BrandingMutationResult>
  resetBrandingIcon: () => Promise<BrandingMutationResult>
  /**
   * 手动重建桌面 / 开始菜单 / 任务栏固定入口：按当前品牌名与图标删除旧名快捷方式并补写新入口。
   * 返回逐项目标结果，供 UI 展示「桌面 ✅ / 开始菜单 ⚠ 原因」。
   */
  rebuildBrandingShortcuts: () => Promise<BrandingShortcutResult>
  /**
   * 订阅品牌变更广播（T19 被动刷新）：主进程 branding:set/reset/启动应用后广播，
   * 页面内展示点（Titlebar 应用名等）据此即时跟随，无需手动重载。
   * @param callback 接收当前生效应用名（自定义优先，回落默认「青焰音乐日记」）
   * @returns 取消订阅函数
   */
  onBrandingChanged: (callback: (appName: string) => void) => () => void

  // ===== 外链跳转（发行平台链接等，经 shell.openExternal 用系统浏览器打开，仅 http/https）=====
  /** 打开外链（系统浏览器）。仅放行 http/https；非法 URL / 协议返回 false */
  openExternal: (url: string) => Promise<boolean>
  /** 打开系统默认应用设置（仅 Windows，用于设为默认音频播放器） */
  openDefaultApps?: () => Promise<boolean>

  /** 手动获取发行信息建议值；须经授权窗口确认后才调用，不随扫描自动联网 */
  fetchReleaseMetadata?: (query: ReleaseMetadataQuery) => Promise<ReleaseMetadataSuggestion>
  /** 从 Cover Art Archive 白名单下载封面到 covers 目录，返回绝对路径 */
  downloadCoverArt?: (url: string, songId: string) => Promise<string | null>
  /** 把建议歌词写入歌曲同目录 .lrc（已有文件则跳过不覆盖） */
  saveFetchedLyric?: (songPath: string, text: string) => Promise<SaveFetchedLyricResult | null>

  /** 在系统文件管理器中定位文件（右键菜单「打开文件所在位置」）；路径未授权或不存在返回 false */
  showItemInFolder: (filePath: string) => Promise<boolean>

  /** 在系统文件管理器中打开曲库文件夹（音乐库设置「打开目录」）；未授权或目录不存在返回 false */
  openFolder?: (dirPath: string) => Promise<boolean>

  // ===== 曲库快照导出（D7）=====
  /**
   * 导出当前曲库快照为 JSON 文件（弹出保存对话框，由用户选择落盘位置）。
   * generatedAt / appVersion 由主进程补齐；返回最终写入路径，取消返回 null。
   */
  exportLibrarySnapshot: (data: LibrarySnapshotInput) => Promise<string | null>

  // ===== 统一数据备份/导入 =====
  /** 导出全量备份到用户选定位置（保存对话框），返回写入路径，取消返回 null */
  exportBackup: (data: DataBackup) => Promise<string | null>
  /** 写自动备份到 userData/backups（主进程保留最近 10 份），返回是否成功 */
  writeAutoBackup: (data: DataBackup) => Promise<{ ok: boolean; filePath?: string; error?: string }>
  /** 列举自动备份文件（按 mtime 降序），供查最近备份时间 */
  listAutoBackups: () => Promise<Array<{ filePath: string; mtimeMs: number }>>
  /** 导出插件配置与沙盒存储为 JSON（保存对话框），返回写入路径，取消返回 null */
  exportPluginData: (data: PluginDataPackage) => Promise<string | null>

  // ===== 清除旧缓存（设置 → 数据维护）=====
  /**
   * 清除可再生的旧缓存（Chromium 磁盘缓存 / 崩溃转储 / 轮转旧日志）。
   * 不碰封面 / 曲库 / 设置 / 备份 / 授权白名单。返回被清除项与释放字节数。
   */
  clearOldCache: () => Promise<
    | { ok: boolean; chromiumCacheCleared?: boolean; removedItems?: Array<{ label: string; bytes: number }>; totalRemovedBytes?: number; error?: string }
    | null
  >

  // 迷你窗口尺寸
  setMiniWindowExpanded: (expanded: boolean) => void

  // 迷你窗口位置
  getMiniWindowPosition: () => Promise<{ x: number; y: number }>
  saveMiniWindowPosition: (pos: { x: number; y: number }) => Promise<boolean>
  /** 向迷你窗口发送事件（主窗口使用） */
  sendToMiniWindow: (channel: string, data: unknown) => void
  /** 监听音频加载失败广播（迷你窗口库外未授权文件回退提示使用） */
  onAudioStateError: (callback: (data: { reason: string }) => void) => () => void
  /** 监听音频状态广播（迷你窗口使用） */
  onAudioStateUpdate: (
    callback: (data: {
      currentTime: number
      duration: number
      isPlaying: boolean
      volume: number
      isMuted: boolean
      song: Song | null
      /** 队列邻曲（仅展示字段）：迷你窗口三首临时列表用 */
      prev?: MiniQueuePeekItem | null
      next?: MiniQueuePeekItem | null
      /** 播放模式（与主窗口 queueStore.mode 单一真源） */
      playMode?: PlayMode
    }) => void
  ) => () => void
  /** 迷你窗口 → 主窗口：转发播放控制（seek/volume 需携带数值） */
  sendAudioControl: (action: string, value?: number) => void
  /** 迷你窗口封面点击 → 请求主进程编排「展开至主窗口播放器」过渡 */
  expandToMain: () => void
  /** 主窗口订阅：迷你播放器展开触发的导航指令 */
  onAppNavigate: (callback: (payload: { view: string; source?: string }) => void) => () => void
  /** 迷你窗口订阅：卡片退场过渡参数（位移向量 + 时长） */
  onMiniExpanding: (callback: (payload: { dx: number; dy: number; ms: number }) => void) => () => void
  /** 迷你窗口订阅：右键菜单「打开播放器主界面」（复用封面点击的展开过渡） */
  onMiniMenuExpand: (callback: () => void) => () => void
  /** 主窗口监听来自迷你窗口的播放控制 */
  onAudioControl: (callback: (action: string, value?: number) => void) => () => void

  // 托盘事件
  onTrayAction: (callback: (action: string) => void) => () => void
  setTrayPlayingState: (isPlaying: boolean) => void
  /** R13：主窗口最大化态拉取（标题栏挂载时同步真实状态） */
  getWindowMaximized: () => Promise<boolean>
  /** R13：主窗口最大化态广播（maximize/unmaximize 时翻转图标） */
  onMaximizedChange: (callback: (maximized: boolean) => void) => () => void

  /** R10：主进程全局快捷键注册结果拉取（设置页挂载时主动调用） */
  getShortcutRegisterResults: () => Promise<Array<{ label: string; ok: boolean; primary: string; fallback: string | null }>>
  /** R10：主进程全局快捷键注册结果回报（设置页展示「被占用 / 注册失败」提示） */
  onShortcutRegisterResults: (callback: (results: Array<{ label: string; ok: boolean; primary: string; fallback: string | null }>) => void) => () => void

  // 全局快捷键事件
  onGlobalShortcut: (callback: (action: string) => void) => () => void

  // 应用事件
  /** 由操作系统转交的音频文件（双击文件关联、命令行参数），统一以数组形式投递 */
  onOpenFiles: (callback: (paths: string[]) => void) => () => void
  /** 由操作系统转交的 .lrc 歌词文件，走歌词页分流 */
  onOpenLyricFiles: (callback: (paths: string[]) => void) => () => void

  // 启动偏好（主进程为真相源，冷启动首帧可读）
  getLaunchPrefs: () => Promise<LaunchPrefs>
  setLaunchPrefs: (patch: Partial<LaunchPrefs>) => Promise<LaunchPrefs>
  /** 渲染层监听就绪后通知主进程投递冷启动暂存的关联文件 */
  notifyRendererReady: () => void
  /** 启动上下文：是否由外部文件（文件关联/命令行）唤起，用于跳过欢迎页 */
  getLaunchContext: () => Promise<{ externalFiles: boolean }>

  /** E1 · mpv 播放引擎（主进程托管，渲染侧仅经 IPC 控制与订阅） */
  mpv: MpvApi
}

/** 品牌保存返回值：shortcut.ok=false 时不得向用户宣称快捷方式已全部更新 */
export interface BrandingShortcutResult {
  ok: boolean
  updated: string[]
  removed: string[]
  failed: Array<{ label: string; path: string; reason: string }>
  /** 逐目标摘要（桌面 / 开始菜单 / 任务栏固定 / 公共入口），设置页逐项展示 */
  targets?: Array<{ label: string; ok: boolean; detail: string }>
}

export interface BrandingMutationResult {
  appName?: string
  iconPath?: string
  error?: string
  shortcut?: BrandingShortcutResult
}

// 声明全局 window.electronAPI
declare global {
  interface Window {
    electronAPI: ElectronAPI
  }
}
