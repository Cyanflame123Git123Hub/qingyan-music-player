/**
 * StatusBanner 统一状态提醒条
 *
 * 判别力：tone 必须映射到语义 token（否则亮色主题下边框不可见）；
 * error 必须是 alert 语义；loading 必须转圈；关闭按钮 / 右侧操作必须可渲染；
 * compact 必须缩小字号（迷你视图用）。
 */
import { describe, it, expect } from 'vitest'
import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { StatusBanner } from '@/components/StatusBanner'

const render = (props: ComponentProps<typeof StatusBanner>) =>
  renderToStaticMarkup(createElement(StatusBanner, props))

describe('StatusBanner', () => {
  it('默认 info：role=status，使用强调色 token', () => {
    const html = render({ tone: 'info', children: '正在扫描' })
    expect(html).toContain('role="status"')
    expect(html).toContain('var(--accent-light)')
    expect(html).toContain('var(--border-accent)')
    expect(html).toContain('正在扫描')
  })

  it('error：role=alert + 危险色 token', () => {
    const html = render({ tone: 'error', children: '3 个文件夹扫描失败' })
    expect(html).toContain('role="alert"')
    expect(html).toContain('var(--danger-bg-strong)')
    expect(html).toContain('var(--danger-border)')
  })

  it('loading：渲染转圈动画', () => {
    const html = render({ tone: 'loading', children: '扫描中' })
    expect(html).toContain('qy-banner-spin')
    expect(html).toContain('animation:')
  })

  it('action 与 onDismiss 渲染对应按钮', () => {
    const html = render({ tone: 'info', children: '扫描中', action: { label: '取消扫描', onClick: () => {} } })
    expect(html).toContain('取消扫描')

    const dismissable = render({ tone: 'warning', children: '标签降级', onDismiss: () => {} })
    expect(dismissable).toContain('aria-label="关闭提示"')

    const plain = render({ tone: 'info', children: '无需关闭' })
    expect(plain).not.toContain('<button')
  })

  it('compact 缩字号；card 用圆角与整圈边框，strip 用底边线', () => {
    const compact = render({ tone: 'info', compact: true, children: 'x' })
    expect(compact).toContain('var(--fs-xs)')

    const card = render({ tone: 'info', shape: 'card', children: 'x' })
    expect(card).toContain('border-radius:8px')

    const strip = render({ tone: 'info', children: 'x' })
    expect(strip).toContain('border-bottom:')
  })
})
