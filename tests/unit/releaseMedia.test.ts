/**
 * 发行信息关联媒体落盘单元测试
 *
 * 覆盖：Cover Art Archive 白名单、重定向逃逸防护、图片类型与体积校验、
 * 歌词 .lrc 写入与「不覆盖已有歌词」。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), getVersion: () => '2.5.29' },
  net: { fetch: vi.fn() },
}))

vi.mock('@main/path-auth', () => ({
  isPathInAllowedRoot: vi.fn((p: string) => p.includes('allowed')),
}))

import { downloadCoverArt, fetchCoverPreviewDataUrl, isAllowedCoverArtUrl, saveFetchedLyric } from '@main/release-media'

const MBID = '12345678-1234-1234-1234-1234567890ab'
const CAA_URL = `https://coverartarchive.org/release/${MBID}/front-500`
const ARCHIVE_URL = `https://archive.org/download/mbid-${MBID}/mbid-${MBID}-123.jpg`

const coverResponse = (overrides: Record<string, unknown> = {}) => ({
  ok: true,
  status: 200,
  url: ARCHIVE_URL,
  headers: {
    get: (name: string) => ({
      'content-type': 'image/jpeg',
      'content-length': '3',
    }[name.toLowerCase()] ?? null),
  },
  arrayBuffer: async () => new Uint8Array([0xff, 0xd8, 0xff]).buffer,
  ...overrides,
})

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'qy-release-media-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

describe('Cover Art Archive 白名单', () => {
  it('仅放行 release 封面端点 https URL', () => {
    expect(isAllowedCoverArtUrl(CAA_URL)).toBe(true)
    expect(isAllowedCoverArtUrl(`https://coverartarchive.org/release/${MBID}/front-1200`)).toBe(true)
    expect(isAllowedCoverArtUrl(`http://coverartarchive.org/release/${MBID}/front-500`)).toBe(false)
    expect(isAllowedCoverArtUrl(`https://evil.com/release/${MBID}/front-500`)).toBe(false)
    expect(isAllowedCoverArtUrl('https://coverartarchive.org/release/not-a-uuid/front-500')).toBe(false)
    expect(isAllowedCoverArtUrl(`${CAA_URL}?evil=1`)).toBe(false)
  })
})

describe('downloadCoverArt', () => {
  it('合规响应下载到 covers 目录并返回绝对路径', async () => {
    const fetchImpl = vi.fn(async () => coverResponse())
    const result = await downloadCoverArt(CAA_URL, 'song-1', { fetchImpl, coversDir: dir, now: () => 1000 })
    expect(result).toBe(join(dir, 'song-1-online-rs.jpg'))
    expect(readFileSync(result!)).toEqual(Buffer.from([0xff, 0xd8, 0xff]))
  })

  it('重定向到非白名单主机时拒绝落盘', async () => {
    const fetchImpl = vi.fn(async () => coverResponse({ url: 'https://evil.example.com/x.jpg' }))
    const result = await downloadCoverArt(CAA_URL, 'song-1', { fetchImpl, coversDir: dir })
    expect(result).toBeNull()
    expect(existsSync(join(dir, 'song-1-online-rs.jpg'))).toBe(false)
  })

  it('非图片 Content-Type 与超限时拒绝', async () => {
    const html = vi.fn(async () => coverResponse({
      headers: { get: (n: string) => n.toLowerCase() === 'content-type' ? 'text/html' : null },
    }))
    expect(await downloadCoverArt(CAA_URL, 'song-1', { fetchImpl: html, coversDir: dir })).toBeNull()
    const huge = vi.fn(async () => coverResponse({
      headers: { get: (n: string) => n.toLowerCase() === 'content-length' ? '99999999' : 'image/jpeg' },
    }))
    expect(await downloadCoverArt(CAA_URL, 'song-1', { fetchImpl: huge, coversDir: dir })).toBeNull()
  })

  it('非白名单 URL 或非法 songId 直接拒绝，不发请求', async () => {
    const fetchImpl = vi.fn(async () => coverResponse())
    expect(await downloadCoverArt('https://evil.com/x.jpg', 'song-1', { fetchImpl, coversDir: dir })).toBeNull()
    expect(await downloadCoverArt(CAA_URL, '../escape', { fetchImpl, coversDir: dir })).toBeNull()
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('fetchCoverPreviewDataUrl', () => {
  it('合规封面返回 data URL 预览且不落盘', async () => {
    const fetchImpl = vi.fn(async () => coverResponse())
    const result = await fetchCoverPreviewDataUrl(CAA_URL, { fetchImpl, coversDir: dir })
    expect(result).toBe('data:image/jpeg;base64,/9j/')
    expect(existsSync(join(dir, 'song-1-online-rs.jpg'))).toBe(false)
  })

  it('非白名单 URL 返回 null', async () => {
    const fetchImpl = vi.fn(async () => coverResponse())
    expect(await fetchCoverPreviewDataUrl('https://evil.com/x.jpg', { fetchImpl, coversDir: dir })).toBeNull()
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('saveFetchedLyric', () => {
  it('写入歌曲同目录 .lrc 并归一化换行', async () => {
    const songPath = join(dir, 'allowed-song.mp3')
    const result = await saveFetchedLyric(songPath, '[00:01.00]第一句\n[00:04.00]第二句')
    expect(result).toEqual({ path: join(dir, 'allowed-song.lrc'), skipped: false })
    expect(readFileSync(result!.path, 'utf8')).toContain('\r\n')
  })

  it('已有 .lrc 时跳过，不覆盖原有歌词', async () => {
    const songPath = join(dir, 'allowed-song.mp3')
    const lrc = join(dir, 'allowed-song.lrc')
    writeFileSync(lrc, '原有歌词', 'utf8')
    const result = await saveFetchedLyric(songPath, '[00:01.00]新歌词')
    expect(result).toEqual({ path: lrc, skipped: true })
    expect(readFileSync(lrc, 'utf8')).toBe('原有歌词')
  })

  it('越权路径直接拒绝', async () => {
    expect(await saveFetchedLyric(join(dir, 'unauthorized-song.mp3'), '歌词')).toBeNull()
  })
})
