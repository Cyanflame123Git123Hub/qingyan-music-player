/**
 * 关于页手动检查更新 UI 测试
 */

import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { AboutView } from '@/components/views/AboutView'
import type { ElectronAPI } from '@/types'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const appInfo = {
  version: '2.5.5',
  name: '青焰音乐日记',
  electron: '44.0.0',
  chrome: '140.0.0',
  node: '22.0.0',
  platform: 'win32',
  arch: 'x64',
  runtimeVersion: '2.5.5',
}

describe('关于页检查更新', () => {
  let container: HTMLDivElement
  let root: Root
  const checkForUpdates = vi.fn()
  const openExternal = vi.fn(async () => true)

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    // happy-dom 未实现 HTMLIFrameElement，补齐空构造器避免 React commit 阶段抛错
    if (typeof (window as unknown as { HTMLIFrameElement?: unknown }).HTMLIFrameElement === 'undefined') {
      Object.defineProperty(window, 'HTMLIFrameElement', {
        value: class HTMLIFrameElement {},
        configurable: true,
      })
    }
    checkForUpdates.mockReset()
    openExternal.mockClear()
    window.electronAPI = {
      getAppInfo: vi.fn(async () => appInfo),
      checkForUpdates,
      openExternal,
    } as unknown as ElectronAPI
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root.render(React.createElement(AboutView))
      await Promise.resolve()
    })
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    container.remove()
  })

  function findButton(text: string) {
    return Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(text))
  }

  it('版本、检查更新按钮与结果位于同一行容器，运行环境信息仍在下方网格', async () => {
    checkForUpdates.mockResolvedValue({
      status: 'up-to-date',
      currentVersion: appInfo.version,
      latestVersion: appInfo.version,
      releaseUrl: 'https://github.com/Cyanflame123Git123Hub/qingyan-music-player/releases',
    })
    const button = findButton('检查更新')!
    await act(async () => {
      button.click()
      await Promise.resolve()
      await Promise.resolve()
    })

    const row = container.querySelector('[data-testid="version-update-row"]')
    expect(row).not.toBeNull()
    expect(row?.textContent).toContain(`版本 ${appInfo.version}`)
    expect(row?.contains(button)).toBe(true)
    expect(row?.textContent).toContain(`已是最新版本（v${appInfo.version}）`)
    expect(row?.textContent).not.toContain('构建平台')
  })

  it('按钮可见并展示新版本', async () => {
    checkForUpdates.mockResolvedValue({
      status: 'update-available',
      currentVersion: '2.5.5',
      latestVersion: '2.5.6',
      releaseUrl: 'https://github.com/Cyanflame123Git123Hub/qingyan-music-player/releases/tag/v2.5.6',
      publishedAt: null,
    })
    const btn = findButton('检查更新') as HTMLButtonElement | undefined
    expect(btn).toBeTruthy()
    expect(btn!.disabled).toBe(false)
    await act(async () => {
      btn!.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(checkForUpdates).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain('发现新版本 v2.5.6')
    const download = findButton('前往下载')
    expect(download).toBeTruthy()
    await act(async () => { download!.click() })
    expect(openExternal).toHaveBeenCalled()
  })

  it('当前版本高于最新发布版时明确展示两个版本', async () => {
    checkForUpdates.mockResolvedValue({
      status: 'up-to-date',
      currentVersion: '2.5.5',
      latestVersion: '2.5.4',
      releaseUrl: 'https://github.com/Cyanflame123Git123Hub/qingyan-music-player/releases',
    })
    const btn = findButton('检查更新') as HTMLButtonElement | undefined
    await act(async () => {
      btn!.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(container.textContent).toContain('当前版本 v2.5.5 高于最新发布版 v2.5.4')
    expect(container.textContent).not.toContain('已是最新版本（v2.5.4）')
  })

  it('失败时展示错误提示', async () => {
    checkForUpdates.mockResolvedValue({
      status: 'error',
      currentVersion: '2.5.5',
      message: '无法连接更新服务，请检查网络后重试',
    })
    const btn = findButton('检查更新') as HTMLButtonElement | undefined
    await act(async () => {
      btn!.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(container.textContent).toContain('无法连接更新服务')
  })
})
