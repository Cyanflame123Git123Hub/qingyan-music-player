/**
 * 关于页版本记录折叠行为测试
 *
 * 验证：
 * - 最新一条版本记录始终展开且不提供折叠按钮；
 * - 其余历史版本默认折叠；
 * - 单条历史版本可展开/收起；
 * - 「展开全部 / 收起全部」可批量切换历史版本。
 */

import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AboutView } from '@/components/views/AboutView'
import { CHANGELOG } from '../../src/shared/changelog'

declare global {
  // React 18 的 act 需要该标记，否则会打印“not wrapped in act”警告
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

/** 与 AboutView 相同的版本号 → DOM id 规则 */
function contentId(version: string): string {
  return `changelog-${version.replace(/[^a-zA-Z0-9_-]/g, '-')}`
}

describe('关于页版本记录折叠', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    // happy-dom 未实现 HTMLIFrameElement，补齐空构造器避免 React commit 阶段抛错
    if (typeof (window as unknown as { HTMLIFrameElement?: unknown }).HTMLIFrameElement === 'undefined') {
      Object.defineProperty(window, 'HTMLIFrameElement', {
        value: class HTMLIFrameElement {},
        configurable: true,
      })
    }
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root.render(React.createElement(AboutView))
    })
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
  })

  const getContent = (version: string) =>
    container.querySelector<HTMLElement>(`#${contentId(version)}`)
  const getToggle = (version: string) =>
    container.querySelector<HTMLButtonElement>(`button[aria-controls="${contentId(version)}"]`)

  it('最新一条始终展开，历史版本默认折叠', () => {
    const [latest, ...older] = CHANGELOG
    expect(latest).toBeDefined()
    expect(older.length).toBeGreaterThan(0)

    const latestContent = getContent(latest.version)
    expect(latestContent).not.toBeNull()
    expect(latestContent!.hidden).toBe(false)
    expect(getToggle(latest.version)).toBeNull()
    expect(container.textContent).toContain('最新')

    for (const entry of older) {
      const content = getContent(entry.version)
      const toggle = getToggle(entry.version)
      expect(content).not.toBeNull()
      expect(content!.hidden).toBe(true)
      expect(toggle).not.toBeNull()
      expect(toggle!.getAttribute('aria-expanded')).toBe('false')
    }
  })

  it('点击历史版本可展开与收起', async () => {
    const entry = CHANGELOG[1]
    const toggle = getToggle(entry.version)!
    const content = getContent(entry.version)!

    await act(async () => { toggle.click() })
    expect(getToggle(entry.version)!.getAttribute('aria-expanded')).toBe('true')
    expect(content.hidden).toBe(false)
    const firstChange = entry.added[0] ?? entry.improved[0] ?? entry.fixed[0]
    expect(content.textContent).toContain(firstChange)

    await act(async () => { getToggle(entry.version)!.click() })
    expect(getToggle(entry.version)!.getAttribute('aria-expanded')).toBe('false')
    expect(content.hidden).toBe(true)
  })

  it('展开全部 / 收起全部批量切换历史版本', async () => {
    const older = CHANGELOG.slice(1)
    const findBatchButton = () =>
      Array.from(container.querySelectorAll('button')).find(
        (btn) => btn.textContent === '展开全部' || btn.textContent === '收起全部',
      )!

    await act(async () => { findBatchButton().click() })
    expect(findBatchButton().textContent).toBe('收起全部')
    for (const entry of older) {
      expect(getToggle(entry.version)!.getAttribute('aria-expanded')).toBe('true')
      expect(getContent(entry.version)!.hidden).toBe(false)
    }

    await act(async () => { findBatchButton().click() })
    expect(findBatchButton().textContent).toBe('展开全部')
    for (const entry of older) {
      expect(getToggle(entry.version)!.getAttribute('aria-expanded')).toBe('false')
      expect(getContent(entry.version)!.hidden).toBe(true)
    }
    // 最新一条不受批量操作影响
    expect(getContent(CHANGELOG[0].version)!.hidden).toBe(false)
  })

  it('版本记录倒序且最新条目与 package.json 版本一致', () => {
    const versions = CHANGELOG.map((entry) => entry.version)
    expect(new Set(versions).size, '版本号不应重复').toBe(versions.length)

    const core = (version: string) => version.split('-')[0].split('.').map(Number)
    const compare = (a: number[], b: number[]) => {
      for (let k = 0; k < 3; k++) if (a[k] !== b[k]) return a[k] - b[k]
      return 0
    }
    for (let i = 1; i < versions.length; i++) {
      expect(
        compare(core(versions[i - 1]), core(versions[i])),
        `${versions[i - 1]} 应排在 ${versions[i]} 之前`,
      ).toBeGreaterThan(0)
    }

    // 关于页「最新」标注取 CHANGELOG[0]，必须与版本单一真源一致
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { version: string }
    expect(CHANGELOG[0].version).toBe(pkg.version)
  })
})
