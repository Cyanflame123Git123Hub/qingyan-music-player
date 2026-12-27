/**
 * AutoUpdateBanner 自动更新横幅
 *
 * 守门点：
 * - 默认 disabled / 检查中 / 下载中 / 失败 均不渲染（不打扰）
 * - available：提示新版本，点「查看」切到关于页
 * - downloaded：提示已下载，点「重启并安装」调用安装接口
 * - 用户关闭后本会话不再渲染
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { AutoUpdateBanner } from '@/components/AutoUpdateBanner'
import { useUIStore } from '@/stores/uiStore'
import { useSettingsStore } from '@/stores/settingsStore'
import type { AutoUpdateState, ElectronAPI } from '@/types'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const DISABLED: AutoUpdateState = { status: 'disabled', currentVersion: '2.5.29', disabledReason: '未开启' }

describe('AutoUpdateBanner', () => {
  let container: HTMLDivElement
  let root: Root
  const installAutoUpdate = vi.fn()

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    if (typeof (window as unknown as { HTMLIFrameElement?: unknown }).HTMLIFrameElement === 'undefined') {
      Object.defineProperty(window, 'HTMLIFrameElement', {
        value: class HTMLIFrameElement {},
        configurable: true,
      })
    }
    installAutoUpdate.mockReset()
    installAutoUpdate.mockResolvedValue(true)
    window.electronAPI = { installAutoUpdate } as unknown as ElectronAPI
    // 横幅显隐由独立「更新提醒」设置控制：测试中默认开启，另设用例验证关闭时隐藏
    useSettingsStore.setState({ updateReminderEnabled: true })
    useUIStore.setState({ autoUpdate: DISABLED, autoUpdateDismissed: false, activeTab: 'library' })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
      useUIStore.setState({ autoUpdate: DISABLED, autoUpdateDismissed: false, activeTab: null })
      useSettingsStore.setState({ updateReminderEnabled: false })
    })
    container.remove()
  })

  async function render(state: AutoUpdateState, dismissed = false) {
    await act(async () => {
      useUIStore.setState({ autoUpdate: state, autoUpdateDismissed: dismissed })
      root.render(React.createElement(AutoUpdateBanner))
    })
  }

  function findButton(text: string) {
    return Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(text))
  }

  it('disabled / checking / downloading / error：不渲染', async () => {
    for (const state of [
      DISABLED,
      { status: 'checking', currentVersion: '2.5.29' } as AutoUpdateState,
      { status: 'downloading', currentVersion: '2.5.29', version: '2.6.0', percent: 10 } as AutoUpdateState,
      { status: 'error', currentVersion: '2.5.29', error: 'x' } as AutoUpdateState,
    ]) {
      await render(state)
      expect(container.innerHTML).toBe('')
    }
  })

  it('available：提示新版本，点「查看」切到关于页', async () => {
    await render({ status: 'available', currentVersion: '2.5.29', version: '2.6.0' })
    expect(container.textContent).toContain('发现新版本 v2.6.0（当前 v2.5.29）')
    const view = findButton('查看')
    expect(view).toBeTruthy()
    await act(async () => { view!.click() })
    expect(useUIStore.getState().activeTab).toBe('about')
  })

  it('「更新提醒」关闭时：即使自动更新发现新版本也不渲染横幅', async () => {
    await act(async () => {
      useSettingsStore.setState({ updateReminderEnabled: false })
    })
    await render({ status: 'available', currentVersion: '2.5.29', version: '2.6.0' })
    expect(container.innerHTML).toBe('')
  })

  it('「更新提醒」关闭但新版本已下载：仍提示重启并安装（用户主动下载的结果）', async () => {
    await act(async () => {
      useSettingsStore.setState({ updateReminderEnabled: false })
    })
    await render({ status: 'downloaded', currentVersion: '2.5.29', version: '2.6.0', percent: 100 })
    expect(container.textContent).toContain('新版本 v2.6.0 已下载，重启后生效')
    expect(findButton('重启并安装')).toBeTruthy()
  })

  it('downloaded：提示已下载，点「重启并安装」调用安装接口并防重复点击', async () => {
    installAutoUpdate.mockResolvedValue(true)
    await render({ status: 'downloaded', currentVersion: '2.5.29', version: '2.6.0', percent: 100 })
    expect(container.textContent).toContain('新版本 v2.6.0 已下载，重启后生效')
    const install = findButton('重启并安装')
    expect(install).toBeTruthy()
    await act(async () => {
      install!.click()
      await Promise.resolve()
    })
    expect(installAutoUpdate).toHaveBeenCalledTimes(1)
    // 触发中按钮改为「正在安装…」，再次点击不再重复调用
    const installing = findButton('正在安装…')
    expect(installing).toBeTruthy()
    await act(async () => {
      installing!.click()
      await Promise.resolve()
    })
    expect(installAutoUpdate).toHaveBeenCalledTimes(1)
  })

  it('downloaded：安装未触发（返回 false）时恢复可点', async () => {
    installAutoUpdate.mockResolvedValue(false)
    await render({ status: 'downloaded', currentVersion: '2.5.29', version: '2.6.0', percent: 100 })
    const install = findButton('重启并安装') as HTMLButtonElement
    await act(async () => {
      install.click()
      await Promise.resolve()
    })
    expect(findButton('重启并安装')).toBeTruthy()
    expect(installAutoUpdate).toHaveBeenCalledTimes(1)
  })

  it('停留在关于页时隐藏横幅（避免与状态行重复提示）', async () => {
    await act(async () => {
      useUIStore.setState({ activeTab: 'about' })
    })
    await render({ status: 'available', currentVersion: '2.5.29', version: '2.6.0' })
    expect(container.innerHTML).toBe('')

    await act(async () => {
      useUIStore.setState({ activeTab: 'library' })
    })
    expect(container.textContent).toContain('发现新版本 v2.6.0')
  })

  it('缺少版本号时文案降级，不出现空版本号', async () => {
    await render({ status: 'available', currentVersion: '2.5.29' })
    expect(container.textContent).toContain('发现新版本（当前 v2.5.29）')
    expect(container.textContent).not.toContain('v（')
    await render({ status: 'downloaded', currentVersion: '2.5.29', percent: 100 })
    expect(container.textContent).toContain('新版本已下载，重启后生效')
  })

  it('关闭后不再渲染；新版本号出现后重新允许（由 uiStore 控制）', async () => {
    await render({ status: 'available', currentVersion: '2.5.29', version: '2.6.0' })
    await act(async () => {
      useUIStore.getState().dismissAutoUpdate()
    })
    expect(container.innerHTML).toBe('')

    await act(async () => {
      useUIStore.getState().setAutoUpdate({ status: 'available', currentVersion: '2.5.29', version: '2.6.1' })
    })
    expect(container.textContent).toContain('发现新版本 v2.6.1')
  })
})
