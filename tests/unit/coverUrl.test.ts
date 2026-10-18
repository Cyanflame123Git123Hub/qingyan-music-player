/**
 * coverUrl 单元测试
 *
 * 覆盖动态背景的封面解析契约：
 * - 本地绝对路径 → local-media:// 协议 URL（与 toMediaUrl 行为一致）
 * - 远程/已构造 URL（http/https/blob/data/local-media）→ 原样透传（Navidrome 适配点）
 * - 空值 → null
 * 以及 preloadCover 的发起判定。
 */

import { describe, it, expect } from 'vitest'
import { resolveCoverUrl, preloadCover } from '@/utils/coverUrl'
import { toMediaUrl } from '@/utils/helpers'

describe('resolveCoverUrl', () => {
  it('空值返回 null', () => {
    expect(resolveCoverUrl(undefined)).toBeNull()
    expect(resolveCoverUrl(null)).toBeNull()
    expect(resolveCoverUrl('')).toBeNull()
  })

  it('POSIX 本地路径转换为 local-media:// URL（与 toMediaUrl 一致）', () => {
    const p = '/userdata/covers/abc.jpg'
    expect(resolveCoverUrl(p)).toBe(toMediaUrl(p))
    expect(resolveCoverUrl(p)).toMatch(/^local-media:\/\//)
  })

  it('Windows 本地路径（反斜杠 + 盘符）转换为 local-media:// URL', () => {
    const p = 'C:\\Users\\me\\AppData\\Roaming\\app\\covers\\x y.png'
    const url = resolveCoverUrl(p)
    expect(url).toBe(toMediaUrl(p))
    // 空格必须被 percent-encode，反斜杠必须转为正斜杠分段
    expect(url).toContain('x%20y.png')
    expect(url).not.toContain('\\')
  })

  it('http/https 远程封面（Navidrome 等网络音源）原样透传', () => {
    const nas = 'http://nas.local:4533/rest/getCoverArt?id=abc&u=guest'
    expect(resolveCoverUrl(nas)).toBe(nas)
    expect(resolveCoverUrl('https://example.com/cover.jpg')).toBe('https://example.com/cover.jpg')
  })

  it('blob:/data:/local-media: URL 原样透传（幂等）', () => {
    expect(resolveCoverUrl('blob:xyz')).toBe('blob:xyz')
    expect(resolveCoverUrl('data:image/png;base64,AA==')).toBe('data:image/png;base64,AA==')
    const built = toMediaUrl('/covers/a.jpg')
    expect(resolveCoverUrl(built)).toBe(built)
  })
})

describe('preloadCover', () => {
  it('空值不发起加载，返回 false', () => {
    expect(preloadCover(undefined)).toBe(false)
    expect(preloadCover('')).toBe(false)
  })

  it('有效封面发起加载，返回 true', () => {
    expect(preloadCover('/covers/a.jpg')).toBe(true)
    expect(preloadCover('http://nas.local:4533/rest/getCoverArt?id=1')).toBe(true)
  })
})
