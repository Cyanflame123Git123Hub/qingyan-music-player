/**
 * 更新提醒（独立于自动更新）
 *
 * 守门点：
 * - uiStore.setUpdateNotice：仅 update-available 写入；同版本不重置关闭态；新版本号重置
 * - UpdateReminderBanner：需「更新提醒」开启 + 有发现新版本结果；关于页隐藏；可关闭；点「查看」切关于页
 * - useUpdateReminder：开启后启动检查一次——自动更新未启用走 GitHub 只读查询，已启用走自动更新检查；关闭时不联网不提示
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { useUIStore } from '@/stores/uiStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { UpdateReminderBanner } from '@/components/UpdateReminderBanner'
import { useUpdateReminder } from '@/hooks/useUpdateReminder'
import type { AutoUpdateState, ElectronAPI, UpdateCheckResult } from '@/types'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const AVAILABLE: UpdateCheckResult = {
  status: 'update-available',
  currentVersion: '2.5.29',
  latestVersion: '2.6.0',
  releaseUrl: 'https://github.com/Cyanflame123Git123Hub/qingyan-music-player/releases/tag/v2.6.0',
  publishedAt: null,
}

const UP_TO_DATE: UpdateCheckResult = {
  status: 'up-to-date',
  currentVersion: '2.5.29',
  latestVersion: '2.5.29',
  releaseUrl: 'https://github.com/Cyanflame123Git123Hub/qingyan-music-player/releases',
}

const DISABLED_AUTO: AutoUpdateState = { status: 'disabled', currentVersion: '2.5.29', disabledReason: '未开启' }

let container: HTMLDivElement
let root: Root

function stubIframe() {
  if (typeof (window as unknown as { HTMLIFrameElement?: unknown }).HTMLIFrameElement === 'undefined') {
    Object.defineProperty(window, 'HTMLIFrameElement', {
      value: class HTMLIFrameElement {},
      configurable: true,
    })
  }
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  stubIframe()
  useUIStore.setState({
    updateNotice: null,
    updateNoticeDismissed: false,
    activeTab: 'library',
    autoUpdate: DISABLED_AUTO,
    autoUpdateDismissed: false,
  })
  useSettingsStore.setState({ updateReminderEnabled: true })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  container.remove()
  useSettingsStore.setState({ updateReminderEnabled: false })
})

describe('uiStore 更新提醒结果', () => {
  it('仅 update-available 写入；其他状态清除；同版本保留关闭态；新版本号重置', () => {
    const { setUpdateNotice, dismissUpdateNotice } = useUIStore.getState()
    setUpdateNotice(UP_TO_DATE)
    expect(useUIStore.getState().updateNotice).toBeNull()

    setUpdateNotice(AVAILABLE)
    const first = useUIStore.getState().updateNotice
    expect(first?.status).toBe('update-available')
    if (first?.status === 'update-available') expect(first.latestVersion).toBe('2.6.0')
    dismissUpdateNotice()
    expect(useUIStore.getState().updateNoticeDismissed).toBe(true)

    // 同版本重复写入不重置关闭态
    setUpdateNotice({ ...AVAILABLE })
    expect(useUIStore.getState().updateNoticeDismissed).toBe(true)

    // 新版本号出现 → 重新允许展示
    setUpdateNotice({ ...AVAILABLE, latestVersion: '2.7.0' })
    expect(useUIStore.getState().updateNoticeDismissed).toBe(false)
    const next = useUIStore.getState().updateNotice
    if (next?.status === 'update-available') expect(next.latestVersion).toBe('2.7.0')
  })
})

describe('UpdateReminderBanner', () => {
  async function render(enabled = true) {
    useSettingsStore.setState({ updateReminderEnabled: enabled })
    await act(async () => {
      root.render(React.createElement(UpdateReminderBanner))
    })
  }

  it('开启且有新版本：展示提示，点「查看」切到关于页，可关闭', async () => {
    useUIStore.setState({ updateNotice: AVAILABLE })
    await render()
    expect(container.textContent).toContain('发现新版本 v2.6.0（当前 v2.5.29）')
    const view = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('查看'))
    expect(view).toBeTruthy()
    await act(async () => { view!.click() })
    expect(useUIStore.getState().activeTab).toBe('about')

    await act(async () => {
      useUIStore.setState({ activeTab: 'library' })
      useUIStore.getState().dismissUpdateNotice()
    })
    expect(container.innerHTML).toBe('')
  })

  it('关闭提醒 / 无新版本 / 位于关于页：不渲染', async () => {
    await act(async () => { useUIStore.setState({ updateNotice: null }) })
    await render(true)
    expect(container.innerHTML).toBe('')

    await act(async () => { useUIStore.setState({ updateNotice: AVAILABLE }) })
    await render(false)
    expect(container.innerHTML).toBe('')

    await act(async () => {
      useSettingsStore.setState({ updateReminderEnabled: true })
      useUIStore.setState({ activeTab: 'about' })
    })
    expect(container.innerHTML).toBe('')
  })
})

describe('useUpdateReminder', () => {
  type SilentCallback = (result: UpdateCheckResult) => void

  function Harness() {
    useUpdateReminder()
    return null
  }

  const onSilentUpdateCheck = vi.fn()
  const checkSilentUpdate = vi.fn()
  const checkForUpdates = vi.fn()
  const checkAutoUpdate = vi.fn()
  const getAutoUpdateState = vi.fn()

  let silentCallback: SilentCallback | null = null

  beforeEach(() => {
    checkForUpdates.mockReset()
    checkAutoUpdate.mockReset()
    getAutoUpdateState.mockReset()
    onSilentUpdateCheck.mockReset()
    checkSilentUpdate.mockReset()
    checkSilentUpdate.mockResolvedValue(undefined)
    silentCallback = null
    onSilentUpdateCheck.mockImplementation((cb: SilentCallback) => {
      silentCallback = cb
      return () => { silentCallback = null }
    })
    getAutoUpdateState.mockResolvedValue(DISABLED_AUTO)
    window.electronAPI = { checkForUpdates, checkAutoUpdate, getAutoUpdateState, checkSilentUpdate, onSilentUpdateCheck } as unknown as ElectronAPI
  })

  async function flush() {
    await act(async () => {
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
  }

  it('开启：订阅主进程静默检查结果推送，发现新版本写入提醒', async () => {
    await act(async () => { root.render(React.createElement(Harness)) })
    await flush()
    expect(onSilentUpdateCheck).toHaveBeenCalledTimes(1)
    // 开启时触发一次静默检查（先订阅后触发，保证推送可达）
    expect(checkSilentUpdate).toHaveBeenCalledTimes(1)
    expect(onSilentUpdateCheck.mock.invocationCallOrder[0]).toBeLessThan(checkSilentUpdate.mock.invocationCallOrder[0])
    expect(checkForUpdates).not.toHaveBeenCalled()
    expect(checkAutoUpdate).not.toHaveBeenCalled()
    // 主进程推送「发现新版本」→ 写入 updateNotice（顶栏横幅消费）
    await act(async () => { silentCallback?.(AVAILABLE) })
    const notice = useUIStore.getState().updateNotice
    expect(notice?.status).toBe('update-available')
    if (notice?.status === 'update-available') expect(notice.latestVersion).toBe('2.6.0')
    expect(useUIStore.getState().updateNoticeDismissed).toBe(false)
  })

  it('关闭（默认）：不订阅、不联网、不提示', async () => {
    useSettingsStore.setState({ updateReminderEnabled: false })
    await act(async () => { root.render(React.createElement(Harness)) })
    await flush()
    expect(onSilentUpdateCheck).not.toHaveBeenCalled()
    expect(checkSilentUpdate).not.toHaveBeenCalled()
    expect(getAutoUpdateState).not.toHaveBeenCalled()
    expect(checkForUpdates).not.toHaveBeenCalled()
    expect(checkAutoUpdate).not.toHaveBeenCalled()
    expect(useUIStore.getState().updateNotice).toBeNull()
  })

  it('运行中开启→订阅推送；再关闭→清空提醒并退订', async () => {
    useSettingsStore.setState({ updateReminderEnabled: false })
    await act(async () => { root.render(React.createElement(Harness)) })
    await flush()
    expect(onSilentUpdateCheck).not.toHaveBeenCalled()

    await act(async () => {
      useSettingsStore.setState({ updateReminderEnabled: true })
    })
    await flush()
    expect(onSilentUpdateCheck).toHaveBeenCalledTimes(1)
    expect(checkSilentUpdate).toHaveBeenCalledTimes(1)
    await act(async () => { silentCallback?.(AVAILABLE) })
    expect(useUIStore.getState().updateNotice?.status).toBe('update-available')

    await act(async () => {
      useSettingsStore.setState({ updateReminderEnabled: false })
    })
    await flush()
    expect(useUIStore.getState().updateNotice).toBeNull()
    expect(useUIStore.getState().updateNoticeDismissed).toBe(false)
    // 关闭后退订：旧回调被清理，后续推送不再写入
    expect(silentCallback).toBeNull()
    expect(onSilentUpdateCheck).toHaveBeenCalledTimes(1)
    expect(checkSilentUpdate).toHaveBeenCalledTimes(1)
  })
})
