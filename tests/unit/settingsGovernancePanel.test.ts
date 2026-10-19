/**
 * 设置页“数据治理”面板组件测试
 *
 * 验证：
 * - 面板真实挂载后渲染 7 条清理规则与指标卡；
 * - 点击规则复选框会写入 governanceStore，并持久化到 localStorage；
 * - 配置面板与后续清理动作共用同一 store，不存在“UI 改了但引擎读不到”的分叉。
 */

import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { SettingsView } from '@/components/views/SettingsView'
import {
  GOVERNANCE_CONFIG_STORAGE_KEY,
  useGovernanceStore,
  _resetGovernanceScheduler,
} from '@/stores/governanceStore'
import { CLEANUP_RULE_META, cloneDefaultConfig } from '@/services/governance/config'

declare global {
  // React 18 的 act 需要该标记，否则会打印“not wrapped in act”警告
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

describe('设置页数据治理面板', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    // happy-dom 未实现 HTMLIFrameElement，React 18 的 commit 阶段会执行
    // `element instanceof win.HTMLIFrameElement` 并因右侧非对象抛错，这里补齐空构造器。
    if (typeof (window as unknown as { HTMLIFrameElement?: unknown }).HTMLIFrameElement === 'undefined') {
      Object.defineProperty(window, 'HTMLIFrameElement', {
        value: class HTMLIFrameElement {},
        configurable: true,
      })
    }
    localStorage.clear()
    _resetGovernanceScheduler()
    useGovernanceStore.setState({
      config: cloneDefaultConfig(),
      initialized: false,
      isRunning: false,
      lastReport: null,
      lastRunAt: null,
      logs: [],
      error: null,
    })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root.render(React.createElement(SettingsView))
    })
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    _resetGovernanceScheduler()
  })

  it('渲染数据治理区块与全部 7 条规则', () => {
    const text = container.textContent ?? ''
    expect(text).toContain('数据治理')
    expect(text).toContain('实时数据更新')
    expect(text).toContain('周期检测')
    expect(text).toContain('清理规则')
    expect(text).toContain('数据过期阈值')
    for (const meta of Object.values(CLEANUP_RULE_META)) {
      expect(text).toContain(meta.label)
    }
    expect(container.textContent).toContain('硬性指标')
  })

  it('点击规则复选框会更新 store 并持久化到 localStorage', async () => {
    const labels = Array.from(container.querySelectorAll('label'))
    const target = labels.find((label) => label.textContent?.includes('失效文件条目'))
    expect(target).toBeTruthy()
    const checkbox = target!.querySelector('input[type="checkbox"]') as HTMLInputElement
    expect(checkbox.checked).toBe(true)

    await act(async () => {
      checkbox.click()
    })

    expect(useGovernanceStore.getState().config.rules.missing_file.enabled).toBe(false)
    const raw = localStorage.getItem(GOVERNANCE_CONFIG_STORAGE_KEY)
    expect(raw).toBeTruthy()
    const persisted = JSON.parse(raw as string)
    expect(persisted.rules.missing_file.enabled).toBe(false)
    // 其余规则不受影响
    expect(persisted.rules.duplicate_song.enabled).toBe(true)
  })
})
