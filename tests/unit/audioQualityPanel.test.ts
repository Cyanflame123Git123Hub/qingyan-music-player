/**
 * 音质设置面板组件测试（E2）
 *
 * 验证「音质与输出」区块真实挂载后：
 * - 输出设备/独占/直通档/位深/采样率/频谱开关控件齐全；
 * - 直通档开启后独占开关禁用且状态收敛，切回旧引擎时隐藏 mpv 控件。
 */

import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { AudioQualitySection } from '@/components/views/AudioQualitySection'
import { useSettingsStore } from '@/stores/settingsStore'
import { useAudioStore } from '@/stores/audioStore'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

describe('音质与输出设置面板', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    // happy-dom 未实现 HTMLIFrameElement，React 18 commit 阶段 instanceof 会抛错
    if (typeof (window as unknown as { HTMLIFrameElement?: unknown }).HTMLIFrameElement === 'undefined') {
      Object.defineProperty(window, 'HTMLIFrameElement', {
        value: class HTMLIFrameElement {},
        configurable: true,
      })
    }
    localStorage.clear()
    useSettingsStore.setState({
      audioEngine: 'mpv',
      mpvAudioOutput: {},
      mpvDirectMode: false,
      mpvSpectrumEnabled: true,
    })
    useAudioStore.setState({ eqEnabled: false, crossfadeDuration: 0 })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => { root.render(React.createElement(AudioQualitySection)) })
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    container.remove()
  })

  it('渲染引擎、直通档、独占、设备、位深、采样率与实时频谱开关', () => {
    expect(container.querySelector('select[aria-label="播放引擎"]')).toBeTruthy()
    expect(container.querySelector('select[aria-label="输出设备"]')).toBeTruthy()
    expect(container.querySelector('select[aria-label="输出位深"]')).toBeTruthy()
    expect(container.querySelector('select[aria-label="输出采样率"]')).toBeTruthy()
    const checkboxes = [...container.querySelectorAll('input[type="checkbox"]')]
    expect(checkboxes).toHaveLength(3) // 直通档 / 独占 / 实时频谱
  })

  it('勾选直通档后独占自动开启且锁定，切回旧引擎隐藏 mpv 控件', async () => {
    const checkboxes = [...container.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[]
    await act(async () => {
      checkboxes[0].click()
    })
    expect(useSettingsStore.getState().mpvDirectMode).toBe(true)

    const exclusive = [...container.querySelectorAll('input[type="checkbox"]')][1] as HTMLInputElement
    expect(exclusive.checked).toBe(true)
    expect(exclusive.disabled).toBe(true)

    await act(async () => {
      const select = container.querySelector('select[aria-label="播放引擎"]') as HTMLSelectElement
      select.value = 'legacy'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(useSettingsStore.getState().audioEngine).toBe('legacy')
    expect(container.querySelector('select[aria-label="输出设备"]')).toBeNull()
  })
})
