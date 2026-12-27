/**
 * 发行平台链接识别与发行日期解析（主进程 / 渲染层共享纯函数）
 *
 * - 仅依据链接域名做本地识别，不发起任何网络请求；
 * - 只补全合法的 http/https 链接与明确的平台名，不猜测未知站点，也不覆盖用户手填的平台名；
 * - 日期解析统一返回本地时区当日零点 epoch ms，与 `<input type="date">` 口径一致。
 */

/**
 * 平台域名规则：按 hostname 后缀匹配（避免把 music.163.com.evil.com 误判为网易云）
 * 国内六大平台为当前重点；海外与 MusicBrainz 规则仅保留兼容识别，不作为本期发行日期数据源。
 */
const PLATFORM_HOST_RULES: ReadonlyArray<{ suffix: string; name: string }> = [
  // 国内主要平台（本期范围）
  { suffix: 'music.163.com', name: '网易云音乐' },
  { suffix: 'y.qq.com', name: 'QQ音乐' },
  { suffix: 'kugou.com', name: '酷狗音乐' },
  { suffix: 'kuwo.cn', name: '酷我音乐' },
  { suffix: 'qishui.com', name: '汽水音乐' },
  { suffix: 'luna-web.douyin.com', name: '汽水音乐' },
  { suffix: 'music.douyin.com', name: '汽水音乐' },
  { suffix: 'novelfm.com', name: '番茄音乐' },
  // 兼容保留（本期不为其单独接入数据源）
  { suffix: 'musicbrainz.org', name: 'MusicBrainz' },
  { suffix: 'open.spotify.com', name: 'Spotify' },
  { suffix: 'music.apple.com', name: 'Apple Music' },
  { suffix: 'itunes.apple.com', name: 'Apple Music' },
  { suffix: 'music.youtube.com', name: 'YouTube Music' },
  { suffix: 'music.amazon.com', name: 'Amazon Music' },
  { suffix: 'bandcamp.com', name: 'Bandcamp' },
  { suffix: 'soundcloud.com', name: 'SoundCloud' },
  { suffix: 'deezer.com', name: 'Deezer' },
  { suffix: 'tidal.com', name: 'TIDAL' },
  { suffix: 'joox.com', name: 'JOOX' },
  { suffix: 'bilibili.com', name: '哔哩哔哩' },
]

/** 主机名是否为规则中平台的精确后缀（含子域，如 foo.bandcamp.com） */
export function matchesHostSuffix(hostname: string, suffix: string): boolean {
  return hostname === suffix || hostname.endsWith(`.${suffix}`)
}

/**
 * 规范化发行平台链接：
 * - 接受完整 http/https URL；
 * - 也接受形如 `music.163.com/song?id=...` 的裸域名，自动补 `https://`；
 * - 拒绝其他协议、含空格或无法解析的输入，返回 null。
 */
export function normalizePlatformUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed || /\s/.test(trimmed)) return null
  let candidate = trimmed
  if (!/^https?:\/\//i.test(candidate)) {
    // 只给「看起来像域名」的输入补协议，避免把「网易云音乐」这类平台名变成 URL
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(candidate)) return null
    candidate = `https://${candidate}`
  }
  try {
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (!parsed.hostname.includes('.')) return null
    return parsed.toString()
  } catch {
    return null
  }
}

/** 从发行平台链接识别平台名；无法识别返回 null（不猜测未知站点） */
export function platformNameFromUrl(raw: string): string | null {
  const normalized = normalizePlatformUrl(raw)
  if (!normalized) return null
  const host = new URL(normalized).hostname.toLowerCase()
  for (const rule of PLATFORM_HOST_RULES) {
    if (matchesHostSuffix(host, rule.suffix)) return rule.name
  }
  return null
}

export interface ReleasePlatformLike {
  name: string
  url?: string
}

/**
 * 填写 / 编辑平台链接时的联动：
 * - 链接规范化后回写（裸域名补 https://）；
 * - 仅当平台名为空时按域名自动填入，绝不覆盖用户手填的平台名。
 */
export function applyPlatformUrl<T extends ReleasePlatformLike>(platform: T, rawUrl: string): T {
  const normalized = normalizePlatformUrl(rawUrl)
  const guessed = platformNameFromUrl(rawUrl)
  return {
    ...platform,
    url: normalized ?? rawUrl,
    name: platform.name.trim() ? platform.name : (guessed ?? platform.name),
  }
}

/**
 * 解析音频标签 / 元数据中的发行日期字符串：
 * 支持 `YYYY-MM-DD`、`YYYY-MM`、`YYYY` 与 ISO 时间戳；
 * 只取合法年份区间（1900–2100），避免把乱填文本当成日期。
 */
export function parseReleaseDateTag(value: unknown): number | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined
  const raw = String(value).trim()
  if (!raw) return undefined
  const datePart = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?(?:[T\s].*)?$/.exec(raw)
  if (!datePart) return undefined
  const year = Number(datePart[1])
  const month = datePart[2] ? Number(datePart[2]) : 1
  const day = datePart[3] ? Number(datePart[3]) : 1
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return undefined
  const ms = Date.parse(`${datePart[1]}-${datePart[2] ?? '01'}-${datePart[3] ?? '01'}T00:00:00`)
  if (!Number.isFinite(ms)) return undefined
  if (datePart[3] && new Date(ms).getDate() !== day) return undefined
  return ms
}
