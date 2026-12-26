/**
 * P3 打磨项运行时验证（§3.2 / R22）
 *
 * - R22：透明窗判定单一真源，条件化灰度抗锯齿不误伤 ClearType
 * - 插件沙盒 createElement 标签白名单：允许静态展示标签，拒绝脚本/外链/注入面
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { isTransparentWindow } from '@/utils/transparentWindow'
import { createSandbox, isAllowedElementTag } from '@/plugins/sandbox'

describe('R22 透明窗抗锯齿条件化', () => {
  it('仅动态背景且非极简模式视为透明窗', () => {
    expect(isTransparentWindow(false, true, false)).toBe(true)
    expect(isTransparentWindow(false, false, true)).toBe(true)
    expect(isTransparentWindow(false, true, true)).toBe(true)
    expect(isTransparentWindow(false, false, false)).toBe(false)
    expect(isTransparentWindow(true, true, true)).toBe(false)
  })

  it('CSS 仅对 data-transparent-bg 开启 antialiased，全局不再关闭 ClearType', () => {
    const css = readFileSync(resolve(__dirname, '../../src/renderer/index.css'), 'utf-8')
    expect(css).toContain("body[data-transparent-bg='true']")
    expect(css).not.toMatch(/html,\s*body,\s*#root\s*\{[^}]*-webkit-font-smoothing:\s*antialiased/)
  })

  it('迷你窗与桌面背景窗入口标记透明窗', () => {
    for (const entry of ['mini.tsx', 'desktop-background.tsx']) {
      const code = readFileSync(resolve(__dirname, `../../src/renderer/${entry}`), 'utf-8')
      expect(code).toContain("document.body.dataset.transparentBg = 'true'")
    }
  })
})

describe('插件沙盒标签白名单（§3.2 P3）', () => {
  it('允许常见静态展示标签，大小写与空白归一化', () => {
    for (const tag of ['div', 'SPAN', '  p ', 'canvas', 'img', 'section', 'li']) {
      expect(isAllowedElementTag(tag)).toBe(true)
    }
  })

  it('拒绝可执行/外链/注入面标签', () => {
    for (const tag of [
      'script', 'iframe', 'object', 'embed', 'link', 'style', 'meta', 'base',
      'form', 'input', 'svg', 'foreignObject', 'template', 'audio', 'video',
    ]) {
      expect(isAllowedElementTag(tag)).toBe(false)
    }
  })

  it('createElement 放行白名单标签并写入 textContent，拒绝危险标签抛错', () => {
    const sandbox = createSandbox('test-plugin')
    const el = sandbox.createElement('DIV', '安全文本')
    expect(el.tagName.toLowerCase()).toBe('div')
    expect(el.textContent).toBe('安全文本')
    expect(() => sandbox.createElement('script', 'alert(1)')).toThrow(/Disallowed element tag/)
    expect(() => sandbox.createElement('iframe')).toThrow(/Disallowed element tag/)
  })
})
