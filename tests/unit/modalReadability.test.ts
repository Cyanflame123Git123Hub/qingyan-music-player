/**
 * 弹窗背景与金句卡片文字可读性审计
 *
 * 1. 不透明模态表面令牌在明暗主题成对定义，且可视化帮助/歌曲详情/歌词卡弹窗均使用
 * 2. 歌词卡渲染不再对浅色主题叠加黑色半透明蒙层，且品牌文字使用 textPrimary
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()
const src = (p: string) => readFileSync(join(ROOT, 'src', p), 'utf8')
const css = src('renderer/index.css')

describe('模态浮层文字防穿透', () => {
  it('明暗主题均定义不透明模态表面与加深遮罩', () => {
    const root = css.match(/:root\s*\{([^}]*)\}/)?.[1] ?? ''
    const light = css.match(/\[data-theme='light'\]\s*\{([^}]*)\}/)?.[1] ?? ''
    for (const token of ['--modal-surface', '--modal-scrim']) {
      expect(root, `:root 缺少 ${token}`).toContain(token)
      expect(light, `light 缺少 ${token}`).toContain(token)
    }
    // 不透明度 ≥ 0.9 才能防止底层文字重贴
    expect(root).toMatch(/--modal-surface:\s*rgba\([^)]*,\s*0\.9[0-9]?\)/)
    expect(light).toMatch(/--modal-surface:\s*rgba\([^)]*,\s*0\.9[0-9]?\)/)
  })

  it('可视化帮助弹窗与歌曲详情使用不透明表面与加深遮罩', () => {
    const help = src('renderer/components/views/VisualizerView.tsx')
    const helpDialog = help.slice(help.indexOf('{helpOpen && ('))
    expect(helpDialog).toContain('var(--modal-surface)')
    expect(helpDialog).toContain('var(--modal-scrim)')

    const detail = src('renderer/components/views/SongDetailView.tsx')
    expect(detail).toContain('var(--modal-surface)')
    expect(detail).toContain('var(--modal-scrim)')
    expect(detail).toContain('createPortal')
  })
})

describe('歌曲详情与编辑面板布局', () => {
  it('详情页三张信息卡按两列排布，版权与签约整行铺满并内部分栏', () => {
    const detail = src('renderer/components/views/SongDetailView.tsx')
    expect(detail).toContain("gridTemplateColumns: 'repeat(2, minmax(0, 1fr))'")
    expect(detail).toMatch(/<section style=\{\{ \.\.\.cardS, gridColumn: '1 \/ -1' \}\}>/)
    expect(detail).toContain("gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))'")
  })

  it('编辑面板 720px、详情面板 880px，统一 86vh 高度', () => {
    const panel = src('renderer/components/views/SongDetailPanel.tsx')
    expect(panel).toContain("width: 'min(720px, 94vw)'")
    expect(panel).toContain("maxHeight: '86vh'")
    const detail = src('renderer/components/views/SongDetailView.tsx')
    expect(detail).toContain("width: 'min(880px, 94vw)'")
    expect(detail).toContain("maxHeight: '86vh'")
  })

  it('详情页仅保留头部编辑入口，文件路径由「文件位置」统一承载并支持定位', () => {
    const detail = src('renderer/components/views/SongDetailView.tsx')
    expect((detail.match(/onEdit\(song\)/g) ?? []).length).toBe(1)
    expect(detail).not.toContain('<InfoRow label="文件路径"')
    expect(detail).toContain('showItemInFolder(song.path)')
    expect(detail).toContain("flex: '0 0 96px'")
  })

  it('编辑页基础字段两列、日期标签上下结构、封面 hover 由父级状态驱动', () => {
    const panel = src('renderer/components/views/SongDetailPanel.tsx')
    expect(panel).toContain("gridTemplateColumns: 'repeat(2, minmax(0, 1fr))'")
    expect(panel).toContain('opacity: coverHover ? 1 : 0')
    expect(panel).toContain('setCoverHover(true)')
    expect(panel).toContain('const fieldLabelS')
    expect(panel).toContain('<label style={fieldLabelS}>起始日期</label>')
    expect(panel).toContain('<label style={fieldLabelS}>生效日期（可选）</label>')
  })

  it('编辑面板统一 portal 与高于详情的层级，主窗最小宽度下失效的容器查询已移除', () => {
    const panel = src('renderer/components/views/SongDetailPanel.tsx')
    expect(panel).toContain("createPortal(panel, document.body)")
    expect(panel).toContain('zIndex: 1600')
    expect(panel).toContain('zIndex: 1601')
    expect(panel).toContain('zIndex: 1700')
    expect(panel).not.toContain('song-detail-panel')
    expect(css).not.toContain('container-type: inline-size')
  })
})

describe('歌词卡弹窗页面大小', () => {
  it('弹窗限高并让内容区滚动，矮窗下头部与保存栏不被裁切', () => {
    const modal = src('renderer/components/views/LyricCardModal.tsx')
    expect(modal).toContain("maxHeight: 'calc(100vh - 40px)'")
    expect(modal).toContain("overflowY: 'auto'")
    expect(modal).toContain("height: 'min(320px, 36vh)'")
    expect(modal).toContain("flexShrink: 0")
  })

  it('远程封面以 anonymous CORS 加载，避免污染导出画布', () => {
    const coverUrl = src('renderer/utils/coverUrl.ts')
    expect(coverUrl).toContain("if (/^https?:/i.test(url)) img.crossOrigin = 'anonymous'")
    const modal = src('renderer/components/views/LyricCardModal.tsx')
    const gallery = src('renderer/components/views/LyricCardGallery.tsx')
    expect(modal).toContain('loadCoverImage(')
    expect(gallery).toContain('loadCoverImage(')
  })
})

describe('金句卡片透明度可读性', () => {
  it('不再对可视化背景叠加硬编码黑色蒙层，且按主题明暗选同色系蒙层', () => {
    const card = src('renderer/utils/lyricCard.ts')
    expect(card).not.toContain('rgba(0, 0, 0, 0.42)')
    expect(card).toContain('relativeLuminance')
    expect(card).toContain('paintReadingBand')
    expect(card).toContain('ctx.fillStyle = opts.textPrimary')
    // 整屏压暗蒙层保留可视化可见度，文字区改用更高不透明度阅读带托底保对比度
    expect(card).toContain('isLight ? 0.58 : 0.54')
    expect(card).toContain('isLight ? 0.72 : 0.68')
  })
})
