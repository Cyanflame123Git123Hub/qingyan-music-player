/**
 * P3 打磨项运行时验证（§3.2 / R22）
 *
 * - R22：透明窗判定单一真源，条件化灰度抗锯齿不误伤 ClearType
 * - 插件沙盒 createElement 标签白名单：允许静态展示标签，拒绝脚本/外链/注入面
 */

import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { isTransparentWindow } from '@/utils/transparentWindow'
import { createSandbox, isAllowedElementTag, isSafeElementUrl, PluginStorage } from '@/plugins/sandbox'
import { forgetPluginStorageKey, syncPluginStorageKey } from '@/utils/pluginStorageIndex'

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

  it('B3：链接强制 noopener 并仅允许安全协议（拒绝 javascript:/data:/file:）', () => {
    const sandbox = createSandbox('link-plugin')
    const link = sandbox.createElement('a', '站点', 'https://example.com/docs')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('href')).toBe('https://example.com/docs')
    expect(sandbox.createElement('a', '邮件', 'mailto:hello@example.com').getAttribute('href'))
      .toBe('mailto:hello@example.com')
    expect(isSafeElementUrl('/relative/path', 'link')).toBe(true)
    for (const bad of ['javascript:alert(1)', 'data:text/html,<script>', 'file:///etc/passwd', 'vbscript:msgbox(1)', '//evil.example/x']) {
      expect(() => sandbox.createElement('a', 'x', bad)).toThrow(/Unsafe link URL/)
      expect(isSafeElementUrl(bad, 'link')).toBe(false)
    }
  })

  it('B3 加固：反斜杠 / 控制字符相对路径被拒绝（防止解析为协议相对外链）', () => {
    for (const bad of ['/\\evil.com', '/\t/evil.com', '/\n/evil.com']) {
      expect(isSafeElementUrl(bad, 'link')).toBe(false)
      expect(isSafeElementUrl(bad, 'image')).toBe(false)
    }
    const sandbox = createSandbox('url-hardening')
    expect(() => sandbox.createElement('a', 'x', '/\\evil.com')).toThrow(/Unsafe link URL/)
    expect(() => sandbox.createElement('img', undefined, '/\t/evil.com')).toThrow(/Unsafe image URL/)
    expect(isSafeElementUrl('./local/a.png', 'image')).toBe(true)
    expect(isSafeElementUrl('../up/a.png', 'link')).toBe(true)
    // 合法地址经 trim 后写入属性
    expect(sandbox.createElement('a', 'x', ' https://example.com/ ').getAttribute('href'))
      .toBe('https://example.com/')
  })

  it('B3：图片设置 no-referrer + lazy，仅允许 http/https（拒绝 data:/file:/blob:）', () => {
    const sandbox = createSandbox('img-plugin')
    const img = sandbox.createElement('img', undefined, 'https://example.com/a.png')
    expect(img.getAttribute('src')).toBe('https://example.com/a.png')
    expect(img.getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(img.getAttribute('loading')).toBe('lazy')
    expect(isSafeElementUrl('/local/cover.png', 'image')).toBe(true)
    // mailto 仅链接允许，图片不允许
    expect(isSafeElementUrl('mailto:a@b.com', 'link')).toBe(true)
    expect(isSafeElementUrl('mailto:a@b.com', 'image')).toBe(false)
    for (const bad of ['data:image/png;base64,AAAA', 'javascript:alert(1)', 'file:///c:/a.png', 'blob:https://example.com/x']) {
      expect(() => sandbox.createElement('img', undefined, bad)).toThrow(/Unsafe image URL/)
      expect(isSafeElementUrl(bad, 'image')).toBe(false)
    }
  })
})

