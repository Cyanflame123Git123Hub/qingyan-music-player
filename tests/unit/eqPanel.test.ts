/**
 * EqPanel 与播放引擎约束同步测试
 *
 * - mpv 引擎直通档 / 独占下 EQ 被旁路：启用开关、预设与滑条全部禁用并给出旁路说明；
 * - 回落旧 Web Audio 引擎后，mpv 输出策略不应再误锁 EQ。
 */

import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { EqPanel } from '@/components/layout/EqPanel'
import { useAudioStore } from '@/stores/audioStore'
import { useSettingsStore } from '@/stores/settingsStore'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

describe('EqPanel 引擎约束同步', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    if (typeof (window as unknown as { HTMLIFrameElement?: unknown }).HTMLIFrameElement === 'undefined') {
      Object.defineProperty(window, 'HTMLIFrameElement', {
        value: class HTMLIFrameElement {},
        configurable: true,
      })
    }
    useAudioStore.setState({
      eqEnabled: false,
      eqPreset: 'default',
      eqBands: Array.from({ length: 10 }, (_, i) => ({ frequency: i, gain: 0 })),
    })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    container.remove()
  })

  it('mpv 直通档下锁定 EQ 启用、预设与滑条并提示已旁路', async () => {
    useSettingsStore.setState({ audioEngine: 'mpv', mpvDirectMode: true, mpvAudioOutput: {} })
    await act(async () => { root.render(React.createElement(EqPanel)) })
    const enable = container.querySelector('input[aria-label="启用均衡器"]') as HTMLInputElement
    expect(enable.disabled).toBe(true)
    const presets = [...container.querySelectorAll('button')] as HTMLButtonElement[]
    expect(presets.length).toBe(8)
    expect(presets.every((b) => b.disabled)).toBe(true)
    const sliders = [...container.querySelectorAll('input[type="range"]')] as HTMLInputElement[]
    expect(sliders.every((s) => s.disabled)).toBe(true)
    expect(container.textContent).toContain('EQ 已旁路')
  })

  it('切回旧引擎后不继承 mpv 直通档锁定', async () => {
    useSettingsStore.setState({ audioEngine: 'legacy', mpvDirectMode: true, mpvAudioOutput: { exclusive: true } })
    await act(async () => { root.render(React.createElement(EqPanel)) })
    const enable = container.querySelector('input[aria-label="启用均衡器"]') as HTMLInputElement
    expect(enable.disabled).toBe(false)
    const presets = [...container.querySelectorAll('button')] as HTMLButtonElement[]
    expect(presets.some((b) => b.disabled)).toBe(false)
    expect(container.textContent).not.toContain('EQ 已旁路')
  })
})
