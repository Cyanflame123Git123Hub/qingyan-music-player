/**
 * 发行平台链接本地识别与发行日期解析（纯离线，不联网）
 */

import { describe, it, expect } from 'vitest'
import {
  applyPlatformUrl,
  matchesHostSuffix,
  normalizePlatformUrl,
  parseReleaseDateTag,
  platformNameFromUrl,
} from '../../src/shared/releasePlatform'

describe('发行平台链接识别', () => {
  it('按域名识别主流平台', () => {
    expect(platformNameFromUrl('https://music.163.com/song?id=123')).toBe('网易云音乐')
    expect(platformNameFromUrl('https://y.qq.com/n/ryqq/songDetail/abc')).toBe('QQ音乐')
    expect(platformNameFromUrl('https://open.spotify.com/track/123')).toBe('Spotify')
    expect(platformNameFromUrl('https://music.apple.com/cn/album/x/123')).toBe('Apple Music')
    expect(platformNameFromUrl('https://artist.bandcamp.com/track/x')).toBe('Bandcamp')
    expect(platformNameFromUrl('https://musicbrainz.org/recording/abc')).toBe('MusicBrainz')
    expect(platformNameFromUrl('https://www.kugou.com/song/#hash=abc')).toBe('酷狗音乐')
    expect(platformNameFromUrl('https://www.kuwo.cn/song/123')).toBe('酷我音乐')
    expect(platformNameFromUrl('https://www.qishui.com/song/123')).toBe('汽水音乐')
    expect(platformNameFromUrl('https://luna-web.douyin.com/song/123')).toBe('汽水音乐')
    expect(platformNameFromUrl('https://www.novelfm.com/song/123')).toBe('番茄音乐')
  })

  it('仅精确后缀匹配，避免钓鱼域名误判', () => {
    expect(platformNameFromUrl('https://music.163.com.evil.com/song?id=1')).toBeNull()
    expect(platformNameFromUrl('https://evil-music.163.com/')).toBeNull()
    expect(platformNameFromUrl('https://unknown.example.com/track/1')).toBeNull()
  })

  it('精确后缀匹配拒绝拼接域名', () => {
    expect(matchesHostSuffix('musicbrainz.org', 'musicbrainz.org')).toBe(true)
    expect(matchesHostSuffix('test.musicbrainz.org', 'musicbrainz.org')).toBe(true)
    expect(matchesHostSuffix('evilmusicbrainz.org', 'musicbrainz.org')).toBe(false)
    expect(matchesHostSuffix('musicbrainz.org.evil.com', 'musicbrainz.org')).toBe(false)
  })

  it('裸域名自动补 https，拒绝非法协议与纯文本', () => {
    expect(normalizePlatformUrl('music.163.com/song?id=1')).toBe('https://music.163.com/song?id=1')
    expect(platformNameFromUrl('music.163.com/song?id=1')).toBe('网易云音乐')
    expect(normalizePlatformUrl('javascript:alert(1)')).toBeNull()
    expect(normalizePlatformUrl('file:///C:/secret')).toBeNull()
    expect(normalizePlatformUrl('网易云音乐')).toBeNull()
    expect(normalizePlatformUrl('https://bad host.com')).toBeNull()
  })

  it('填写链接时仅补空平台名，不覆盖手填', () => {
    expect(applyPlatformUrl({ name: '', url: '' }, 'https://open.spotify.com/track/1'))
      .toEqual({ name: 'Spotify', url: 'https://open.spotify.com/track/1' })
    expect(applyPlatformUrl({ name: '自定义平台', url: '' }, 'https://open.spotify.com/track/1'))
      .toEqual({ name: '自定义平台', url: 'https://open.spotify.com/track/1' })
    expect(applyPlatformUrl({ name: '网易云音乐', url: '' }, 'not-a-url'))
      .toEqual({ name: '网易云音乐', url: 'not-a-url' })
  })
})

describe('发行日期解析', () => {
  it('支持 YYYY / YYYY-MM / YYYY-MM-DD 与 ISO 时间戳', () => {
    const day = parseReleaseDateTag('2020-05-01')
    expect(day).toBe(Date.parse('2020-05-01T00:00:00'))
    expect(parseReleaseDateTag('2020-05')).toBe(Date.parse('2020-05-01T00:00:00'))
    expect(parseReleaseDateTag('2020')).toBe(Date.parse('2020-01-01T00:00:00'))
    expect(parseReleaseDateTag('2020-05-01T12:34:56Z')).toBe(day)
  })

  it('拒绝非法日期与乱填文本', () => {
    expect(parseReleaseDateTag('')).toBeUndefined()
    expect(parseReleaseDateTag('未知')).toBeUndefined()
    expect(parseReleaseDateTag('1899-01-01')).toBeUndefined()
    expect(parseReleaseDateTag('2020-13-01')).toBeUndefined()
    expect(parseReleaseDateTag('2020-02-31')).toBeUndefined()
  })
})
