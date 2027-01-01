/**
 * pathUtils 合并单测（由 4 个同域测试文件机械合并，用例与断言保持不变）
 * 来源：helpers, inferCoverPath, inferLyricPath, coverUrl
 */
import { describe, it, expect, vi } from 'vitest'
import {
  formatDuration,
  generateId,
  debounce,
  deepClone,
  escapeHtml,
  clampNumber,
  toMediaUrl,
} from '@/utils/helpers'
import { inferCoverCandidates, inferFolderCoverCandidates, firstExistingCover, firstExistingCoverFromStats, COVER_CANDIDATE_EXTS } from '@/utils/inferCoverPath'
import { inferLyricPath } from '@/utils/inferLyricPath'
import { resolveCoverUrl, preloadCover } from '@/utils/coverUrl'

describe('helpers.test.ts', () => {
  describe('helpers', () => {
    describe('clampNumber（设置页审核 P2：治理数值钳位）', () => {
      it('区间内原样返回', () => {
        expect(clampNumber(50, 1, 3650)).toBe(50)
        expect(clampNumber(1, 1, 3650)).toBe(1)
        expect(clampNumber(3650, 1, 3650)).toBe(3650)
      })

      it('越界收敛到边界', () => {
        expect(clampNumber(99999, 1, 3650)).toBe(3650)
        expect(clampNumber(-5, 20, 2000, 20)).toBe(20)
      })

      it('非有限数值回落 fallback', () => {
        expect(clampNumber(NaN, 1, 3650, 1)).toBe(1)
        expect(clampNumber(parseInt('abc'), 20, 2000, 20)).toBe(20)
      })
    })

    describe('formatDuration', () => {
      it('should format seconds correctly', () => {
        expect(formatDuration(65)).toBe('1:05')
        expect(formatDuration(0)).toBe('0:00')
        expect(formatDuration(120)).toBe('2:00')
        expect(formatDuration(3661)).toBe('61:01')
      })

      it('should handle invalid input', () => {
        expect(formatDuration(NaN)).toBe('0:00')
        expect(formatDuration(-1)).toBe('-1:-1')
        expect(formatDuration(undefined as unknown as number)).toBe('0:00')
      })
    })

    describe('generateId', () => {
      it('should generate unique IDs', () => {
        const id1 = generateId()
        const id2 = generateId()
        expect(id1).not.toBe(id2)
        expect(id1).toMatch(/^[a-z0-9]+$/)
      })
    })

    describe('escapeHtml', () => {
      it('should escape HTML entities', () => {
        expect(escapeHtml('<script>alert(1)</script>')).toBe('&lt;script&gt;alert(1)&lt;/script&gt;')
        expect(escapeHtml('Hello & World')).toBe('Hello &amp; World')
      })
    })

    describe('debounce', () => {
      it('should debounce function calls', async () => {
        const fn = vi.fn()
        const debounced = debounce(fn, 100)
        debounced()
        debounced()
        debounced()
        await new Promise((r) => setTimeout(r, 150))
        expect(fn).toHaveBeenCalledTimes(1)
      })
    })

    describe('deepClone', () => {
      it('should deep clone objects', () => {
        const original = { a: 1, b: { c: [2, 3] } }
        const clone = deepClone(original)
        clone.b.c.push(4)
        expect(original.b.c).toEqual([2, 3])
        expect(clone).toEqual({ a: 1, b: { c: [2, 3, 4] } })
      })
    })
  })
})

