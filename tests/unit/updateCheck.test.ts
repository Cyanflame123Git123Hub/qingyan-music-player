/**
 * 手动检查更新（只读）单元测试
 *
 * 覆盖：宽松版本比较、发现新版本、已是最新/本地领先、非法链接回落、
 * HTTP 异常与网络异常/超时归一为 error 结果。
 */

import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({
  net: { fetch: vi.fn() },
}))

import {
  checkForUpdate,
  compareVersions,
  normalizeVersion,
  RELEASES_PAGE_URL,
} from '@main/update-check'

const responseOf = (data: unknown, ok = true, status = 200) => ({
  ok,
  status,
  json: async () => data,
})

const release = (tag: string, url?: string) => ({
  tag_name: tag,
  html_url: url ?? `https://github.com/Cyanflame123Git123Hub/qingyan-music-player/releases/tag/${tag}`,
  published_at: '2026-12-24T00:00:00Z',
})

describe('版本比较', () => {
  it('归一化去除前导 v 与 build 元数据', () => {
    expect(normalizeVersion('v2.5.5')).toBe('2.5.5')
    expect(normalizeVersion(' V2.5.5+build.7 ')).toBe('2.5.5')
  })

  it('核心版本与预发布语义', () => {
    expect(compareVersions('2.5.5', '2.5.4')).toBeGreaterThan(0)
    expect(compareVersions('v2.5.5', '2.5.5')).toBe(0)
    expect(compareVersions('2.5.10', '2.5.9')).toBeGreaterThan(0)
    expect(compareVersions('2.0.0-alpha.1', '2.0.0-alpha.2')).toBeLessThan(0)
    expect(compareVersions('2.0.0-alpha', '2.0.0')).toBeLessThan(0)
    expect(compareVersions('2.0.0-alpha.1', '2.0.0-alpha')).toBeGreaterThan(0)
  })
})

describe('checkForUpdate', () => {
  it('最新正式版更新时返回 update-available 与发布页地址', async () => {
    const fetchImpl = vi.fn(async () => responseOf(release('v2.5.6')))
    const result = await checkForUpdate('2.5.5', { fetchImpl })
    expect(result).toEqual({
      status: 'update-available',
      currentVersion: '2.5.5',
      latestVersion: '2.5.6',
      releaseUrl: 'https://github.com/Cyanflame123Git123Hub/qingyan-music-player/releases/tag/v2.5.6',
      publishedAt: '2026-12-24T00:00:00Z',
    })
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, { headers: Record<string, string> }]
    expect(init.headers['User-Agent']).toContain('QingyanMusicPlayer/2.5.5')
    expect(init.headers.Accept).toBe('application/vnd.github+json')
  })

  it('版本相同或本地领先时返回 up-to-date', async () => {
    const same = await checkForUpdate('2.5.5', {
      fetchImpl: async () => responseOf(release('v2.5.5')),
    })
    expect(same.status).toBe('up-to-date')

    const ahead = await checkForUpdate('2.5.6', {
      fetchImpl: async () => responseOf(release('v2.5.5')),
    })
    expect(ahead.status).toBe('up-to-date')
  })

  it('响应中的外部链接不被信任时回落到 Releases 首页', async () => {
    const result = await checkForUpdate('2.5.5', {
      fetchImpl: async () => responseOf(release('v2.5.6', 'https://evil.example/releases')),
    })
    expect(result.status).toBe('update-available')
    if (result.status === 'update-available') {
      expect(result.releaseUrl).toBe(RELEASES_PAGE_URL)
    }
  })

  it('HTTP 非 200 与无效 tag 返回 error 结果', async () => {
    const httpErr = await checkForUpdate('2.5.5', {
      fetchImpl: async () => responseOf({}, false, 503),
    })
    expect(httpErr).toMatchObject({ status: 'error', currentVersion: '2.5.5' })

    const bad = await checkForUpdate('2.5.5', {
      fetchImpl: async () => responseOf({ tag_name: '' }),
    })
    expect(bad).toMatchObject({ status: 'error', currentVersion: '2.5.5' })
  })

  it('网络异常返回 error，不抛出', async () => {
    const result = await checkForUpdate('2.5.5', {
      fetchImpl: async () => {
        throw new Error('offline')
      },
    })
    expect(result).toMatchObject({ status: 'error', currentVersion: '2.5.5' })
    if (result.status === 'error') expect(result.message).toContain('无法连接')
  })

  it('超时返回 error', async () => {
    const result = await checkForUpdate('2.5.5', {
      timeoutMs: 10,
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => {
            const err = new Error('aborted')
            err.name = 'AbortError'
            reject(err)
          })
        }),
    })
    expect(result).toMatchObject({ status: 'error', currentVersion: '2.5.5' })
    if (result.status === 'error') expect(result.message).toContain('超时')
  })
})
