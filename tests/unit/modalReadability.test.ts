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
