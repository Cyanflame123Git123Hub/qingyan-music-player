/**
 * 插件 UI 联动 hooks 真实 DOM 测试（C7）
 *
 * - usePluginEvent：组件挂载后订阅插件事件总线、收到宿主事件、卸载自动退订；
 * - usePlayStatsVersion：核心播放统计变化时通过 useSyncExternalStore 触发组件重渲染。
 */

import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { usePluginEvent } from '@/hooks/usePluginEvent'
import { usePlayStatsVersion } from '@/hooks/usePlayStatsVersion'
import { PluginManager } from '@/plugins/PluginManager'
import { SystemEvent } from '@/plugins/interfaces'
import { __resetPlayStatsForTest, getPlayStatsVersion, resetPlayStats } from '@/services/playStats'

declare global {
  // React 18+ act 需要该标记
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

describe('插件 UI hooks 真实 DOM 联动', () => {
  let container: HTMLDivElement
  let root: Root
  let pm: PluginManager

  beforeEach(() => {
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
    __resetPlayStatsForTest()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    __resetPlayStatsForTest()
    PluginManager['reset']()
    localStorage.clear()
  })

  it('usePluginEvent 挂载即订阅并收到事件，卸载后自动退订', async () => {
    const received: unknown[] = []
    function Probe() {
      usePluginEvent(SystemEvent.PLUGIN_CONFIG_CHANGED, (data) => { received.push(data) })
      return React.createElement('div', null, 'probe')
    }

    await act(async () => {
      root.render(React.createElement(Probe))
    })
    expect(pm.hasSubscribers(SystemEvent.PLUGIN_CONFIG_CHANGED)).toBe(true)

    await act(async () => {
      pm.emit(SystemEvent.PLUGIN_CONFIG_CHANGED, { pluginId: 'x', key: 'k' })
    })
    expect(received).toEqual([{ pluginId: 'x', key: 'k' }])

    // 卸载后自动退订，再广播不再收到
    await act(async () => {
      root.unmount()
    })
    expect(pm.hasSubscribers(SystemEvent.PLUGIN_CONFIG_CHANGED)).toBe(false)
    pm.emit(SystemEvent.PLUGIN_CONFIG_CHANGED, { pluginId: 'x' })
    expect(received).toHaveLength(1)
    // 为 afterEach 重新准备一个空 root
    root = createRoot(container)
  })

  it('usePlayStatsVersion 在核心统计变化时触发组件重渲染', async () => {
    function Probe() {
      const version = usePlayStatsVersion()
      return React.createElement('div', { id: 'stats-version' }, String(version))
    }

    await act(async () => {
      root.render(React.createElement(Probe))
    })
    const before = container.querySelector('#stats-version')!.textContent
    expect(before).toBe(String(getPlayStatsVersion()))

    await act(async () => {
      resetPlayStats()
    })
    const after = container.querySelector('#stats-version')!.textContent
    expect(Number(after)).toBeGreaterThan(Number(before))
  })
})
