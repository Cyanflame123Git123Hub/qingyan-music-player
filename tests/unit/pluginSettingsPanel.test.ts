/**
 * 插件设置面板真实 DOM 交互测试（C3 / C4 / C5）
 *
 * 使用 React createRoot 挂载 PluginSettingsPanel，验证：
 * - 健康汇总与核心插件不可停用；
 * - 数值配置失焦提交并 clamp 到 schema min/max、回车提交；
 * - 非核心插件启用 / 停用开关实时生效；
 * - 「移除」二次确认（取消 / 确认）、已移除内置插件「重新安装」并自动启用。
 */

import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Simulate } from 'react-dom/test-utils'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { PluginSettingsPanel } from '@/components/views/PluginSettingsPanel'
import { PluginManager } from '@/plugins/PluginManager'
import { registerBuiltinPlugins } from '@/plugins/registry'

declare global {
  // React 18+ act 需要该标记
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

function setInputValue(input: HTMLInputElement, value: string): void {
  // React 18 的 SyntheticEvent 模拟：直接走 React 事件系统，避免 happy-dom 原生 input 事件与 value tracker 的兼容问题
  Simulate.change(input, { target: { value } } as never)
}

function blurInput(input: HTMLInputElement): void {
  Simulate.blur(input)
}

describe('插件设置面板（真实 DOM）', () => {
  let container: HTMLDivElement
  let root: Root
  let pm: PluginManager

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    if (typeof (window as unknown as { HTMLIFrameElement?: unknown }).HTMLIFrameElement === 'undefined') {
      Object.defineProperty(window, 'HTMLIFrameElement', {
        value: class HTMLIFrameElement {},
        configurable: true,
      })
    }
    localStorage.clear()
    PluginManager['reset']()
    pm = PluginManager.getInstance()
    registerBuiltinPlugins(pm)
    // 核心插件 stats 由 restoreEnabled 自动启用；resume 手动启用；spectrum 保持未启用
    await pm.restoreEnabled()
    await pm.enable('resume')

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root.render(React.createElement(PluginSettingsPanel))
    })
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    localStorage.clear()
    PluginManager['reset']()
  })

  function configOf(id: string): Record<string, unknown> {
    return pm.getAllPlugins().find((p) => p.id === id)?.config ?? {}
  }

  it('渲染健康汇总、核心插件禁用与 configSchema 参数表单', () => {
    const text = container.textContent ?? ''
    expect(text).toContain('共 3 个插件')
    expect(text).toContain('已启用 2')
    expect(text).toContain('未启用 1')
    expect(text).toContain('频谱背景')
    expect(text).toContain('不透明度')

    const coreToggle = container.querySelector<HTMLInputElement>('#plugin-toggle-stats')!
    expect(coreToggle.disabled).toBe(true)
    expect(coreToggle.checked).toBe(true)

    const opacity = container.querySelector<HTMLInputElement>('#plugin-cfg-spectrum-background-opacity')!
    expect(opacity.value).toBe('0.35')
    const barCount = container.querySelector<HTMLInputElement>('#plugin-cfg-spectrum-background-barCount')!
    expect(barCount.value).toBe('72')
  })

  it('C3：数值配置失焦提交并 clamp 到 min/max', async () => {
    const opacity = container.querySelector<HTMLInputElement>('#plugin-cfg-spectrum-background-opacity')!
    await act(async () => {
      setInputValue(opacity, '1.5')
    })
    // 编辑中不立即写配置
    expect(configOf('spectrum-background').opacity).toBe(0.35)

    await act(async () => {
      blurInput(opacity)
    })
    expect(configOf('spectrum-background').opacity).toBe(0.9)
    expect(container.querySelector<HTMLInputElement>('#plugin-cfg-spectrum-background-opacity')!.value).toBe('0.9')

    // 低于下限的非法输入恢复原值
    const barCount = container.querySelector<HTMLInputElement>('#plugin-cfg-spectrum-background-barCount')!
    await act(async () => {
      setInputValue(barCount, '5')
    })
    await act(async () => {
      blurInput(barCount)
    })
    expect(configOf('spectrum-background').barCount).toBe(16)
  })

  it('C3：数值配置回车提交，空输入恢复原值', async () => {
    const barCount = container.querySelector<HTMLInputElement>('#plugin-cfg-spectrum-background-barCount')!
    await act(async () => {
      setInputValue(barCount, '100')
    })
    await act(async () => {
      Simulate.keyDown(barCount, { key: 'Enter' })
    })
    expect(configOf('spectrum-background').barCount).toBe(100)

    const next = container.querySelector<HTMLInputElement>('#plugin-cfg-spectrum-background-barCount')!
    await act(async () => {
      setInputValue(next, '')
    })
    await act(async () => {
      blurInput(next)
    })
    expect(configOf('spectrum-background').barCount).toBe(100)
    expect(container.querySelector<HTMLInputElement>('#plugin-cfg-spectrum-background-barCount')!.value).toBe('100')
  })

  it('C5：非核心插件启用开关实时生效并显示中间态', async () => {
    const toggle = container.querySelector<HTMLInputElement>('#plugin-toggle-spectrum-background')!
    expect(toggle.checked).toBe(false)
    await act(async () => {
      toggle.click()
    })
    expect(pm.isEnabled('spectrum-background')).toBe(true)
    expect(container.querySelector<HTMLInputElement>('#plugin-toggle-spectrum-background')!.checked).toBe(true)

    const enabledToggle = container.querySelector<HTMLInputElement>('#plugin-toggle-spectrum-background')!
    await act(async () => {
      enabledToggle.click()
    })
    expect(pm.isEnabled('spectrum-background')).toBe(false)
    expect(container.textContent).toContain('已停用')
  })

  it('C4：移除需二次确认，取消保留插件，确认移除后可从已移除列表重新安装并启用', async () => {
    const headerRowOf = (id: string) =>
      container.querySelector<HTMLInputElement>(`#plugin-toggle-${id}`)!.closest('div')!
    const findBtn = (row: HTMLElement, label: string) =>
      Array.from(row.querySelectorAll('button')).find((b) => b.textContent === label) ?? null

    // 1) 取消移除
    await act(async () => { findBtn(headerRowOf('spectrum-background'), '移除')!.click() })
    expect(container.textContent).toContain('确认移除')
    await act(async () => { findBtn(headerRowOf('spectrum-background'), '取消')!.click() })
    expect(pm.has('spectrum-background')).toBe(true)
    expect(container.textContent).not.toContain('确认移除')

    // 2) 确认移除
    await act(async () => { findBtn(headerRowOf('spectrum-background'), '移除')!.click() })
    await act(async () => { findBtn(headerRowOf('spectrum-background'), '确认移除')!.click() })
    expect(pm.has('spectrum-background')).toBe(false)
    expect(pm.isUninstalled('spectrum-background')).toBe(true)
    expect(container.textContent).toContain('已移除的内置插件')
    expect(container.textContent).toContain('已移除插件「频谱背景」')

    // 3) 重新安装并自动启用
    const reinstall = Array.from(container.querySelectorAll('button'))
      .find((b) => b.textContent === '重新安装')!
    await act(async () => { reinstall.click() })
    expect(pm.has('spectrum-background')).toBe(true)
    expect(pm.isEnabled('spectrum-background')).toBe(true)
    expect(container.textContent).toContain('已重新安装并启用「频谱背景」')
    expect(container.querySelector('#plugin-toggle-spectrum-background')).not.toBeNull()
    expect(container.querySelector('#plugin-cfg-spectrum-background-opacity')).not.toBeNull()
  })

  it('核心插件不提供移除按钮', () => {
    const row = container.querySelector<HTMLInputElement>('#plugin-toggle-stats')!.closest('div')!
    const removeBtn = Array.from(row.querySelectorAll('button')).find((b) => b.textContent === '移除')
    expect(removeBtn).toBeUndefined()
  })

  it('导出插件数据：打包配置并调用主进程保存，回显路径', async () => {
    pm.updatePluginConfig('spectrum-background', 'opacity', 0.55)
    const calls: unknown[] = []
    const prevApi = (window as unknown as { electronAPI?: unknown }).electronAPI
    ;(window as unknown as { electronAPI?: unknown }).electronAPI = {
      exportPluginData: async (pkg: unknown) => {
        calls.push(pkg)
        return '/tmp/plugin-data.json'
      },
    }
    try {
      const btn = Array.from(container.querySelectorAll('button'))
        .find((b) => b.textContent === '导出插件数据')!
      await act(async () => {
        btn.click()
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(calls).toHaveLength(1)
      const pkg = calls[0] as {
        format: string
        plugins: Array<{ id: string; config: Record<string, unknown> }>
      }
      expect(pkg.format).toBe('qy-plugin-data')
      expect(pkg.plugins.find((p) => p.id === 'spectrum-background')?.config).toEqual({ opacity: 0.55 })
      expect(container.textContent).toContain('已导出插件数据：/tmp/plugin-data.json')
    } finally {
      ;(window as unknown as { electronAPI?: unknown }).electronAPI = prevApi
    }
  })

  it('导入插件数据：读取 JSON 文件合并写入配置与存储，并提示跳过的插件', async () => {
    const pkg = {
      format: 'qy-plugin-data',
      version: 1,
      exportedAt: new Date().toISOString(),
      plugins: [
        { id: 'spectrum-background', config: { opacity: 0.75 }, storage: {} },
        {
          id: 'resume',
          config: {},
          storage: { resume: { songPath: '/a.mp3', position: 42, savedAt: 1 } },
        },
        { id: 'not-installed', config: { a: 1 }, storage: {} },
      ],
    }
    const file = { text: async () => JSON.stringify(pkg) }
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!
    Object.defineProperty(input, 'files', { value: [file], configurable: true })

    await act(async () => {
      Simulate.change(input)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(configOf('spectrum-background').opacity).toBe(0.75)
    expect(pm.getPlugin('resume')?.sandbox.storage.get('resume')).toEqual({
      songPath: '/a.mp3',
      position: 42,
      savedAt: 1,
    })
    expect(container.textContent).toContain('已导入插件数据：2 个插件')
    expect(container.textContent).toContain('跳过未安装插件 1 个')
  })
})
