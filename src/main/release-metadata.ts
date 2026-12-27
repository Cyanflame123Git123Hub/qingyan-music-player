/**
 * 发行日期 / 发行公司手动获取（主进程只读查询）
 *
 * 严格约束：
 * - 只在用户主动点击「从链接获取」时调用，扫描与启动阶段永不触发；
 * - 仅向公开、免密钥的 MusicBrainz WS/2 与 iTunes Search API 发起 https 请求；
 *   其他平台链接只做本地域名识别，绝不把用户链接回发给第三方；
 * - 遵守 MusicBrainz 的 1 req/s 限流与 meaningful User-Agent 要求；
 * - 永不抛出：异常 / 超时 / 响应畸形都归一为可展示的提示文案。
 */

import { net } from 'electron'
import { matchesHostSuffix, parseReleaseDateTag, platformNameFromUrl } from '../shared/releasePlatform'
import type { ReleaseMetadataQuery, ReleaseMetadataSuggestion } from '../renderer/types/api'

const MUSICBRAINZ_API = 'https://musicbrainz.org/ws/2/'
const ITUNES_API = 'https://itunes.apple.com/search'
const REPO_URL = 'https://github.com/Cyanflame123Git123Hub/qingyan-music-player'
const TIMEOUT_MS = 8000
/** MusicBrainz 官方要求每源 ≤1 请求/秒，留 100ms 余量 */
const MIN_INTERVAL_MS = 1100

type FetchLike = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>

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

  /** 限流 + 超时请求（不抛出，失败统一返回 null）；先预约发送时刻，避免并发请求同时放行 */
  const requestJson = async (url: string): Promise<unknown | null> => {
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
      if (!response.ok) return null
      return await response.json()
    } catch {
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  const suggestion: ReleaseMetadataSuggestion = { ...base }

  // 1) MusicBrainz：mbid 直查优先，否则按歌名 + 艺术家搜索
  try {
    const mbid = extractMusicBrainzMbid(query.url)
    let releaseList: unknown[] = []
    if (mbid) {
      const endpoint = mbid.entity === 'release'
        ? `${MUSICBRAINZ_API}release/${mbid.mbid}?inc=labels&fmt=json`
        : `${MUSICBRAINZ_API}recording/${mbid.mbid}?inc=releases&fmt=json`
      const payload = await requestJson(endpoint) as { releases?: unknown[]; 'label-info'?: unknown; date?: unknown } | null
      if (!payload) return { ...suggestion, message: 'MusicBrainz 查询失败，请稍后重试' }
      if (mbid.entity === 'release') {
        suggestion.releaseDate = dateFromRelease(payload)
        suggestion.releaseCompany = labelNameFromRelease(payload)
      } else {
        releaseList = Array.isArray(payload.releases) ? payload.releases : []
      }
      if (releaseList.length === 0 && mbid.entity === 'release') {
        suggestion.source = 'musicbrainz'
        return suggestion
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
      suggestion.releaseDate = dateFromRelease(chosen)
      suggestion.releaseCompany = labelNameFromRelease(chosen)
      const releaseId = (chosen as { id?: unknown }).id
      if (!suggestion.releaseCompany && typeof releaseId === 'string' && /^[0-9a-f-]{36}$/i.test(releaseId)) {
        const detail = await requestJson(`${MUSICBRAINZ_API}release/${releaseId}?inc=labels&fmt=json`)
        suggestion.releaseDate ??= dateFromRelease(detail)
        suggestion.releaseCompany = labelNameFromRelease(detail)
      }
      if (suggestion.releaseDate !== undefined || suggestion.releaseCompany) {
        suggestion.source = 'musicbrainz'
        return suggestion
      }
    }
  } catch {
    // 归一为下方兜底
  }

  // 2) iTunes Search API 兜底：只取发行日期（该接口不提供发行公司）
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
        suggestion.source = 'itunes'
        return suggestion
      }
    }
  } catch {
    // 归一为失败提示
  }

  return { ...suggestion, message: '未查询到匹配的发行信息，可手动填写' }
}
