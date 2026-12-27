/**
 * 发行信息关联媒体落盘（主进程白名单下载 / 歌词保存）
 *
 * 严格边界：
 * - 封面只允许从 Cover Art Archive 的 release 封面端点下载，且最终重定向主机
 *   必须仍属于 coverartarchive.org / archive.org（防 SSRF 与重定向逃逸）；
 * - 下载大小 ≤10MB、Content-Type 必须在图片白名单内，落盘到 userData/covers；
 * - 歌词写到歌曲同目录 .lrc，路径必须经 isPathInAllowedRoot 校验，
 *   且已有 .lrc 时跳过、绝不覆盖用户歌词；
 * - 永不抛出：所有失败归一为 null，由 UI 展示提示。
 */

import { app, net } from 'electron'
import { existsSync } from 'node:fs'
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, relative } from 'node:path'
import { isPathInAllowedRoot } from './path-auth'

const COVER_ART_HOSTS = new Set(['coverartarchive.org', 'archive.org'])
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const COVER_ART_URL_RE = new RegExp(
  `^https://coverartarchive\\.org/release/${UUID}/(?:front|back)(?:-(?:250|500|1200))?$`,
  'i',
)
const MAX_COVER_BYTES = 10 * 1024 * 1024
const MAX_LYRIC_BYTES = 512 * 1024
const TIMEOUT_MS = 10000
const SONG_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/
const REPO_URL = 'https://github.com/Cyanflame123Git123Hub/qingyan-music-player'

const CONTENT_TYPE_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/bmp': '.bmp',
  'image/avif': '.avif',
}

export function isAllowedCoverArtUrl(raw: string): boolean {
  return typeof raw === 'string' && COVER_ART_URL_RE.test(raw.trim())
}

export interface CoverFetchResponse {
  ok: boolean
  status: number
  url?: string
  headers?: { get: (name: string) => string | null }
  arrayBuffer: () => Promise<ArrayBuffer>
}

export interface CoverDownloadDeps {
  fetchImpl?: (url: string, init: { signal: AbortSignal; headers: Record<string, string> }) => Promise<CoverFetchResponse>
  now?: () => number
  coversDir?: string
  userAgent?: string
}

/** 白名单取图：校验重定向主机、图片类型与体积，返回原始字节；失败返回 null */
export async function fetchAllowedCoverImage(
  url: string,
  deps: CoverDownloadDeps = {},
): Promise<{ buf: Buffer; ext: string; contentType: string } | null> {
  if (!isAllowedCoverArtUrl(url)) return null
  const fetchImpl = deps.fetchImpl
    ?? ((input: string, init: { signal: AbortSignal; headers: Record<string, string> }) =>
      net.fetch(input, init) as unknown as Promise<CoverFetchResponse>)
  const userAgent = deps.userAgent
    ?? `QingyanMusicPlayer/${app.getVersion()} ( ${REPO_URL} )`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const response = await fetchImpl(url.trim(), {
      signal: controller.signal,
      headers: { Accept: 'image/*', 'User-Agent': userAgent },
    })
    if (!response.ok) return null
    // 校验最终重定向主机：防止 307 跳转到内网或非白名单站点
    let finalHost: string
    try {
      const final = new URL(response.url ?? url)
      if (final.protocol !== 'https:') return null
      finalHost = final.hostname.toLowerCase()
    } catch {
      return null
    }
    if (!COVER_ART_HOSTS.has(finalHost)) return null
    const contentType = (response.headers?.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    const ext = CONTENT_TYPE_EXT[contentType]
    if (!ext) return null
    const declaredSize = Number(response.headers?.get('content-length'))
    if (Number.isFinite(declaredSize) && declaredSize > MAX_COVER_BYTES) return null
    const buf = Buffer.from(await response.arrayBuffer())
    if (buf.length === 0 || buf.length > MAX_COVER_BYTES) return null
    return { buf, ext, contentType }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** 内存预览：取回封面并编码为 data URL，不落盘、不放宽渲染层 CSP */
export async function fetchCoverPreviewDataUrl(
  url: string,
  deps: CoverDownloadDeps = {},
): Promise<string | null> {
  const image = await fetchAllowedCoverImage(url, deps)
  if (!image) return null
  return `data:${image.contentType};base64,${image.buf.toString('base64')}`
}

/** 下载 Cover Art Archive 封面到 userData/covers，返回落盘绝对路径；失败返回 null */
export async function downloadCoverArt(
  url: string,
  songId: string,
  deps: CoverDownloadDeps = {},
): Promise<string | null> {
  if (!SONG_ID_RE.test(songId)) return null
  const image = await fetchAllowedCoverImage(url, deps)
  if (!image) return null
  const coversDir = deps.coversDir ?? join(app.getPath('userData'), 'covers')
  const now = deps.now ?? (() => Date.now())
  let dest: string | null = null
  try {
    await mkdir(coversDir, { recursive: true })
    dest = join(coversDir, `${songId}-online-${now().toString(36)}${image.ext}`)
    const rel = relative(coversDir, dest)
    if (rel === '' || rel.startsWith('..') || rel.includes('/') || rel.includes('\\')) return null
    await writeFile(dest, image.buf)
    return dest
  } catch {
    if (dest) await unlink(dest).catch(() => undefined)
    return null
  }
}

export interface SaveFetchedLyricResult {
  path: string
  skipped: boolean
}

/** 将建议歌词写入歌曲同目录 .lrc；已有歌词文件时跳过，绝不覆盖 */
export async function saveFetchedLyric(
  songPath: string,
  text: string,
): Promise<SaveFetchedLyricResult | null> {
  if (typeof songPath !== 'string' || !songPath || typeof text !== 'string') return null
  if (!isPathInAllowedRoot(songPath)) return null
  const normalized = text.replace(/\r?\n/g, '\r\n')
  if (Buffer.byteLength(normalized, 'utf8') > MAX_LYRIC_BYTES) return null
  const target = join(dirname(songPath), `${basename(songPath, extname(songPath))}.lrc`)
  if (!isPathInAllowedRoot(target)) return null
  if (existsSync(target)) return { path: target, skipped: true }
  try {
    await writeFile(target, normalized, 'utf-8')
    return { path: target, skipped: false }
  } catch {
    return null
  }
}
