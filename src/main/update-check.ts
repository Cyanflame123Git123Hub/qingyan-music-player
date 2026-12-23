/**
 * 更新检查（只读）
 *
 * 仅当用户主动点击「检查更新」时由主进程请求 GitHub Releases API，
 * 读取最新正式版 tag 与当前构建版本比较；不下载、不安装、不做后台轮询。
 * 请求经 Electron net 模块发起，不经过渲染层（不受页面 CSP 限制）。
 */

import { net } from 'electron'
import type { UpdateCheckResult } from '../renderer/types/api'

/** 最新正式版 Release（GitHub 自动排除 draft / prerelease） */
export const RELEASES_API_URL =
  'https://api.github.com/repos/Cyanflame123Git123Hub/qingyan-music-player/releases/latest'
/** 兜底发布页（API 返回的 html_url 不合法时使用） */
export const RELEASES_PAGE_URL =
  'https://github.com/Cyanflame123Git123Hub/qingyan-music-player/releases'
/** 仅接受本仓库发布页 URL，避免信任响应里的任意外链 */
const RELEASE_URL_PREFIX = `${RELEASES_PAGE_URL}/`
/** 单次检查超时，避免断网时按钮长时间停留在「正在检查」 */
export const UPDATE_CHECK_TIMEOUT_MS = 8000

type FetchLike = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>

export interface UpdateCheckDeps {
  fetchImpl?: FetchLike
  timeoutMs?: number
}

/** 去掉前导 v / V、修剪空白与 build 元数据，便于宽松比较 */
export function normalizeVersion(raw: string): string {
  return raw.trim().replace(/^v/i, '').split('+')[0]
}

/**
 * 宽松语义化版本比较：返回 >0 表示 a 比 b 新。
 * 与 scripts/lib/version.cjs 保持同一约定：核心三段数值优先，预发布低于同核心稳定版，
 * 预发布标识逐段比较（纯数字按数值，数字低于字母）。
 */
export function compareVersions(a: string, b: string): number {
  const parse = (raw: string) => {
    const [core = '', ...preParts] = normalizeVersion(raw).split('-')
    const nums = core.split('.').map((part) => {
      const n = Number.parseInt(part, 10)
      return Number.isFinite(n) ? n : 0
    })
    const pre = preParts.join('-')
    return { nums, pre: pre ? pre.split('.') : [] }
  }
  const pa = parse(a)
  const pb = parse(b)
  const coreLen = Math.max(pa.nums.length, pb.nums.length, 3)
  for (let i = 0; i < coreLen; i++) {
    const x = pa.nums[i] ?? 0
    const y = pb.nums[i] ?? 0
    if (x !== y) return x > y ? 1 : -1
  }
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0
  if (pa.pre.length === 0) return 1
  if (pb.pre.length === 0) return -1
  const len = Math.max(pa.pre.length, pb.pre.length)
  for (let i = 0; i < len; i++) {
    const x = pa.pre[i]
    const y = pb.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const nx = /^\d+$/.test(x) ? Number(x) : null
    const ny = /^\d+$/.test(y) ? Number(y) : null
    if (nx !== null && ny !== null) {
      if (nx !== ny) return nx > ny ? 1 : -1
    } else if (nx !== null) {
      return -1
    } else if (ny !== null) {
      return 1
    } else if (x !== y) {
      return x > y ? 1 : -1
    }
  }
  return 0
}

function errorResult(currentVersion: string, message: string): UpdateCheckResult {
  return { status: 'error', currentVersion, message }
}

/**
 * 检查是否有新版本发布。
 * 永不抛出：网络异常 / 超时 / 响应格式异常都归一为 { status: 'error' }。
 */
export async function checkForUpdate(
  currentVersion: string,
  deps: UpdateCheckDeps = {},
): Promise<UpdateCheckResult> {
  const fetchImpl: FetchLike =
    deps.fetchImpl ?? ((url, init) => net.fetch(url, init) as unknown as ReturnType<FetchLike>)
  const timeoutMs = deps.timeoutMs ?? UPDATE_CHECK_TIMEOUT_MS
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchImpl(RELEASES_API_URL, {
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': `QingyanMusicPlayer/${normalizeVersion(currentVersion) || 'unknown'}`,
      },
      signal: controller.signal,
    })
    if (!response.ok) {
      return errorResult(currentVersion, '检查更新服务暂时不可用，请稍后重试')
    }
    const payload = (await response.json()) as {
      tag_name?: unknown
      html_url?: unknown
      published_at?: unknown
    }
    const latestVersion =
      typeof payload?.tag_name === 'string' ? normalizeVersion(payload.tag_name) : ''
    if (!latestVersion) {
      return errorResult(currentVersion, '未获取到有效的版本信息')
    }
    const releaseUrl =
      typeof payload.html_url === 'string' && payload.html_url.startsWith(RELEASE_URL_PREFIX)
        ? payload.html_url
        : RELEASES_PAGE_URL
    const publishedAt = typeof payload.published_at === 'string' ? payload.published_at : null
    if (compareVersions(latestVersion, currentVersion) > 0) {
      return {
        status: 'update-available',
        currentVersion,
        latestVersion,
        releaseUrl,
        publishedAt,
      }
    }
    return { status: 'up-to-date', currentVersion, latestVersion, releaseUrl }
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      return errorResult(currentVersion, '检查更新超时，请检查网络后重试')
    }
    return errorResult(currentVersion, '无法连接更新服务，请检查网络后重试')
  } finally {
    clearTimeout(timer)
  }
}
