/**
 * 关于页自动更新状态 UI 测试
 *
 * 守门点：
 * - 默认 disabled 时整块不渲染，保持原手动「检查更新」链路（GitHub 只读查询）
 * - 启用后按状态渲染可操作项：available→下载更新 / downloading→进度条 / downloaded→重启并安装 / error→文案
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { AboutView } from '@/components/views/AboutView'
import { useUIStore } from '@/stores/uiStore'
import type { AutoUpdateState, ElectronAPI } from '@/types'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const appInfo = {
  version: '2.5.29',
  name: '青焰音乐日记',
  electron: '44.0.0',
  chrome: '140.0.0',
  node: '22.0.0',
  platform: 'win32',
  arch: 'x64',
  runtimeVersion: '2.5.29',
}

const DISABLED: AutoUpdateState = {
  status: 'disabled',
  currentVersion: '2.5.29',
  disabledReason: '自动更新未开启（需设置 MUSIC_PLAYER_ENABLE_AUTO_UPDATE=1）',
}

describe('关于页自动更新状态', () => {
  let container: HTMLDivElement
  let root: Root
  const checkForUpdates = vi.fn()
  const checkAutoUpdate = vi.fn()
  const downloadAutoUpdate = vi.fn()
  const installAutoUpdate = vi.fn()

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    if (typeof (window as unknown as { HTMLIFrameElement?: unknown }).HTMLIFrameElement === 'undefined') {
      Object.defineProperty(window, 'HTMLIFrameElement', {
        value: class HTMLIFrameElement {},
        configurable: true,
      })
    }
    checkForUpdates.mockReset()
    checkAutoUpdate.mockReset()
    downloadAutoUpdate.mockReset()
    installAutoUpdate.mockReset()
    downloadAutoUpdate.mockResolvedValue({ status: 'downloading', currentVersion: '2.5.29', version: '2.6.0', percent: 0 })
    installAutoUpdate.mockResolvedValue(true)
    window.electronAPI = {
      getAppInfo: vi.fn(async () => appInfo),
      checkForUpdates,
      checkAutoUpdate,
      downloadAutoUpdate,
      installAutoUpdate,
      openExternal: vi.fn(async () => true),
    } as unknown as ElectronAPI
    useUIStore.setState({ autoUpdate: DISABLED, autoUpdateDismissed: false, updateNotice: null, updateNoticeDismissed: false })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    container.remove()
    useUIStore.setState({ autoUpdate: DISABLED, autoUpdateDismissed: false, updateNotice: null, updateNoticeDismissed: false })
  })

  async function render(initial?: AutoUpdateState) {
    if (initial) useUIStore.setState({ autoUpdate: initial })
    await act(async () => {
      root.render(React.createElement(AboutView))
      await Promise.resolve()
    })
  }

  function findButton(text: string) {
    return Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(text))
  }

  it('默认 disabled：不渲染自动更新状态行，检查更新仍走手动查询', async () => {
    checkForUpdates.mockResolvedValue({
      status: 'up-to-date',
      currentVersion: appInfo.version,
      latestVersion: appInfo.version,
      releaseUrl: 'https://github.com/Cyanflame123Git123Hub/qingyan-music-player/releases',
    })
    await render()
    expect(container.querySelector('[data-testid="auto-update-row"]')).toBeNull()

    await act(async () => {
      findButton('检查更新')!.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(checkForUpdates).toHaveBeenCalledTimes(1)
    expect(checkAutoUpdate).not.toHaveBeenCalled()
  })

  it('手动检查发现新版本：同步写入全局更新提醒（离开关于页后顶部横幅可提示）', async () => {
    checkForUpdates.mockResolvedValue({
      status: 'update-available',
      currentVersion: appInfo.version,
      latestVersion: '2.6.0',
      releaseUrl: 'https://github.com/Cyanflame123Git123Hub/qingyan-music-player/releases/tag/v2.6.0',
      publishedAt: null,
    })
    await render()
    await act(async () => {
      findButton('检查更新')!.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    const notice = useUIStore.getState().updateNotice
    expect(notice?.status).toBe('update-available')
    if (notice?.status === 'update-available') expect(notice.latestVersion).toBe('2.6.0')
    expect(useUIStore.getState().updateNoticeDismissed).toBe(false)
  })

  it('从顶部更新提醒进入：无需再点检查即展示新版本与前往下载', async () => {
    useUIStore.setState({
      updateNotice: {
        status: 'update-available',
        currentVersion: '2.5.29',
        latestVersion: '2.6.0',
        releaseUrl: 'https://github.com/Cyanflame123Git123Hub/qingyan-music-player/releases/tag/v2.6.0',
        publishedAt: null,
      },
    })
    await render()
    const row = container.querySelector('[data-testid="version-update-row"]')
    expect(row?.textContent).toContain('发现新版本 v2.6.0（当前 v2.5.29）')
    expect(findButton('前往下载')).toBeTruthy()
  })

  it('available：展示新版本并可触发下载', async () => {
    await render({ status: 'available', currentVersion: '2.5.29', version: '2.6.0' })
    const row = container.querySelector('[data-testid="auto-update-row"]')
    expect(row?.textContent).toContain('发现新版本 v2.6.0（当前 v2.5.29）')
    const download = findButton('下载更新')
    expect(download).toBeTruthy()
    await act(async () => {
      download!.click()
      await Promise.resolve()
    })
    expect(downloadAutoUpdate).toHaveBeenCalledTimes(1)
  })

  it('downloading：展示进度与 aria 进度条，检查按钮禁用并改文案为正在下载', async () => {
    await render({ status: 'downloading', currentVersion: '2.5.29', version: '2.6.0', percent: 42.4 })
    const row = container.querySelector('[data-testid="auto-update-row"]')
    expect(row?.textContent).toContain('正在下载 v2.6.0（42%）')
    const bar = container.querySelector('[role="progressbar"]')
    expect(bar?.getAttribute('aria-valuenow')).toBe('42')
    const check = findButton('正在下载…') as HTMLButtonElement | undefined
    expect(check).toBeTruthy()
    expect(check!.disabled).toBe(true)
  })

  it('downloaded：展示重启并安装并可触发安装；触发中防重复点击；检查更新按钮禁用且不改写状态', async () => {
    installAutoUpdate.mockResolvedValue(true)
    await render({ status: 'downloaded', currentVersion: '2.5.29', version: '2.6.0', percent: 100 })
    const row = container.querySelector('[data-testid="auto-update-row"]')
    expect(row?.textContent).toContain('新版本 v2.6.0 已下载')
    const check = findButton('检查更新') as HTMLButtonElement | undefined
    expect(check).toBeTruthy()
    expect(check!.disabled).toBe(true)
    expect(check!.title).toContain('重启并安装')
    const install = findButton('重启并安装') as HTMLButtonElement
    expect(install).toBeTruthy()
    await act(async () => {
      install.click()
      await Promise.resolve()
    })
    expect(installAutoUpdate).toHaveBeenCalledTimes(1)
    const installing = findButton('正在安装…') as HTMLButtonElement
    expect(installing?.disabled).toBe(true)
    await act(async () => {
      installing.click()
      await Promise.resolve()
    })
    expect(installAutoUpdate).toHaveBeenCalledTimes(1)
    expect(checkAutoUpdate).not.toHaveBeenCalled()
  })

  it('downloaded：安装未触发（返回 false）时按钮恢复可点', async () => {
    installAutoUpdate.mockResolvedValue(false)
    await render({ status: 'downloaded', currentVersion: '2.5.29', version: '2.6.0', percent: 100 })
    const install = findButton('重启并安装') as HTMLButtonElement
    await act(async () => {
      install.click()
      await Promise.resolve()
    })
    const restored = findButton('重启并安装') as HTMLButtonElement
    expect(restored).toBeTruthy()
    expect(restored.disabled).toBe(false)
  })

  it('available：缺少版本号时文案降级，不出现空版本号', async () => {
    await render({ status: 'available', currentVersion: '2.5.29' })
    const row = container.querySelector('[data-testid="auto-update-row"]')
    expect(row?.textContent).toContain('发现新版本（当前 v2.5.29）')
    expect(row?.textContent).not.toContain('v（')
  })

  it('downloaded+error：安装失败保留安装按钮并展示失败原因', async () => {
    await render({ status: 'downloaded', currentVersion: '2.5.29', version: '2.6.0', percent: 100, error: 'installer missing' })
    const row = container.querySelector('[data-testid="auto-update-row"]')
    expect(row?.textContent).toContain('安装失败：installer missing')
    expect(findButton('重启并安装')).toBeTruthy()
  })

  it('error：展示本地化的失败原因（原文在 title）并提供重试', async () => {
    checkAutoUpdate.mockResolvedValue({ status: 'checking', currentVersion: '2.5.29' })
    await render({ status: 'error', currentVersion: '2.5.29', error: 'net::ERR_INTERNET_DISCONNECTED' })
    const row = container.querySelector('[data-testid="auto-update-row"]')
    expect(row?.textContent).toContain('更新失败：网络连接失败，请检查网络后重试')
    const alert = row?.querySelector('[role="alert"]')
    expect(alert?.getAttribute('title')).toBe('net::ERR_INTERNET_DISCONNECTED')
    const retry = findButton('重试')
    expect(retry).toBeTruthy()
    await act(async () => {
      retry!.click()
      await Promise.resolve()
    })
    expect(checkAutoUpdate).toHaveBeenCalledTimes(1)
  })

  it('error：未命中映射的原文保留展示', async () => {
    await render({ status: 'error', currentVersion: '2.5.29', error: 'boom' })
    const row = container.querySelector('[data-testid="auto-update-row"]')
    expect(row?.textContent).toContain('更新失败：boom')
  })

  it('a11y：非进度状态带 role=status，错误带 role=alert，下载进度文本不对读屏播报', async () => {
    await render({ status: 'available', currentVersion: '2.5.29', version: '2.6.0' })
    expect(container.querySelector('[data-testid="auto-update-row"] [role="status"]')?.textContent).toContain('发现新版本')

    await act(async () => {
      useUIStore.setState({ autoUpdate: { status: 'downloading', currentVersion: '2.5.29', version: '2.6.0', percent: 10 } })
    })
    expect(container.querySelector('[data-testid="auto-update-row"] [role="status"]')).toBeNull()
    expect(container.querySelector('[data-testid="auto-update-row"] [aria-hidden="true"]')?.textContent).toContain('正在下载')
    expect(container.querySelector('[role="progressbar"]')).toBeTruthy()

    await act(async () => {
      useUIStore.setState({ autoUpdate: { status: 'error', currentVersion: '2.5.29', error: 'boom' } })
    })
    expect(container.querySelector('[data-testid="auto-update-row"] [role="alert"]')?.textContent).toContain('更新失败')
  })

  it('idle / checking / not-available：状态文案正确', async () => {
    await render({ status: 'idle', currentVersion: '2.5.29' })
    let row = container.querySelector('[data-testid="auto-update-row"]')
    expect(row?.textContent).toContain('自动更新已启用')
    await act(async () => {
      useUIStore.setState({ autoUpdate: { status: 'checking', currentVersion: '2.5.29' } })
    })
    row = container.querySelector('[data-testid="auto-update-row"]')
    expect(row?.textContent).toContain('正在检查更新…')
    await act(async () => {
      useUIStore.setState({ autoUpdate: { status: 'not-available', currentVersion: '2.5.29' } })
    })
    row = container.querySelector('[data-testid="auto-update-row"]')
    expect(row?.textContent).toContain('已是最新版本（v2.5.29）')
  })

  it('启用后点击检查更新走自动更新通道', async () => {
    checkAutoUpdate.mockResolvedValue({ status: 'checking', currentVersion: '2.5.29' })
    await render({ status: 'idle', currentVersion: '2.5.29' })
    await act(async () => {
      findButton('检查更新')!.click()
      await Promise.resolve()
    })
    expect(checkAutoUpdate).toHaveBeenCalledTimes(1)
    expect(checkForUpdates).not.toHaveBeenCalled()
  })
})