describe('插件存储命名空间与键索引（A4）', () => {
  it('set/get/remove/keys/clear 仅作用于自身前缀，跨插件隔离', () => {
    const a = new PluginStorage('storage-test-a')
    const b = new PluginStorage('storage-test-b')
    const c = new PluginStorage('storage-test-c')
    a.clear(); b.clear(); c.clear()

    a.set('x', { n: 1 })
    a.set('y', [1, 2])
    b.set('x', 'other')
    expect(a.get('x')).toEqual({ n: 1 })
    expect(a.keys().sort()).toEqual(['x', 'y'])
    expect(b.keys()).toEqual(['x'])

    a.remove('x')
    expect(a.get('x')).toBeUndefined()
    expect(a.keys()).toEqual(['y'])

    a.clear()
    expect(a.keys()).toEqual([])
    expect(b.get('x')).toBe('other')
    b.clear(); c.clear()
  })

  it('惰性扫描既有关键，外部删除后 keys 自动裁剪失效索引，损坏 JSON 返回 undefined', () => {
    const c = new PluginStorage('storage-test-c2')
    localStorage.setItem('plugin:storage-test-c2.bad', '{not-json')
    localStorage.setItem('plugin:storage-test-c2.keep', JSON.stringify('ok'))
    expect(c.get('bad')).toBeUndefined()
    expect(c.keys().sort()).toEqual(['bad', 'keep'])

    // 外部删除后 keys() 从索引裁剪失效条目
    localStorage.removeItem('plugin:storage-test-c2.keep')
    expect(c.keys()).toEqual(['bad'])
  })

  it('A4：绕过 API 的外部写入可经 syncPluginStorageKey 登记；clear 兜底清理整个前缀', () => {
    const c = new PluginStorage('storage-test-c3')
    // 先建立索引（此时前缀下无键）
    expect(c.keys()).toEqual([])

    // 外部直接写入 + 显式登记 → keys() 可见
    const externalKey = 'plugin:storage-test-c3.external'
    localStorage.setItem(externalKey, JSON.stringify('ext'))
    syncPluginStorageKey(externalKey)
    expect(c.keys()).toEqual(['external'])

    // 未登记的外部写入：keys() 不知道，但 clear() 全量兜底会清掉整个前缀
    localStorage.setItem('plugin:storage-test-c3.bypass', JSON.stringify('x'))
    c.clear()
    expect(localStorage.getItem(externalKey)).toBeNull()
    expect(localStorage.getItem('plugin:storage-test-c3.bypass')).toBeNull()
    expect(c.keys()).toEqual([])
  })

  it('A4：外部删除后 forgetPluginStorageKey 取消索引登记', () => {
    const d = new PluginStorage('storage-test-c4')
    const fullKey = 'plugin:storage-test-c4.ext'
    localStorage.setItem(fullKey, JSON.stringify(1))
    syncPluginStorageKey(fullKey)
    expect(d.keys()).toEqual(['ext'])

    forgetPluginStorageKey(fullKey)
    expect(d.keys()).toEqual([])
    localStorage.removeItem(fullKey)
  })
})

describe('插件沙盒定时器与存储容错（沙箱审核修复）', () => {
  it('TimerTracker 同步与异步回调异常均被隔离（无未处理拒绝）', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let unhandled = 0
    const onUnhandled = () => { unhandled++ }
    process.on('unhandledRejection', onUnhandled)
    try {
      const sandbox = createSandbox('timer-isolation')
      sandbox.timers.setTimeout(() => { throw new Error('sync boom') }, 0)
      sandbox.timers.setTimeout(async () => {
        await Promise.resolve()
        throw new Error('async boom')
      }, 0)
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(unhandled).toBe(0)
      expect(warnSpy).toHaveBeenCalled()
      const logged = warnSpy.mock.calls.flat().map((arg) => {
        if (typeof arg === 'string') return arg
        if (arg && typeof arg === 'object' && 'message' in arg) {
          return String((arg as { message?: unknown }).message ?? '')
        }
        return ''
      })
      expect(logged.some((message) => message.includes('sync boom'))).toBe(true)
      expect(logged.some((message) => message.includes('async boom'))).toBe(true)
    } finally {
      process.off('unhandledRejection', onUnhandled)
      warnSpy.mockRestore()
    }
  })

  it('set(undefined / 函数 / Symbol) 不写入损坏键并清理旧值', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const s = new PluginStorage('storage-test-nonjson')
    s.clear()
    try {
      s.set('k', { ok: 1 })
      expect(s.get('k')).toEqual({ ok: 1 })
      s.set('k', undefined)
      expect(localStorage.getItem('plugin:storage-test-nonjson.k')).toBeNull()
      expect(s.get('k')).toBeUndefined()
      expect(s.keys()).not.toContain('k')

      s.set('fn', () => 1)
      s.set('sym', Symbol('x'))
      expect(localStorage.getItem('plugin:storage-test-nonjson.fn')).toBeNull()
      expect(localStorage.getItem('plugin:storage-test-nonjson.sym')).toBeNull()
      expect(s.keys()).toEqual([])
      expect(warnSpy).toHaveBeenCalled()
    } finally {
      warnSpy.mockRestore()
      s.clear()
    }
  })

  it('localStorage 异常时 remove / keys / clear 不向插件抛错', () => {
    const s = new PluginStorage('storage-test-robust')
    s.clear()
    s.set('a', 1)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const getSpy = vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
        throw new Error('denied')
      })
      expect(() => s.keys()).not.toThrow()
      getSpy.mockRestore()

      const rmSpy = vi.spyOn(localStorage, 'removeItem').mockImplementation(() => {
        throw new Error('denied')
      })
      expect(() => s.remove('a')).not.toThrow()
      expect(() => s.clear()).not.toThrow()
      rmSpy.mockRestore()

      // 恢复后仍可正常清理兜底
      s.clear()
      expect(s.keys()).toEqual([])
    } finally {
      warnSpy.mockRestore()
    }
  })
})
