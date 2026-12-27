/**
 * 发行日期 / 发行公司手动获取（主进程只读查询）
 *
 * 严格约束：
 * - 只在用户主动点击「获取发行信息」时调用，扫描与启动阶段永不触发；
 * - 仅向公开、免密钥的 MusicBrainz WS/2、iTunes Search API（仅发行日期兜底）、
 *   Cover Art Archive（仅拼封面 URL，由下载 IPC 校验白名单）与 LRCLIB（仅歌词）发起 https 请求；
 *   其他平台链接只做本地域名识别，绝不把用户链接回发给第三方；
 * - 不使用 iTunes 封面（Apple 条款限定仅用于推广商店内容），不解析平台网页，不后台批量拉取；
 * - 遵守 MusicBrainz 1 req/s 限流、LRCLIB 429 Retry-After 与 meaningful User-Agent 要求；
 * - 永不抛出：异常 / 超时 / 响应畸形都归一为可展示的提示文案。
 */

import { net } from 'electron'
import { matchesHostSuffix, parseReleaseDateTag, platformNameFromUrl } from '../shared/releasePlatform'
import type { ReleaseMetadataQuery, ReleaseMetadataSuggestion } from '../renderer/types/api'

const MUSICBRAINZ_API = 'https://musicbrainz.org/ws/2/'
const COVER_ART_ARCHIVE = 'https://coverartarchive.org/release/'
const ITUNES_API = 'https://itunes.apple.com/search'
const LRCLIB_API = 'https://lrclib.net/api'
const REPO_URL = 'https://github.com/Cyanflame123Git123Hub/qingyan-music-player'
const TIMEOUT_MS = 8000
/** MusicBrainz 官方要求每源 ≤1 请求/秒，留 100ms 余量 */
const MIN_INTERVAL_MS = 1100
/** 与 lyric:write 同口径：歌词正文上限 512KB */
const MAX_LYRIC_BYTES = 512 * 1024
const MBID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type FetchLike = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal },
) => Promise<{
  ok: boolean
  status: number
  headers?: { get: (name: string) => string | null }
  json: () => Promise<unknown>
}>

export type { ReleaseMetadataQuery, ReleaseMetadataSuggestion }

export interface ReleaseMetadataDeps {
  fetchImpl?: FetchLike
  now?: () => number
  minIntervalMs?: number
  timeoutMs?: number
  /** 应用版本，用于构造合规 User-Agent */
  appVersion?: string
}

