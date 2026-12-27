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
 * - 对 429 / 5xx 等瞬时故障按预约间隔重试，避免一次 503 就直接放弃发行日期；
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

/** 按主机分别预约发送时刻：MusicBrainz 限流 1 req/s，其他来源互不拖慢 */
const lastRequestByHost = new Map<string, number>()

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

/** 候选发行版本打分：正式专辑 + 专辑名匹配 + 完整日期优先，同分取最早发行（原始版优先于再版/合辑） */
function releaseScore(release: unknown, album: string): number {
  const r = release as {
    date?: unknown
    status?: unknown
    title?: unknown
    'release-group'?: { 'primary-type'?: unknown }
  }
  if (dateFromRelease(r) === undefined) return -1
  let score = 0
  if (r.status === 'Official') score += 100
  if (r['release-group']?.['primary-type'] === 'Album') score += 40
  if (album && typeof r.title === 'string' && r.title.trim().toLowerCase() === album.toLowerCase()) score += 60
  const raw = String(r.date ?? '')
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) score += 10
  else if (/^\d{4}-\d{2}/.test(raw)) score += 5
  return score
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
    const host = new URL(url).hostname.toLowerCase()
    const current = now()
    const scheduledAt = Math.max(current, (lastRequestByHost.get(host) ?? 0) + minIntervalMs)
    lastRequestByHost.set(host, scheduledAt)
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

  /** 429 遵守 Retry-After（≤30s），502/503/504 与网络超时按预约间隔重试，避免瞬时故障直接丢日期 */
  const requestJson = async (url: string, retries = 2): Promise<unknown | null> => {
    for (let attempt = 0; ; attempt++) {
      const res = await requestOnce(url)
      if (!res) {
        if (attempt < Math.min(1, retries)) continue
        return null
      }
      if (res.ok) return res.body
      if (res.status === 429) {
        const retryAfter = Number(res.headers?.get('retry-after'))
        if (attempt < retries && Number.isFinite(retryAfter) && retryAfter > 0 && retryAfter <= 30) {
          await sleep(Math.ceil(retryAfter * 1000))
          continue
        }
        return null
      }
      if ((res.status === 502 || res.status === 503 || res.status === 504) && attempt < retries) continue
      return null
    }
  }

  const suggestion: ReleaseMetadataSuggestion = { ...base }
  const album = sanitizeQueryTerm(query.album ?? '')
  const duration = typeof query.duration === 'number' && Number.isFinite(query.duration) && query.duration > 0
    ? Math.round(query.duration)
    : undefined
  let mbidQueryFailed = false
  /** 上游公开接口是否发生网络 / 限流 / 服务不可用故障（与「查无匹配」区分） */
  let upstreamUnavailable = false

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
        upstreamUnavailable = true
      } else if (mbid.entity === 'release') {
        suggestion.releaseDate = dateFromRelease(payload)
        suggestion.releaseCompany = labelNameFromRelease(payload)
        suggestion.coverUrl = coverArtUrlForRelease(mbid.mbid)
        suggestion.source = 'musicbrainz'
      } else {
        releaseList = Array.isArray(payload.releases) ? payload.releases : []
      }
    }
    // 精确查询无日期时，放宽为专辑 / 自由词组再查一次（最多两次搜索，避免无限放大请求）
    const searchTerms = [
      [
        title ? `recording:"${title}"` : '',
        artist ? `artist:"${artist}"` : '',
      ].filter(Boolean).join(' AND '),
      album && artist ? `release:"${album}" AND artist:"${artist}"` : [title, artist].filter(Boolean).join(' '),
    ].filter(Boolean).slice(0, 2)
    for (const terms of searchTerms) {
      if (suggestion.releaseDate !== undefined || releaseList.some((r) => dateFromRelease(r) !== undefined)) break
      const url = `${MUSICBRAINZ_API}recording?query=${encodeURIComponent(terms)}&fmt=json&limit=3`
      const payload = await requestJson(url) as { recordings?: Array<{ releases?: unknown[] }> } | null
      if (!payload) {
        upstreamUnavailable = true
        continue
      }
      const found = payload.recordings?.flatMap((r) => r.releases ?? []) ?? []
      if (found.length > 0) releaseList = found
    }
    // 取第一个有发行日期的 release；再补一次 labels 查询获取厂牌
    const candidates = releaseList.filter((r) => r && typeof r === 'object')
    const chosen = [...candidates].sort((a, b) =>
      releaseScore(b, album) - releaseScore(a, album)
      || (dateFromRelease(a) ?? Number.MAX_SAFE_INTEGER) - (dateFromRelease(b) ?? Number.MAX_SAFE_INTEGER),
    )[0]
    if (chosen) {
      const releaseId = (chosen as { id?: unknown }).id
      suggestion.coverUrl = coverArtUrlForRelease(releaseId)
      suggestion.releaseDate = dateFromRelease(chosen)
      suggestion.releaseCompany = labelNameFromRelease(chosen)
      if (!suggestion.releaseCompany && MBID_RE.test(String(releaseId ?? ''))) {
        const detail = await requestJson(`${MUSICBRAINZ_API}release/${releaseId}?inc=labels&fmt=json`)
        if (!detail) upstreamUnavailable = true
        suggestion.releaseDate ??= dateFromRelease(detail)
        suggestion.releaseCompany = labelNameFromRelease(detail)
      }
      if (suggestion.releaseDate !== undefined || suggestion.releaseCompany || suggestion.coverUrl) {
        suggestion.source = 'musicbrainz'
      }
    }
  } catch {
    upstreamUnavailable = true
  }

  // 2) iTunes Search API 兜底：只取发行日期，绝不使用 artworkUrl100（Apple 条款仅允许推广商店内容）
  if (suggestion.releaseDate === undefined) {
    try {
      const terms = [
        [artist, title].filter(Boolean).join(' '),
        title,
        [artist, album].filter(Boolean).join(' '),
      ].filter((t, i, arr) => t && arr.indexOf(t) === i).slice(0, 2)
      for (const term of terms) {
        const payload = await requestJson(`${ITUNES_API}?term=${encodeURIComponent(term)}&entity=song&limit=5`) as {
          results?: Array<{ releaseDate?: unknown; trackName?: unknown; artistName?: unknown }>
        } | null
        if (!payload) {
          upstreamUnavailable = true
          continue
        }
        // 只接受歌名/艺术家与当前歌曲吻合的结果，避免同歌手其他专辑的发行日期被误用
        const releaseDate = payload.results
          ?.filter((r) => {
            const track = typeof r.trackName === 'string' ? r.trackName.toLowerCase() : ''
            const artistResult = typeof r.artistName === 'string' ? r.artistName.toLowerCase() : ''
            const titleOk = !title || !track || track.includes(title.toLowerCase()) || title.toLowerCase().includes(track)
            const artistOk = !artist || !artistResult || artistResult.includes(artist.toLowerCase()) || artist.toLowerCase().includes(artistResult)
            return titleOk && artistOk
          })
          .map((r) => parseReleaseDateTag(r.releaseDate))
          .find((d) => d !== undefined)
        if (releaseDate !== undefined) {
          suggestion.releaseDate = releaseDate
          if (suggestion.source === 'none') suggestion.source = 'itunes'
          break
        }
      }
    } catch {
      upstreamUnavailable = true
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
  } else if (suggestion.releaseDate === undefined && upstreamUnavailable) {
    suggestion.message = '公开元数据服务暂时不可用，请稍后重试或手动填写发行日期'
  } else if (suggestion.releaseDate === undefined && !suggestion.lyrics) {
    suggestion.message = '未查询到匹配的发行日期，可手动填写'
  }
  return suggestion
}
