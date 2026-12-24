/**
 * EmptyState 统一空态组件
 *
 * 判别力：标题/描述/操作必须真实渲染；错误态必须是 alert 语义 + 危险色；
 * 非 compact 必须吃 --fs-3xl / --fs-4xl 设计 token（否则字号不随设置缩放）。
 *
 * 说明：vitest include 只匹配 *.test.ts，故用 createElement 代替 JSX。
 */
import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { EmptyState } from '@/components/EmptyState'

describe('EmptyState', () => {
  it('渲染标题 / 描述 / 操作按钮，默认 role=status', () => {
    const html = renderToStaticMarkup(
      createElement(EmptyState, {
        icon: 'Library',
        title: '音乐库为空',
        description: '在设置中添加音乐文件夹后会自动扫描入库',
        actions: [{ label: '打开音乐库设置', primary: true, onClick: () => {} }],
      })
    )
    expect(html).toContain('音乐库为空')
    expect(html).toContain('在设置中添加音乐文件夹后会自动扫描入库')
    expect(html).toContain('打开音乐库设置')
    expect(html).toContain('role="status"')
  })

  it('错误态使用 alert 语义与危险色', () => {
    const html = renderToStaticMarkup(
      createElement(EmptyState, { icon: 'AlertTriangle', tone: 'error', compact: true, title: '曲库加载失败' })
    )
    expect(html).toContain('role="alert"')
    expect(html).toContain('var(--danger)')
    expect(html).toContain('曲库加载失败')
  })

  it('非 compact 使用设计 token（标题 --fs-3xl / 图标 --fs-4xl），compact 缩小一档', () => {
    const normal = renderToStaticMarkup(createElement(EmptyState, { icon: 'Library', title: '音乐库为空' }))
    expect(normal).toContain('var(--fs-3xl)')
    expect(normal).toContain('var(--fs-4xl)')

    const compact = renderToStaticMarkup(createElement(EmptyState, { icon: 'Library', title: '音乐库为空', compact: true }))
    expect(compact).toContain('var(--fs-xl)')
    expect(compact).toContain('var(--fs-2xl)')
    expect(compact).not.toContain('var(--fs-4xl)')
  })

  it('无操作时不渲染按钮', () => {
    const html = renderToStaticMarkup(createElement(EmptyState, { icon: 'Music', title: '曲库为空' }))
    expect(html).not.toContain('<button')
  })
})
