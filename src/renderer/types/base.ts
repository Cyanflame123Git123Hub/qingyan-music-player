/**
 * 基础数据模型类型
 */

// ============================================================================
// 歌曲 / 艺术家 / 专辑
// ============================================================================

/** 发行平台条目：名称 + 可选跳转链接（如「网易云音乐」/「Spotify」+ 平台 URL） */
export interface ReleasePlatform {
  name: string
  /** 平台跳转链接（http/https）；缺省则不可点击 */
  url?: string
}

export interface Song {
  id: string
  path: string
  title: string
  artist: string
  album: string
  albumId?: string
  duration: number
  bitrate?: number
  sampleRate?: number
  addedAt: number
  updatedAt: number
  /** 歌词文件路径（推断） */
  lyricPath?: string
  /** 内部字段：所属文件夹路径 */
  _folder?: string
  /** 发行年份（可选，从 ID3 读取或手动输入） */
  year?: number
  /** 流派（可选） */
  genre?: string
  /** 版权来源（可选，C1 合规字段：从 ID3 TCOP / FLAC COPYRIGHT 标签读取，或手动输入） */
  copyright?: string
  /** 发行日期（epoch ms，手动输入；可选） */
  releaseDate?: number
  /** 发行公司（可选，手动输入） */
  releaseCompany?: string
  /** 发行平台（多平台，每平台可附外链；可选，手动输入） */
  releasePlatforms?: ReleasePlatform[]
  /** 封面图片绝对路径（由主进程复制到 appData 目录后写入） */
  cover?: string
  /** 检索键：小写拼接 `${title} ${artist} ${album}`，M3 用于 where 前缀搜索（IndexedDB 复合索引） */
  searchKey?: string
  /** A3 文件指纹：最后修改时间（mtimeMs 浮点毫秒），扫描时比对判定文件是否被修改 */
  fileMtime?: number
  /** A3 文件指纹：文件字节大小，与 fileMtime 联合判定文件是否被修改 */
  fileSize?: number
  /**
   * 数据版本号（并发控制）：每次写入 +1。
   * 历史数据无此字段时按 v1 处理，写入时自动补齐。
   */
  version?: number
}

// ============================================================================
// 数据一致性校验（A4）
// ============================================================================

/** 校验问题类型：孤儿 / 元数据缺失 / 重复 / 时长过期 / 封面失效 */
export type ValidationIssueType =
  | 'orphan'
  | 'missing_meta'
  | 'dup'
  | 'stale_duration'
  | 'broken_cover'

export interface ValidationIssue {
  type: ValidationIssueType
  songId: string
  detail: string
}

export interface ValidationResult {
  ok: boolean
  issues: ValidationIssue[]
}

export interface Artist {
  id: string
  name: string
  songCount?: number
}

export interface Album {
  id: string
  name: string
  artistId?: string
  songCount?: number
  cover?: string
}

// ============================================================================
// 曲库快照（D7：导出给 scripts/verify-library-integrity.cjs 做离线完整性校验）
// ============================================================================

/**
 * 曲库快照：一次导出当前内存库的全部数据，供独立的 Node 校验脚本审计。
 * 纯数据（无 Map / 无函数），可直接序列化为 JSON。
 */
export interface LibrarySnapshot {
  /** 导出时间（ISO 字符串） */
  generatedAt: string
  /** 应用版本（取自 package.json 注入值，仅作溯源） */
  appVersion: string
  songs: Song[]
  artists: Artist[]
  albums: Album[]
}

/**
 * 导出曲库快照的输入载荷：渲染进程只提供数据，
 * generatedAt / appVersion 由主进程在写盘时补齐。
 */
export type LibrarySnapshotInput = Omit<LibrarySnapshot, 'generatedAt' | 'appVersion'>

// ============================================================================
// 歌词卡生成记录
// ============================================================================

/**
 * 歌词卡生成记录：每成功生成一张金句卡片落一条。
 *
 * 只存元数据，不存 PNG（1080×1080 数 MB）：记录保留重新绘制所需参数
 * （歌曲信息 / 金句 / 配色 / 背景效果），「歌词卡」页按需重新渲染预览。
 */
