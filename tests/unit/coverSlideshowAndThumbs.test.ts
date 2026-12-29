/**
 * 动态画册与封面缩略图守护
 *
 * 判别力：
 * - 「全部」筛选不再平铺卡片，默认进入大图轮播 + 底部缩略图带，且可返回网格管理
 * - 缩略图 URL 仅对 local-media:// 追加白名单尺寸，不破坏远程签名链接
 * - 网格卡片不再各自重复构建歌曲 Map；缩略图走主进程 LRU 缓存
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { resolveCoverUrl } from '@/utils/coverUrl'
import { thumbSizeFromUrl } from '../../src/shared/thumbnail'

const root = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf-8')
const panel = root('src/renderer/components/cover-gallery/ManageGalleryPanel.tsx')
const slideshow = root('src/renderer/components/cover-gallery/CoverSlideshow.tsx')
const protocol = root('src/main/media-protocol.ts')

describe('封面缩略图 URL 与尺寸白名单', () => {
  it('本地封面追加 ?thumb=256 且可幂等', () => {
    const url = resolveCoverUrl('C:\\music\\covers\\a.jpg', 256)
    expect(url).toContain('?thumb=256')
    expect(url).toContain('local-media://')
    expect(resolveCoverUrl(url!, 256)).toBe(url)
  })

  it('无尺寸参数时行为不变，空值仍返回 null', () => {
    expect(resolveCoverUrl('C:\\music\\covers\\a.jpg')).not.toContain('?thumb=')
    expect(resolveCoverUrl(null, 256)).toBeNull()
    expect(resolveCoverUrl(undefined, 256)).toBeNull()
  })

  it('远程 URL 不追加缩略图参数，避免破坏签名链接', () => {
    const remote = 'https://example.com/cover.jpg?token=abc'
    expect(resolveCoverUrl(remote, 256)).toBe(remote)
  })

  it('仅允许 128/256/512 缩略图尺寸', () => {
    expect(thumbSizeFromUrl('local-media://media/E%3A/covers/a.jpg?thumb=256')).toBe(256)
    expect(thumbSizeFromUrl('local-media://media/E%3A/covers/a.jpg?thumb=128')).toBe(128)
    expect(thumbSizeFromUrl('local-media://media/E%3A/covers/a.jpg?thumb=999')).toBeNull()
    expect(thumbSizeFromUrl('local-media://media/E%3A/covers/a.jpg')).toBeNull()
  })

  it('主进程用 nativeImage + 内存 LRU 生成缩略图，无新增运行时依赖', () => {
    expect(protocol).toContain('nativeImage.createFromPath')
    expect(protocol).toContain('THUMB_CACHE_MAX')
    expect(protocol).toContain('thumbSizeFromUrl')
  })
})

describe('动态画册（「全部」页）', () => {
  it('「全部」筛选进入画册，视图切换提供三档且可返回网格管理', () => {
    expect(panel).toContain("useState<'slideshow' | 'timeline' | 'grid'>")
    expect(panel).toContain("if (opt.key === 'all') setViewMode('slideshow')")
    expect(panel).toContain('动态画册')
    expect(panel).toContain('onSwitchToGrid={() => setViewMode(\'grid\')}')
    expect(slideshow).toContain('返回管理')
  })

  it('提供淡入淡出 / 滑动切换 / 缩放推进三种 CSS 特效与轮播控制', () => {
    expect(slideshow).toContain("key: 'fade'")
    expect(slideshow).toContain("key: 'slide'")
    expect(slideshow).toContain("key: 'kenburns'")
    expect(slideshow).toContain('@keyframes cvss-fade-in')
    expect(slideshow).toContain('@keyframes cvss-slide-in')
    expect(slideshow).toContain('@keyframes cvss-kenburns')
    expect(slideshow).toContain('prefers-reduced-motion')
    expect(slideshow).toContain('轮播速度')
  })

  it('舞台仅维持当前帧 + 离场帧，缩略图带窗口化渲染', () => {
    expect(slideshow).toContain('leavingIndex')
    expect(slideshow).toContain('THUMB_OVERSCAN')
    expect(slideshow).toContain('visibleThumbs')
    expect(slideshow).toContain('resolveCoverUrl(img.path, 256)')
  })

  it('网格卡片复用父级歌曲索引与缩略图，消除每卡 O(S) 建 Map', () => {
    expect(panel).toContain('songById: Map<string, Song>')
    expect(panel).toContain('const songById = useMemo(() => new Map(songs.map')
    expect(panel).toContain('resolveCoverUrl(item.path, 256)')
  })
})