let lastRequestAt = 0

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function sanitizeQueryTerm(value: string): string {
  return value.replace(/["\\()]/g, ' ').trim().slice(0, 120)
}

/** 从 musicbrainz.org 链接里提取 recording / release 的 MBID（仅白名单域名） */
function extractMusicBrainzMbid(url: string | undefined): { entity: 'recording' | 'release'; mbid: string } | null {
  if (!url) return null
  let parsed: URL
  try { parsed = new URL(url) } catch { return null }
  if (parsed.protocol !== 'https:' || !matchesHostSuffix(parsed.hostname.toLowerCase(), 'musicbrainz.org')) return null
  const m = /(?:^\/|\/)(recording|release)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(parsed.pathname)
  if (!m) return null
  return { entity: m[1].toLowerCase() as 'recording' | 'release', mbid: m[2] }
}

function labelNameFromRelease(release: unknown): string | undefined {
  if (!release || typeof release !== 'object') return undefined
  const info = (release as Record<string, unknown>)['label-info']
  if (!Array.isArray(info)) return undefined
  for (const item of info) {
    const name = (item as { label?: { name?: unknown } })?.label?.name
    if (typeof name === 'string') {
      const trimmed = name.trim()
      if (trimmed && trimmed.toLowerCase() !== '[unknown]') return trimmed
    }
  }
  return undefined
}

function dateFromRelease(release: unknown): number | undefined {
  if (!release || typeof release !== 'object') return undefined
  return parseReleaseDateTag((release as { date?: unknown }).date)
}

/** 仅由合法 MusicBrainz release MBID 拼 Cover Art Archive 封面地址（下载阶段另行白名单校验） */
function coverArtUrlForRelease(releaseId: unknown): string | undefined {
  return typeof releaseId === 'string' && MBID_RE.test(releaseId)
    ? `${COVER_ART_ARCHIVE}${releaseId}/front-500`
    : undefined
}

function lyricsFromLrclibPayload(payload: unknown): { synced?: string; plain?: string } | undefined {
  if (!payload || typeof payload !== 'object') return undefined
  const rec = payload as { syncedLyrics?: unknown; plainLyrics?: unknown }
  const synced = typeof rec.syncedLyrics === 'string' && rec.syncedLyrics.trim() ? rec.syncedLyrics.trim() : undefined
  const plain = typeof rec.plainLyrics === 'string' && rec.plainLyrics.trim() ? rec.plainLyrics.trim() : undefined
  const chosen = synced ?? plain
  if (!chosen || Buffer.byteLength(chosen, 'utf8') > MAX_LYRIC_BYTES) return undefined
  return { synced, plain }
}

/** LRCLIB 歌词查询：四参齐全走 /api/get，否则走 /api/search；同步 LRC 优先 */
async function fetchLrclibLyrics(
  query: { title: string; artist: string; album: string; duration?: number },
  requestJson: (url: string) => Promise<unknown | null>,
): Promise<{ synced?: string; plain?: string } | undefined> {
  const { title, artist, album, duration } = query
  const fullParams = title && artist && album && duration !== undefined && duration >= 1 && duration <= 36000
  let payload: unknown = null
  if (fullParams) {
    const params = new URLSearchParams({
      track_name: title,
      artist_name: artist,
      album_name: album,
      duration: String(duration),
    })
    payload = await requestJson(`${LRCLIB_API}/get?${params.toString()}`)
  }
  if (lyricsFromLrclibPayload(payload)) return lyricsFromLrclibPayload(payload)
  if (fullParams) return undefined
  const q = [title, artist, album].filter(Boolean).join(' ')
  if (!q) return undefined
  payload = await requestJson(`${LRCLIB_API}/search?q=${encodeURIComponent(q)}&limit=5`)
  if (Array.isArray(payload)) {
    for (const item of payload) {
      const lyrics = lyricsFromLrclibPayload(item)
      if (lyrics) return lyrics
    }
  }
  return undefined
}

/**
 * 手动获取发行信息建议值。
 * 输入为空（无歌名且无艺术家）时不发请求，直接返回本地平台名识别结果。
 */
export async function fetchReleaseMetadata(
  query: ReleaseMetadataQuery,
  deps: ReleaseMetadataDeps = {},
): Promise<ReleaseMetadataSuggestion> {
  const platformName = platformNameFromUrl(query.url ?? '') ?? undefined
  const title = sanitizeQueryTerm(query.title ?? '')
  const artist = sanitizeQueryTerm(query.artist ?? '')
  const base: ReleaseMetadataSuggestion = { platformName, source: 'none' }
  if (!title && !artist && !extractMusicBrainzMbid(query.url)) {
    return { ...base, message: '请先填写歌名或艺术家，或提供 MusicBrainz 链接' }
  }

  const fetchImpl: FetchLike = deps.fetchImpl
    ?? ((url, init) => net.fetch(url, init) as unknown as ReturnType<FetchLike>)
  const now = deps.now ?? (() => Date.now())
  const minIntervalMs = Math.max(0, deps.minIntervalMs ?? MIN_INTERVAL_MS)
  const timeoutMs = deps.timeoutMs ?? TIMEOUT_MS
  const userAgent = `QingyanMusicPlayer/${deps.appVersion || 'unknown'} ( ${REPO_URL} )`

  /** 限流 + 超时单次请求（不抛出，失败统一返回 null）；先预约发送时刻，避免并发请求同时放行 */
  const requestOnce = async (url: string): Promise<{
    ok: boolean
    status: number
    headers?: { get: (name: string) => string | null }
    body: unknown
  } | null> => {
    const current = now()
    const scheduledAt = Math.max(current, lastRequestAt + minIntervalMs)
    lastRequestAt = scheduledAt
    const waitMs = scheduledAt - current
    if (waitMs > 0) await sleep(waitMs)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetchImpl(url, {
        headers: { Accept: 'application/json', 'User-Agent': userAgent },
        signal: controller.signal,
      })
      const body = response.ok ? await response.json() : null
      return { ok: response.ok, status: response.status, headers: response.headers, body }
    } catch {
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  /** 429 时遵守 Retry-After（限 30s 内、最多重试一次），其余失败归一为 null */
  const requestJson = async (url: string, retries = 1): Promise<unknown | null> => {
    const res = await requestOnce(url)
    if (!res) return null
    if (res.status === 429 && retries > 0) {
      const retryAfter = Number(res.headers?.get('retry-after'))
      if (Number.isFinite(retryAfter) && retryAfter > 0 && retryAfter <= 30) {
        await sleep(Math.ceil(retryAfter * 1000))
        return requestJson(url, retries - 1)
      }
    }
    return res.ok ? res.body : null
  }

  const suggestion: ReleaseMetadataSuggestion = { ...base }
  const album = sanitizeQueryTerm(query.album ?? '')
  const duration = typeof query.duration === 'number' && Number.isFinite(query.duration) && query.duration > 0
    ? Math.round(query.duration)
    : undefined
  let mbidQueryFailed = false

  // 1) MusicBrainz：mbid 直查优先，否则按歌名 + 艺术家搜索；release MBID 同时给出 CAA 封面地址
  try {
    const mbid = extractMusicBrainzMbid(query.url)
    let releaseList: unknown[] = []
    if (mbid) {
      const endpoint = mbid.entity === 'release'
        ? `${MUSICBRAINZ_API}release/${mbid.mbid}?inc=labels&fmt=json`
        : `${MUSICBRAINZ_API}recording/${mbid.mbid}?inc=releases&fmt=json`
      const payload = await requestJson(endpoint) as { releases?: unknown[]; 'label-info'?: unknown; date?: unknown } | null
      if (!payload) {
        mbidQueryFailed = true
      } else if (mbid.entity === 'release') {
        suggestion.releaseDate = dateFromRelease(payload)
        suggestion.releaseCompany = labelNameFromRelease(payload)
        suggestion.coverUrl = coverArtUrlForRelease(mbid.mbid)
        suggestion.source = 'musicbrainz'
      } else {
        releaseList = Array.isArray(payload.releases) ? payload.releases : []
      }
    }
    if (releaseList.length === 0) {
      const terms = [
        title ? `recording:"${title}"` : '',
        artist ? `artist:"${artist}"` : '',
      ].filter(Boolean).join(' AND ')
      if (terms) {
        const url = `${MUSICBRAINZ_API}recording?query=${encodeURIComponent(terms)}&fmt=json&limit=3`
        const payload = await requestJson(url) as { recordings?: Array<{ releases?: unknown[] }> } | null
        releaseList = payload?.recordings?.flatMap((r) => r.releases ?? []) ?? []
      }
    }
    // 取第一个有发行日期的 release；再补一次 labels 查询获取厂牌
    const candidates = releaseList.filter((r) => r && typeof r === 'object')
    const chosen = candidates.find((r) => dateFromRelease(r) !== undefined) ?? candidates[0]
    if (chosen) {
      const releaseId = (chosen as { id?: unknown }).id
      suggestion.coverUrl = coverArtUrlForRelease(releaseId)
      suggestion.releaseDate = dateFromRelease(chosen)
      suggestion.releaseCompany = labelNameFromRelease(chosen)
      if (!suggestion.releaseCompany && MBID_RE.test(String(releaseId ?? ''))) {
        const detail = await requestJson(`${MUSICBRAINZ_API}release/${releaseId}?inc=labels&fmt=json`)
        suggestion.releaseDate ??= dateFromRelease(detail)
        suggestion.releaseCompany = labelNameFromRelease(detail)
      }
      if (suggestion.releaseDate !== undefined || suggestion.releaseCompany || suggestion.coverUrl) {
        suggestion.source = 'musicbrainz'
      }
    }
  } catch {
    // 归一为下方兜底
  }

  // 2) iTunes Search API 兜底：只取发行日期，绝不使用 artworkUrl100（Apple 条款仅允许推广商店内容）
  if (suggestion.releaseDate === undefined) {
    try {
      const term = [artist, title].filter(Boolean).join(' ')
      if (term) {
        const payload = await requestJson(`${ITUNES_API}?term=${encodeURIComponent(term)}&entity=song&limit=5`) as {
          results?: Array<{ releaseDate?: unknown }>
        } | null
        const releaseDate = payload?.results
          ?.map((r) => parseReleaseDateTag(r.releaseDate))
          .find((d) => d !== undefined)
        if (releaseDate !== undefined) {
          suggestion.releaseDate = releaseDate
          if (suggestion.source === 'none') suggestion.source = 'itunes'
        }
      }
    } catch {
      // 归一为失败提示
    }
  }

  // 3) LRCLIB：仅按歌名/艺术家/专辑/时长查询文本歌词（同步 LRC 优先，不上传用户音频）
  if (title) {
    try {
      suggestion.lyrics = await fetchLrclibLyrics({ title, artist, album, duration }, requestJson)
    } catch {
      // 歌词失败不影响发行信息与封面建议
    }
  }

  if (mbidQueryFailed && suggestion.source === 'none' && !suggestion.lyrics) {
    suggestion.message = 'MusicBrainz 查询失败，请稍后重试'
  } else if (suggestion.source === 'none' && !suggestion.lyrics) {
    suggestion.message = '未查询到匹配的发行信息，可手动填写'
  }
  return suggestion
}