export interface LyricCardRecord {
  id: string
  /** 生成时的歌曲 id（歌曲可能已被移出曲库，仅作关联线索） */
  songId?: string
  title: string
  artist: string
  album?: string
  /** 选中的金句行（不含时间戳，每行一句） */
  quoteLines: string[]
  /** 金句分析结论（无分析结果时为随机兜底说明） */
  analysis: string
  /** 是否走了随机兜底 */
  random: boolean
  /** 卡片背景可视化效果（FxMode）；缺省 = 纯渐变背景 */
  fxMode?: string
  /** 卡片比例（1:1 / 9:16 / 3:4 / 4:3 / 16:9；缺省 = 1:1） */
  size?: string
  /** 是否为动图卡记录 */
  animated?: boolean
  /** 卡片类型（静态 PNG / 动图 GIF / 实况图 / 短视频）；旧记录缺省时按 animated 推断 */
  kind?: 'static' | 'animated' | 'live' | 'video'
  /** 生成时的强调色（十六进制） */
  accent: string
  /** 生成时解析后的主题（dark / light），保证重绘与生成时一致 */
  theme: string
  createdAt: number
}

// ============================================================================
// 播放状态
// ============================================================================

/**
 * 播放模式。
 *
 * 类型与运行期清单同源：原先这个字面量联合在 types/base、types/models、
 * UnifiedPlayerBar、ExpandedParts 各写了一份，增删模式时极易漏改。
 */
export const PLAY_MODES = ['sequential', 'single', 'loop', 'shuffle'] as const

export type PlayMode = (typeof PLAY_MODES)[number]

/**
 * 运行期类型守卫。localStorage 持久化是唯一能绕过类型系统的入口：
 * 残留的非法值会让 playNext 静默落进 default 分支（按顺序播放），
 * 而 UI 侧 MODE_CONFIG 查不到该键、显示不出模式名。
 */
export function isPlayMode(value: unknown): value is PlayMode {
  return typeof value === 'string' && (PLAY_MODES as readonly string[]).includes(value)
}

export interface PlayingState {
  isPlaying: boolean
  currentTime: number
  duration: number
  volume: number
  isMuted: boolean
  currentSong: Song | null
}

// ============================================================================
// EQ 相关
// ============================================================================

export type EQPreset =
  | 'default'
  | 'bass'
  | 'treble'
  | 'rock'
  | 'pop'
  | 'classical'
  | 'jazz'
  | 'vocal'

export interface EQBand {
  frequency: number
  gain: number
}

// ============================================================================
// 历史记录
// ============================================================================

export interface HistoryEntry {
  song: Song
  playedAt: number
  duration: number
}

// ============================================================================
// 每日听歌日记（首页）
// ============================================================================

/** 当日去重歌曲快照（避免整首 Song 随日记持久化膨胀，仅保留展示所需字段） */
export interface DiarySongRef {
  path: string
  title: string
  artist: string
  album: string
  duration: number
  /** 封面路径（嵌入日记时从曲库快照，供卡片展示） */
  cover?: string
  /** 当日该歌曲播放次数（旧数据无此字段，按 1 兜底） */
  playCount?: number
  /** 该歌曲当日最后一次播放时间戳（旧数据无此字段，回退日记录的 lastPlayedAt） */
  lastPlayedAt?: number
}

/** 每日自动听歌记录（按本地日期聚合） */
export interface DailyDiaryEntry {
  /** 本地日期键 YYYY-MM-DD */
  date: string
  /** 当日播放次数 */
  playCount: number
  /** 当日累计真实收听秒数（歌曲结束时累加，未听完不计） */
  totalListenSeconds: number
  /** 当日听过的歌曲（去重，按 path） */
  songs: DiarySongRef[]
  /** 最近一次播放时间戳 */
  lastPlayedAt: number
}

/** 手动创建/编辑的听歌日记（含旧版纯文字灵感帖） */
export interface DiaryPost {
  id: string
  /** 本地日期键 YYYY-MM-DD */
  date: string
  /** 日记标题（旧灵感帖无标题，展示时回落为「灵感」） */
  title?: string
  content: string
  /** 可选心情标签 */
  mood?: string
  /** 插入的图片（压缩后的 image/jpeg dataURL） */
  images?: string[]
  /** 从曲库搜索并嵌入的歌曲快照（按 path 去重） */
  songs?: DiarySongRef[]
  createdAt: number
  /** 最近一次编辑时间（仅编辑后写入） */
  updatedAt?: number
}

// ============================================================================
// 音乐日历事件日志
// ============================================================================

/** 日历事件类型 */
export type CalendarEventKind =
  | 'song_play'      // 听歌记录（自动）
  | 'diary_publish'  // 日记发布
  | 'settings_change'// 设置修改
  | 'other'

/** 单条日历事件（自动记录，用户无感） */
export interface CalendarEvent {
  /** 本地日期键 YYYY-MM-DD */
  date: string
  /** 事件类型 */
  kind: CalendarEventKind
  /** 简短描述（展示用，≤60字） */
  label: string
  /** 事件发生时间戳 */
  at: number
}