describe('inferCoverPath.test.ts', () => {
  describe('inferCoverCandidates', () => {
    it('mp3 生成按扩展名优先级排列的同名图片候选（jpg 在最前）', () => {
      const c = inferCoverCandidates('/music/01 - Artist - Title.mp3')
      expect(c[0]).toBe('/music/01 - Artist - Title.jpg')
      expect(c[c.length - 1]).toBe('/music/01 - Artist - Title.avif')
      expect(c).toHaveLength(COVER_CANDIDATE_EXTS.length)
    })

    it('flac 同样按 base 名生成候选（Windows 反斜杠路径不破坏 base）', () => {
      const c = inferCoverCandidates('C:\\Music\\track.flac')
      expect(c[0]).toBe('C:\\Music\\track.jpg')
    })

    it('非音频扩展名返回空数组', () => {
      expect(inferCoverCandidates('/music/song.txt')).toEqual([])
    })

    it('空 / 非字符串输入返回空数组', () => {
      expect(inferCoverCandidates('')).toEqual([])
      expect(inferCoverCandidates(null as unknown as string)).toEqual([])
    })
  })

  describe('firstExistingCover', () => {
    it('取第一个真实存在的候选（按扩展名优先级）', () => {
      const existing = new Set(['/m/a.jpg', '/m/a.png'])
      const found = firstExistingCover('/m/a.mp3', (p) => existing.has(p))
      // jpg 优先级高于 png，命中 jpg
      expect(found).toBe('/m/a.jpg')
    })

    it('高优先级不存在时落到次优先级的存在项', () => {
      const existing = new Set(['/m/a.png'])
      const found = firstExistingCover('/m/a.mp3', (p) => existing.has(p))
      expect(found).toBe('/m/a.png')
    })

    it('全部候选都不存在时返回 undefined', () => {
      const found = firstExistingCover('/m/a.mp3', () => false)
      expect(found).toBeUndefined()
    })

    it('非音频路径无候选，直接 undefined', () => {
      expect(firstExistingCover('/m/a.txt', () => true)).toBeUndefined()
    })
  })

  describe('inferFolderCoverCandidates（目录封面）', () => {
    it('按 cover → folder → front → album → albumart 的优先级生成候选', () => {
      const c = inferFolderCoverCandidates('/music/album/01.mp3')
      expect(c[0]).toBe('/music/album/cover.jpg')
      expect(c).toContain('/music/album/folder.jpg')
      expect(c).toContain('/music/album/front.png')
      expect(c).toContain('/music/album/album.webp')
      expect(c).toContain('/music/album/albumart.jpg')
      // cover.* 全部排在 folder.* 之前
      expect(c.indexOf('/music/album/cover.webp')).toBeLessThan(c.indexOf('/music/album/folder.jpg'))
    })

    it('Windows 反斜杠路径保持原分隔符', () => {
      const c = inferFolderCoverCandidates('C:\\Music\\Album\\track.flac')
      expect(c[0]).toBe('C:\\Music\\Album\\cover.jpg')
    })

    it('非音频路径 / 空值返回空数组', () => {
      expect(inferFolderCoverCandidates('/music/album/cover.jpg')).toEqual([])
      expect(inferFolderCoverCandidates('')).toEqual([])
      expect(inferFolderCoverCandidates('/track.mp3')).toEqual([])
    })
  })
})

describe('inferLyricPath.test.ts', () => {
  describe('inferLyricPath', () => {
    it('should return .lrc path for mp3', () => {
      expect(inferLyricPath('/music/song.mp3')).toBe('/music/song.lrc')
    })

    it('should return .lrc path for flac', () => {
      expect(inferLyricPath('C:\\Music\\track.flac')).toBe('C:\\Music\\track.lrc')
    })

    it('should return undefined for non-audio extension', () => {
      expect(inferLyricPath('/music/song.txt')).toBeUndefined()
    })

    it('should return undefined for null input', () => {
      expect(inferLyricPath(null as unknown as string)).toBeUndefined()
    })
  })
})

describe('coverUrl.test.ts', () => {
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

  describe('firstExistingCoverFromStats', () => {
    it('按候选优先级取首个命中，并采用大小写不敏感回退返回的真实路径', () => {
      const cands = ['/music/a.jpg', '/music/cover.jpg', '/music/cover.png']
      const stats = new Map([
        ['/music/a.jpg', { exists: false }],
        ['/music/cover.jpg', { exists: true, realPath: '/music/Cover.JPG' }],
        ['/music/cover.png', { exists: true }],
      ])
      expect(firstExistingCoverFromStats(cands, stats)).toBe('/music/Cover.JPG')
    })

    it('全部未命中返回 undefined', () => {
      expect(firstExistingCoverFromStats(['/music/a.jpg'], new Map())).toBeUndefined()
    })
  })
})
