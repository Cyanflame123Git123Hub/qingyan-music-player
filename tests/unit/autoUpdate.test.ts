/**
 * 自动更新控制器状态机（src/main/auto-update.ts）
 *
 * 守门点：
 * - 默认关闭：开发态 / 未打包 / 环境变量未开启 / 非 https 更新源 均判定 disabled 且不触碰 autoUpdater
 * - 启用后：事件聚合为 AutoUpdateState（available / downloading 进度 / downloaded / error）
 * - check 防重：检查 / 下载进行中不重复请求
 * - download 仅 available 可触发，install 仅 downloaded 可触发
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@electron/updater', () => ({ autoUpdater: {} }))

import {
  createAutoUpdateController,
  resolveAutoUpdateActivation,
  type AutoUpdateDriver,
} from '@main/auto-update'
import type { AutoUpdateState } from '@renderer/types/api'

const HTTPS_FEED = 'https://dl.example.com/music/'
const YAML_WITH_PUBLISHER = 'provider: generic\npublisherName: "Qingyan Music Player"\n'

interface FakeDriver {
  setFeedURL: ReturnType<typeof vi.fn>
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  on: ReturnType<typeof vi.fn>
  checkForUpdates: ReturnType<typeof vi.fn>
  downloadUpdate: ReturnType<typeof vi.fn>
  quitAndInstall: ReturnType<typeof vi.fn>
}

function createFakeDriver(): { driver: AutoUpdateDriver; fake: FakeDriver; emit: (event: string, payload?: unknown) => void } {
  const listeners = new Map<string, Array<(payload: unknown) => void>>()
  const fake: FakeDriver = {
    setFeedURL: vi.fn(),
    autoDownload: true,
    autoInstallOnAppQuit: false,
    on: vi.fn((event: string, listener: (payload: unknown) => void) => {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
    }),
    checkForUpdates: vi.fn(async () => null),
    downloadUpdate: vi.fn(async () => undefined),
    quitAndInstall: vi.fn(),
  }
  const emit = (event: string, payload?: unknown) => {
    for (const listener of listeners.get(event) ?? []) listener(payload)
  }
  return { driver: fake as unknown as AutoUpdateDriver, fake, emit }
}

const enabledOptions = {
  isDev: false,
  isPackaged: true,
  envEnabled: true,
  feedUrl: HTTPS_FEED,
  updateConfigYaml: YAML_WITH_PUBLISHER,
  currentVersion: '2.5.29',
}

describe('resolveAutoUpdateActivation 激活判定', () => {
  it('开发态 / 未打包 一律不启用', () => {
    expect(resolveAutoUpdateActivation({ ...enabledOptions, isDev: true }).active).toBe(false)
    const unpackaged = resolveAutoUpdateActivation({ ...enabledOptions, isPackaged: false })
    expect(unpackaged.active).toBe(false)
    if (!unpackaged.active) expect(unpackaged.reason).toContain('未打包')
  })

  it('环境变量开关默认关闭（未设 MUSIC_PLAYER_ENABLE_AUTO_UPDATE=1 不启用）', () => {
    const result = resolveAutoUpdateActivation({ ...enabledOptions, envEnabled: false })
    expect(result.active).toBe(false)
    if (!result.active) expect(result.reason).toContain('MUSIC_PLAYER_ENABLE_AUTO_UPDATE')
  })

  it('非 https 更新源被拒绝', () => {
    const result = resolveAutoUpdateActivation({ ...enabledOptions, feedUrl: 'http://dl.example.com/music' })
    expect(result.active).toBe(false)
  })

  it('全部条件满足时启用；缺 publisherName 产生告警但不阻断', () => {
    const ok = resolveAutoUpdateActivation(enabledOptions)
    expect(ok.active).toBe(true)
    if (ok.active) {
      expect(ok.feedUrl).toBe(HTTPS_FEED)
      expect(ok.warnings).toEqual([])
    }
    const noPublisher = resolveAutoUpdateActivation({ ...enabledOptions, updateConfigYaml: null })
    expect(noPublisher.active).toBe(true)
    expect(noPublisher.warnings.join('')).toContain('签名校验未生效')
  })
})

describe('createAutoUpdateController 默认关闭（disabled）', () => {
  let ctx: ReturnType<typeof createFakeDriver>
  beforeEach(() => {
    ctx = createFakeDriver()
  })

  it('未启用时不配置更新源、不触发任何驱动方法', async () => {
    const controller = createAutoUpdateController(ctx.driver)
    const { state } = controller.init({ ...enabledOptions, envEnabled: false })
    expect(state.status).toBe('disabled')
    expect(state.disabledReason).toContain('MUSIC_PLAYER_ENABLE_AUTO_UPDATE')
    expect(ctx.fake.setFeedURL).not.toHaveBeenCalled()
    expect(ctx.fake.on).not.toHaveBeenCalled()

    await controller.check()
    await controller.download()
    expect(controller.install()).toBe(false)
    expect(ctx.fake.checkForUpdates).not.toHaveBeenCalled()
    expect(ctx.fake.downloadUpdate).not.toHaveBeenCalled()
    expect(ctx.fake.quitAndInstall).not.toHaveBeenCalled()
    expect(controller.getState().status).toBe('disabled')
  })
})

describe('createAutoUpdateController 启用后的状态机', () => {
  let ctx: ReturnType<typeof createFakeDriver>
  let controller: ReturnType<typeof createAutoUpdateController>
  let states: AutoUpdateState[]

  beforeEach(() => {
    ctx = createFakeDriver()
    states = []
    controller = createAutoUpdateController(ctx.driver)
    controller.setNotifier((s) => states.push(s))
    controller.init(enabledOptions)
  })

  it('初始化配置 generic https 更新源且不自动下载', () => {
    expect(ctx.fake.setFeedURL).toHaveBeenCalledWith({ provider: 'generic', url: HTTPS_FEED })
    expect(ctx.fake.autoDownload).toBe(false)
    expect(ctx.fake.autoInstallOnAppQuit).toBe(true)
    expect(controller.getState().status).toBe('idle')
  })

  it('update-available / download-progress / update-downloaded / error 事件聚合', () => {
    ctx.emit('update-available', { version: '2.6.0' })
    expect(controller.getState()).toMatchObject({ status: 'available', version: '2.6.0' })

    ctx.emit('download-progress', { percent: 42.4, transferred: 100, total: 200 })
    expect(controller.getState()).toMatchObject({
      status: 'downloading',
      percent: 42.4,
      transferred: 100,
      total: 200,
    })

    // 进度越界收敛到 0-100
    ctx.emit('download-progress', { percent: 130, transferred: 300, total: 200 })
    expect(controller.getState().percent).toBe(100)

    ctx.emit('update-downloaded', { version: '2.6.0' })
    expect(controller.getState()).toMatchObject({ status: 'downloaded', version: '2.6.0', percent: 100 })

    ctx.emit('update-not-available', { version: '2.5.29' })
    expect(controller.getState().status).toBe('not-available')

    ctx.emit('error', new Error('boom'))
    expect(controller.getState()).toMatchObject({ status: 'error', error: 'boom' })
    expect(states.length).toBeGreaterThan(0)
  })

  it('check：进行中重入不重复请求；无事件时兜底为 not-available', async () => {
    let resolveCheck: (v: unknown) => void = () => {}
    ctx.fake.checkForUpdates.mockImplementationOnce(
      () => new Promise((resolve) => { resolveCheck = resolve }),
    )
    const p1 = controller.check()
    const p2 = controller.check()
    expect(controller.getState().status).toBe('checking')
    expect(ctx.fake.checkForUpdates).toHaveBeenCalledTimes(1)
    resolveCheck(null)
    await Promise.all([p1, p2])
    expect(controller.getState().status).toBe('not-available')
  })

  it('check：请求抛错归一为 error', async () => {
    ctx.fake.checkForUpdates.mockRejectedValueOnce(new Error('network down'))
    await controller.check()
    expect(controller.getState()).toMatchObject({ status: 'error', error: 'network down' })
  })

  it('download：仅 available 可触发；抛错归一为 error', async () => {
    await controller.download()
    expect(ctx.fake.downloadUpdate).not.toHaveBeenCalled()

    ctx.emit('update-available', { version: '2.6.0' })
    ctx.fake.downloadUpdate.mockRejectedValueOnce(new Error('disk full'))
    await controller.download()
    expect(ctx.fake.downloadUpdate).toHaveBeenCalledTimes(1)
    expect(controller.getState()).toMatchObject({ status: 'error', error: 'disk full' })
  })

  it('install：仅 downloaded 可触发，触发后调用 quitAndInstall 并返回 true', () => {
    expect(controller.install()).toBe(false)
    ctx.emit('update-available', { version: '2.6.0' })
    expect(controller.install()).toBe(false)
    ctx.emit('update-downloaded', { version: '2.6.0' })
    expect(controller.install()).toBe(true)
    expect(ctx.fake.quitAndInstall).toHaveBeenCalledWith(false, true)
  })

  it('install：quitAndInstall 抛错时保持 downloaded + error、返回 false，可再次重试', () => {
    ctx.emit('update-downloaded', { version: '2.6.0' })
    ctx.fake.quitAndInstall.mockImplementationOnce(() => { throw new Error('installer missing') })
    expect(controller.install()).toBe(false)
    expect(controller.getState()).toMatchObject({ status: 'downloaded', error: 'installer missing' })
    // 重试仍处于 downloaded，可再次触发安装
    expect(controller.install()).toBe(true)
    expect(ctx.fake.quitAndInstall).toHaveBeenCalledTimes(2)
  })

  it('check：downloaded（已下载待安装）时重入为空操作，不冲掉安装包就绪态', async () => {
    ctx.emit('update-downloaded', { version: '2.6.0' })
    const before = ctx.fake.checkForUpdates.mock.calls.length
    const state = await controller.check()
    expect(state.status).toBe('downloaded')
    expect(ctx.fake.checkForUpdates.mock.calls.length).toBe(before)
  })
})
