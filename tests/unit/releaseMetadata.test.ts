/**
 * 发行信息手动获取（主进程只读查询）单元测试
 *
 * 覆盖：MusicBrainz 查询与厂牌补全、iTunes 兜底、非白名单链接不联网、
 * 异常归一为提示、User-Agent 合规。
 */

import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({
  net: { fetch: vi.fn() },
}))

import { fetchReleaseMetadata } from '@main/release-metadata'

const responseOf = (data: unknown) => ({
  ok: true,
  status: 200,
  json: async () => data,
})

type FetchInit = { headers: Record<string, string>; signal: AbortSignal }
const fetchMock = (impl: (url: string, init?: FetchInit) => unknown) =>
  vi.fn(async (url: string, init?: FetchInit) => responseOf(impl(url, init)))

const opts = { minIntervalMs: 0, timeoutMs: 1000, appVersion: '2.5.29' }

describe('手动获取发行信息', () => {
  it('MusicBrainz 搜索 + labels 详情拿到发行日期与发行公司', async () => {
    const releaseId = '12345678-1234-1234-1234-1234567890ab'
    const fetchImpl = fetchMock((url) => {
      if (url.includes('/ws/2/recording?')) {
        return {
          recordings: [{ id: 'rec-1', releases: [{ id: releaseId, date: '2021-03-12' }] }],
        }
      }
      if (url.includes(`/ws/2/release/${releaseId}`)) {
        return { date: '2021-03-12', 'label-info': [{ label: { name: '环球唱片' } }] }
      }
      return {}
    })
    const result = await fetchReleaseMetadata(
      { url: 'https://music.163.com/song?id=1', title: 'Song', artist: 'Artist' },
      { ...opts, fetchImpl },
    )
    expect(result.source).toBe('musicbrainz')
    expect(result.platformName).toBe('网易云音乐')
    expect(result.releaseDate).toBe(Date.parse('2021-03-12T00:00:00'))
    expect(result.releaseCompany).toBe('环球唱片')
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    const [firstUrl, init] = fetchImpl.mock.calls[0] as [string, FetchInit]
    expect(firstUrl).toBe('https://musicbrainz.org/ws/2/recording?query=recording%3A%22Song%22%20AND%20artist%3A%22Artist%22&fmt=json&limit=3')
    expect(init.headers['User-Agent']).toContain('QingyanMusicPlayer/2.5.29')
    expect(init.headers['User-Agent']).toContain('github.com/Cyanflame123Git123Hub/qingyan-music-player')
  })

  it('MusicBrainz 无结果时由 iTunes 兜底发行日期', async () => {
    const fetchImpl = fetchMock((url) => {
      if (url.includes('/ws/2/recording?')) return { recordings: [] }
      if (url.startsWith('https://itunes.apple.com/search')) {
        return { results: [{ releaseDate: '2019-08-09T07:00:00Z' }] }
      }
      return {}
    })
    const result = await fetchReleaseMetadata(
      { title: 'Song', artist: 'Artist' },
      { ...opts, fetchImpl },
    )
    expect(result.source).toBe('itunes')
    expect(result.releaseDate).toBe(Date.parse('2019-08-09T00:00:00'))
    expect(result.releaseCompany).toBeUndefined()
  })

  it('非白名单平台链接只做本地识别，不回发用户链接', async () => {
    const fetchImpl = fetchMock(() => ({ results: [] }))
    const result = await fetchReleaseMetadata(
      { url: 'https://y.qq.com/n/ryqq/songDetail/abc', title: 'Song', artist: 'Artist' },
      { ...opts, fetchImpl },
    )
    expect(result.platformName).toBe('QQ音乐')
    expect(result.source).toBe('none')
    expect(fetchImpl.mock.calls.every(([u]) => !u.includes('y.qq.com'))).toBe(true)
  })

  it('MusicBrainz release MBID 直查返回日期与厂牌', async () => {
    const fetchImpl = fetchMock(() => ({
      date: '2018',
      'label-info': [{ label: { name: '[unknown]' } }, { label: { name: 'Sony Music' } }],
    }))
    const result = await fetchReleaseMetadata(
      { url: 'https://musicbrainz.org/release/12345678-1234-1234-1234-1234567890ab', title: '', artist: '' },
      { ...opts, fetchImpl },
    )
    expect(result.source).toBe('musicbrainz')
    expect(result.releaseDate).toBe(Date.parse('2018-01-01T00:00:00'))
    expect(result.releaseCompany).toBe('Sony Music')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('网络失败归一为提示，不抛出', async () => {
    const fetchImpl = vi.fn(async () => { throw new Error('network down') })
    const result = await fetchReleaseMetadata(
      { url: 'https://musicbrainz.org/recording/x', title: 'Song', artist: 'Artist' },
      { ...opts, fetchImpl },
    )
    expect(result.source).toBe('none')
    expect(result.message).toBeTruthy()
  })

  it('无歌名与艺术家时不发请求', async () => {
    const fetchImpl = fetchMock(() => ({}))
    const result = await fetchReleaseMetadata({ title: '', artist: '' }, { ...opts, fetchImpl })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(result.message).toContain('歌名或艺术家')
  })

  it('伪造 musicbrainz 域名不触发 MBID 直查', async () => {
    const mbid = '12345678-1234-1234-1234-1234567890ab'
    const fetchImpl = fetchMock(() => ({ recordings: [] }))
    const result = await fetchReleaseMetadata(
      { url: `https://evilmusicbrainz.org/release/${mbid}`, title: '', artist: '' },
      { ...opts, fetchImpl },
    )
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(result.releaseDate).toBeUndefined()
  })

  it('连续并发请求按预约时刻排队，不突破限流间隔', async () => {
    const times: number[] = []
    const fetchImpl = vi.fn(async () => {
      times.push(Date.now())
      return responseOf({ recordings: [] })
    })
    const rateOpts = { minIntervalMs: 120, timeoutMs: 1000, appVersion: '2.5.29' }
    await Promise.all([
      fetchReleaseMetadata({ title: 'A', artist: 'B' }, { ...rateOpts, fetchImpl }),
      fetchReleaseMetadata({ title: 'C', artist: 'D' }, { ...rateOpts, fetchImpl }),
    ])
    expect(times.length).toBe(4)
    for (let i = 1; i < times.length; i++) {
      expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(100)
    }
  })
})
