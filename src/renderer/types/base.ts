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

// ============================================================================
// 版权记录 / 签约合同（歌曲信息联动，内嵌到 Song）
// ============================================================================

/** 版权证明类型：证书文件（主进程复制到 appData）/ 在线链接 / 纯文本声明 */
export type CopyrightEvidenceType = 'certificate' | 'link' | 'text'

/** 版权记录：一首歌可在多机构登记（如音著协 + 独立声明），1 证书 = 1 歌 */
export interface CopyrightRecord {
  id: string
  /** 管理机构：'mcsc'（中国音著协）| 'gema' | 'ascap' | 自由文本 */
  organization: string
  /** 机构编号 / 作品登记号（自由文本，音著协无统一标准格式） */
  registrationNo?: string
  evidenceType: CopyrightEvidenceType
  /** 证书文件绝对路径（evidenceType=certificate 时，主进程复制到 appData） */
  evidencePath?: string
  /** 在线链接（evidenceType=link 时） */
  evidenceUrl?: string
  /** 纯文本版权声明（evidenceType=text 时；可从 ID3 TCOP 标签回填） */
  evidenceText?: string
  /** 登记 / 生效日期（epoch ms） */
  effectiveDate?: number
  /** 备注 */
  note?: string
  createdAt: number
}

/** 签约合同：与某平台的签约记录（独占/非独占），内嵌到 Song */
export interface LicensingContract {
  id: string
  /** 平台 / 合作方名称 */
  platform: string
  /** 签约起始日期（epoch ms） */
  startDate: number
  /** 到期日期（epoch ms）；空 = 长期有效 / 未约定 */
  endDate?: number
  /** 是否自动续约 */
  autoRenew: boolean
  /** 合同编号 / 参考号 */
  contractNo?: string
  /** 合同文件路径（证书 / PDF / 截图） */
  fileRef?: string
  /** 备注 */
  note?: string
  createdAt: number
  updatedAt?: number
}

/** 签约状态（纯函数派生，供 UI 着色与到期提醒） */
export type ContractStatus = 'active' | 'expiring' | 'expired' | 'perpetual'

/**
 * 签约状态派生：endDate 为空=perpetual；now 晚于到期日当日 24:00=expired；距到期日结束 ≤ 阈值=expiring；否则=active。
 * 到期日按本地自然日的**结束时刻**（23:59:59.999）判定：日期选择器存的是当日零点，
 * 直接比较会在到期日当天 00:00 就判过期（少算一天）；统一取自然日结束也兼容历史零点数据。
 */
export function deriveContractStatus(
  contract: Pick<LicensingContract, 'endDate' | 'autoRenew'>,
  now: number,
  thresholdDays: number,
): ContractStatus {
  if (contract.endDate === undefined || contract.endDate <= 0) return 'perpetual'
  const endOfDay = new Date(contract.endDate)
  endOfDay.setHours(23, 59, 59, 999)
  const endMs = endOfDay.getTime()
  if (now > endMs) return 'expired'
  const thresholdMs = thresholdDays * 86400_000
  if (endMs - now <= thresholdMs) return 'expiring'
  return 'active'
}

// ============================================================================
// 侵权取证记录（C-1：库外侵权证据管理，判定权在用户/法律，软件不自动判定）
// ============================================================================

/** 处理状态：待处理 / 已提交平台或法务 / 已解决 */
export type InfringementStatus = 'pending' | 'filed' | 'resolved'

/**
 * 侵权取证记录：一条 = 一处外部侵权证据（用户手动登记，软件只做证据整理）。
 * 挂在歌曲上（songId 外键）；删歌时记录随歌曲生命周期级联回收，
 * 证据附件文件存 userData/attachments/{songId}/infringement/（由 attachment:cascade-remove 整体移除）。
 */
export interface InfringementReport {
  id: string
  /** 关联歌曲 ID（歌曲是唯一核心实体，证据挂在歌曲上） */
  songId: string
  /** 外部平台 / 来源（自由文本，如「某短视频平台」） */
  platform: string
  /** 侵权证据链接（用户手填） */
  sourceUrl: string
  /** 用户备注（侵权情形描述） */
  note: string
  /** 证据附件绝对路径（截图 / PDF；存 attachments/{songId}/infringement/，未上传时缺省） */
  attachmentPath?: string
  /** 处理状态 */
  status: InfringementStatus
  createdAt: number
  updatedAt: number
  /** 数据版本号（并发控制）：每次写入 +1 */
  version: number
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
  /** 版权记录（结构化版权管理：管理机构 + 登记号 + 证明（证书文件/链接/文本）；1 证书 = 1 歌，可选，旧数据无此字段） */
  copyrightRecords?: CopyrightRecord[]
  /** 签约合同（平台 + 起止 + 自动续约 + 合同编号；可选，旧数据无此字段；到期提醒由 deriveContractStatus 派生） */
  licensingContracts?: LicensingContract[]
  /** 封面图片绝对路径（由主进程复制到 appData 目录后写入） */
  cover?: string
  /** 检索键：小写拼接 `${title} ${artist} ${album}`，M3 用于 where 前缀搜索（IndexedDB 复合索引） */
  searchKey?: string
  /** A3 文件指纹：最后修改时间（mtimeMs 浮点毫秒），扫描时比对判定文件是否被修改 */
  fileMtime?: number
  /** A3 文件指纹：文件字节大小，与 fileMtime 联合判定文件是否被修改 */
  fileSize?: number
  /** CUE 分轨：来源 .cue 文件绝对路径（存在即表示这是虚拟曲目） */
  cuePath?: string
  /** CUE 分轨：相对整张镜像的起始秒 */
  cueStartSec?: number
  /** CUE 分轨：结束秒；0 表示未知（播到音频文件尾） */
  cueEndSec?: number
  /** CUE 分轨：曲目序号（TRACK 编号） */
  cueTrackNo?: number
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
  /** 生成时的歌曲封面路径/URL（用于重绘封面背景底图；缺省 = 旧记录无封面） */
  cover?: string
  /** 是否用歌曲封面作背景底图（可与 fxMode 叠加） */
  coverAsBg?: boolean
  /** 可视化叠加在封面上的强度（0.15–1，缺省 0.5） */
  fxBlend?: number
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
