/**
 * main 进程 IPC 处理器测试
 *
 * 覆盖 registerIPCHandlers 注册的全部通道：
 * - 窗口控制（window:*）
 * - 迷你窗口控制（mini-window:* / mini:control）
 * - 文件系统（fs:*）：目录/文件选择、扫描、批量 stat、音频头读取、封面保存
 * - 歌词读取（lyric:read）
 * - 托盘状态（tray:set-playing）
 * - 主进程广播白名单（main:broadcast）
 *
 * 策略：沿用 ipcFileDialogAuth.test.ts 的成熟模式——
 * vi.mock('electron') 将 ipcMain.handle/on 捕获到 handlers Map，
 * 通过 invokeHandler(channel, ...args) 触发处理器并断言返回/副作用。
 * path-auth / windows / runtime 各做替身，避免触碰真实文件系统与 electron 实例化。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { join } from 'path'
import { tmpdir } from 'os'
import { readFileSync, rmSync, mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'fs'
import { state } from '@main/state'

/** 捕获 registerIPCHandlers 注册的全部处理器（handle 型 + on 型） */
const handlers = vi.hoisted(() => {
  const handle = new Map<string, (...args: unknown[]) => unknown>()
  const on = new Map<string, (...args: unknown[]) => unknown>()
  return { handle, on }
})

/** 路径白名单判定替身：基于路径前缀（真实 isPathInAllowedRoot 走 realpathSync，测试中行为不确定） */
const pathAuth = vi.hoisted(() => ({
  isAllowed: vi.fn((p: string) => p.startsWith('/allowed')),
  authorizeDir: vi.fn(),
  authorizeDirForSession: vi.fn(),
  // fs-watcher 的 startFsWatcher() 依赖此方法；测试中返回空列表让其直接跳过，
  // 避免触碰 chokidar 与真实文件系统（getWatchableRoots 真实实现会走 realpathSync）。
  getWatchableRoots: vi.fn(() => [] as string[]),
}))

/** 窗口操作替身 */
const windowsSpies = vi.hoisted(() => ({
  createMini: vi.fn(),
  resize: vi.fn(),
  COLLAPSED: 96,
  broadcast: vi.fn(),
  toggle: vi.fn(),
  ensureVisible: vi.fn(),
  hideMini: vi.fn(),
  syncWithPlayback: vi.fn(),
  applyAlwaysOnTop: vi.fn(),
}))

/** 主进程启动偏好替身 */
const launchPrefsSpy = vi.hoisted(() => {
  const defaults = { fileAssocMiniOnly: true, miniAlwaysOnTop: true, trayClickMini: true }
  let prefs = { ...defaults }
  return {
    get: vi.fn(() => ({ ...prefs })),
    set: vi.fn((patch: Record<string, boolean>) => {
      prefs = { ...prefs, ...patch }
      return { ...prefs }
    }),
    reset: () => { prefs = { ...defaults } },
  }
})

/** 可变窗口列表：让广播测试可动态注入 BrowserWindow.getAllWindows 返回值 */
const windowList = vi.hoisted(() => ({ list: [] as unknown[] }))

/** 日志替身（避免真实 console.warn 在测试中产生噪音） */
const runtimeSpies = vi.hoisted(() => ({
  warn: vi.fn(),
  err: vi.fn(),
  log: vi.fn(),
  getTrayIconPath: vi.fn((name: string) => `/tray/${name}`),
  getBuildVersion: vi.fn(() => '0.0.0'),
}))

/** net.fetch 替身：手动检查更新通道测试用 */
const netSpy = vi.hoisted(() => ({ fetch: vi.fn() }))

/** shell 替身：attachment:open 用 */
const shellSpy = vi.hoisted(() => ({ openPath: vi.fn(async () => '') }))

/**
 * electron 模块替身
 * 注意：ipc.ts 内部通过 `await import('electron')` 取 app，
 * 动态 import 会解析到本 mock，故 app 必须为对象（含 vi.fn 的 getPath）才能正确解构。
 */
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => {
      handlers.handle.set(channel, fn)
    },
    on: (channel: string, fn: (...args: unknown[]) => unknown) => {
      handlers.on.set(channel, fn)
    },
  },
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
  // getAllWindows 返回可变列表，广播测试可动态调整 windowList.list
  BrowserWindow: { getAllWindows: () => windowList.list },
  // app 必须为对象：ipc.ts 中 `const { app } = await import('electron')` 解构依赖
  app: {
    isPackaged: false,
    getPath: vi.fn(() => '/userdata'),
    getVersion: vi.fn(() => '2.0.0-alpha'),
    getName: vi.fn(() => '青焰音乐日记'),
    on: vi.fn(),
  },
  net: netSpy,
  shell: shellSpy,
}))

vi.mock('@main/path-auth', () => ({
  isPathInAllowedRoot: pathAuth.isAllowed,
  isPathInAllowedRootAsync: pathAuth.isAllowed,
  authorizeDir: pathAuth.authorizeDir,
  authorizeDirForSession: pathAuth.authorizeDirForSession,
  getWatchableRoots: pathAuth.getWatchableRoots,
}))

/**
 * 目录遍历替身：真实实现在 scanAudio.test.ts 中以真实临时目录做压力测试，
 * 这里只关心 IPC 的鉴权、结果返回与心跳转发，故不触碰文件系统。
 */
vi.mock('@main/scanAudio', () => ({
  AUDIO_EXTS: new Set(['.mp3', '.flac']),
  scanAudioFiles: async (
    root: string,
    options?: {
      onProgress?: (p: {
        files: number
        dirs: number
        skippedDirs: number
        failedDirs: number
        skippedFiles: number
        currentDir: string
      }) => void
    },
  ) => {
    options?.onProgress?.({
      files: 3, dirs: 2, skippedDirs: 1, failedDirs: 1, skippedFiles: 4, currentDir: root,
    })
    return {
      files: [`${root}/a.mp3`],
      dirs: 2,
      failedDirs: 1,
      skippedDirs: 1,
      skippedFiles: 4,
      cancelled: false,
      durationMs: 1,
    }
  },
}))

vi.mock('@main/windows', () => ({
  createMiniWindow: windowsSpies.createMini,
  resizeMiniWindow: windowsSpies.resize,
  MINI_WIN_HEIGHT_COLLAPSED: windowsSpies.COLLAPSED,
  broadcastMiniWindowState: windowsSpies.broadcast,
  toggleMiniWindow: windowsSpies.toggle,
  ensureMiniWindowVisible: windowsSpies.ensureVisible,
  hideMiniWindow: windowsSpies.hideMini,
  syncMiniWithPlayback: windowsSpies.syncWithPlayback,
  applyMiniAlwaysOnTop: windowsSpies.applyAlwaysOnTop,
}))

vi.mock('@main/launch-prefs', () => ({
  getLaunchPrefs: launchPrefsSpy.get,
  setLaunchPrefs: launchPrefsSpy.set,
}))

vi.mock('@main/runtime', () => ({
  warn: runtimeSpies.warn,
  err: runtimeSpies.err,
  log: runtimeSpies.log,
  getTrayIconPath: runtimeSpies.getTrayIconPath,
  getBuildVersion: runtimeSpies.getBuildVersion ?? vi.fn(() => '0.0.0'),
  // 与真实实现同语义：窗口已销毁 / 无 webContents 时静默跳过，发送异常不冒泡
  safeSend: (
    wc: { isDestroyed?: () => boolean; send: (...args: unknown[]) => void } | null | undefined,
    channel: string,
    ...args: unknown[]
  ) => {
    if (!wc) return
    if (typeof wc.isDestroyed === 'function' && wc.isDestroyed()) return
    try {
      wc.send(channel, ...args)
    } catch {
      // 竞态兜底
    }
  },
}))

import { registerIPCHandlers } from '@main/ipc'
import { getRealtimeConfig, resetRealtimeConfig } from '@main/realtime-config'
import { dialog, app } from 'electron'

/** 触发某个已注册的 handle 型处理器（默认以当前主窗口 webContents 身份调用） */
async function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
  const h = handlers.handle.get(channel)
  if (!h) throw new Error(`未注册的 IPC handle 通道: ${channel}`)
  const sender = (state.mainWindow?.webContents as unknown as { id?: number; mainFrame?: unknown } | undefined)
  const event = sender?.id !== undefined
    ? { sender, senderFrame: sender.mainFrame }
    : { sender: defaultSender, senderFrame: defaultSender.mainFrame }
  return h(event, ...args)
}

const defaultSender = { id: 1, mainFrame: {} }

/** 触发某个已注册的 on 型处理器 */
function emit(channel: string, ...args: unknown[]): void {
  const h = handlers.on.get(channel)
  if (!h) throw new Error(`未注册的 IPC on 通道: ${channel}`)
  // P1-3 起 main:broadcast 会校验 event.sender.id，on 型事件夹具需一并给出 sender
  const event = { sender: defaultSender, senderFrame: { url: 'file://' } }
  h(event, ...args)
}

/** 重置可变状态 */
function resetState(): void {
  state.mainWindow = null
  state.miniWindow = null
  state.trayInstance = null
  state.trayPlayingIconPath = null
}

/** 构造 mock BrowserWindow 实例（返回对象，方便断言时直接访问方法） */
function makeWindow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const win: Record<string, unknown> = {
    webContents: { id: 1, mainFrame: {}, send: vi.fn() },
    ...overrides,
  }
  return win
}

beforeEach(() => {
  handlers.handle.clear()
  handlers.on.clear()
  windowList.list = []
  resetState()
  pathAuth.isAllowed.mockImplementation((p) => p.startsWith('/allowed'))
  pathAuth.authorizeDir.mockClear()
  pathAuth.authorizeDirForSession.mockClear()
  windowsSpies.createMini.mockClear()
  windowsSpies.resize.mockClear()
  windowsSpies.broadcast.mockClear()
  windowsSpies.toggle.mockClear()
  windowsSpies.ensureVisible.mockClear()
  windowsSpies.hideMini.mockClear()
  windowsSpies.syncWithPlayback.mockClear()
  windowsSpies.applyAlwaysOnTop.mockClear()
  launchPrefsSpy.reset()
  launchPrefsSpy.get.mockClear()
  launchPrefsSpy.set.mockClear()
  // toggleMiniWindow 替身：复刻 windows.ts 的显隐/创建/广播语义，供 IPC 路由断言
  windowsSpies.toggle.mockImplementation(() => {
    const win = state.miniWindow
    if (win && !(win as { isDestroyed?: () => boolean }).isDestroyed?.()) {
      if (win.isVisible()) win.hide()
      else win.show()
    } else {
      windowsSpies.createMini()
    }
    windowsSpies.broadcast()
  })
  // hideMiniWindow 替身：复刻 windows.ts 的「用户主动关闭」语义（隐藏 + 广播）
  windowsSpies.hideMini.mockImplementation(() => {
    const win = state.miniWindow
    if (win && !(win as { isDestroyed?: () => boolean }).isDestroyed?.()) win.hide()
    windowsSpies.broadcast()
  })
  runtimeSpies.warn.mockClear()
  runtimeSpies.getBuildVersion.mockClear()
  runtimeSpies.getBuildVersion.mockReturnValue('2.0.0-alpha')
  vi.mocked(dialog.showOpenDialog).mockReset()
  vi.mocked(dialog.showSaveDialog).mockReset()
  netSpy.fetch.mockReset()
  shellSpy.openPath.mockReset()
  shellSpy.openPath.mockResolvedValue('')
  registerIPCHandlers()
})

describe('启动偏好 IPC', () => {
  it('launch-prefs:get 返回主进程偏好；set 仅主窗口主 frame 可写并热更新置顶', async () => {
    state.mainWindow = makeWindow() as never
    expect(await invoke('launch-prefs:get')).toMatchObject({ fileAssocMiniOnly: true })
    const applied = await invoke('launch-prefs:set', { miniAlwaysOnTop: false })
    expect(applied).toMatchObject({ miniAlwaysOnTop: false })
    expect(windowsSpies.applyAlwaysOnTop).toHaveBeenCalled()

    // 非主窗口 sender 被拒绝写入
    const h = handlers.handle.get('launch-prefs:set')!
    const foreign = h({ sender: { id: 999, mainFrame: {} }, senderFrame: { url: 'file://' } }, { miniAlwaysOnTop: true })
    expect(await foreign).toMatchObject({ miniAlwaysOnTop: false })
    expect(launchPrefsSpy.set).toHaveBeenCalledTimes(1)
  })
})

describe('窗口控制', () => {
  it('window:minimize / close 对 null 窗口静默跳过', () => {
    state.mainWindow = null
    expect(() => {
      emit('window:minimize')
      emit('window:close')
    }).not.toThrow()
  })

  it('window:minimize 在窗口存在时调用 minimize；window:close 隐藏到后台（不销毁，音频继续播放）', () => {
    const win = makeWindow({ minimize: vi.fn(), hide: vi.fn() })
    state.mainWindow = win as never
    emit('window:minimize')
    expect(win.minimize).toHaveBeenCalled()
    emit('window:close')
    expect(win.hide).toHaveBeenCalled()
  })

  it('window:maximize 在最大化时还原、未最大化时最大化', () => {
    const win = makeWindow({ isMaximized: vi.fn(), maximize: vi.fn(), unmaximize: vi.fn() })
    state.mainWindow = win as never

    const isMaximized = vi.mocked(win.isMaximized as (...args: unknown[]) => unknown)
    const maximize = vi.mocked(win.maximize as (...args: unknown[]) => unknown)
    const unmaximize = vi.mocked(win.unmaximize as (...args: unknown[]) => unknown)
    isMaximized.mockReturnValue(false)
    emit('window:maximize')
    expect(maximize).toHaveBeenCalled()
    expect(unmaximize).not.toHaveBeenCalled()

    isMaximized.mockReturnValue(true)
    emit('window:maximize')
    expect(unmaximize).toHaveBeenCalled()
  })
})

describe('应用信息（版本单一真源）', () => {
  it('app:get-info 返回构建版本与运行时版本对照', async () => {
    // 构建冻结版本（mock getBuildVersion）+ 运行时版本（mock app.getVersion='2.0.0-alpha'）
    runtimeSpies.getBuildVersion.mockReturnValue('2.0.0-alpha')
    const info = (await invoke('app:get-info')) as {
      version: string
      name: string
      runtimeVersion: string
    }
    expect(info.version).toBe('2.0.0-alpha')
    expect(info.name).toBe('青焰音乐日记')
    expect(info.runtimeVersion).toBe('2.0.0-alpha')
  })

  it('app:get-info 构建版本可与运行时版本分离（漂移可被发现）', async () => {
    runtimeSpies.getBuildVersion.mockReturnValue('9.9.9-build')
    const info = (await invoke('app:get-info')) as { version: string; runtimeVersion: string }
    // 构建冻结 9.9.9-build，运行时读到 2.0.0-alpha → 漂移暴露
    expect(info.version).toBe('9.9.9-build')
    expect(info.runtimeVersion).toBe('2.0.0-alpha')
    expect(info.version).not.toBe(info.runtimeVersion)
  })

  it('app:check-update 查询最新 Release 并与构建版本比较', async () => {
    runtimeSpies.getBuildVersion.mockReturnValue('2.5.5')
    netSpy.fetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        tag_name: 'v2.5.6',
        html_url: 'https://github.com/Cyanflame123Git123Hub/qingyan-music-player/releases/tag/v2.5.6',
        published_at: null,
      }),
    })
    const result = (await invoke('app:check-update')) as {
      status: string
      currentVersion: string
      latestVersion: string
    }
    expect(result).toMatchObject({
      status: 'update-available',
      currentVersion: '2.5.5',
      latestVersion: '2.5.6',
    })
    expect(netSpy.fetch).toHaveBeenCalledTimes(1)
  })

  it('自动更新默认关闭：状态查询返回 disabled，检查/下载/安装均为空操作', async () => {
    const status = (await invoke('app:update-status')) as { status: string; disabledReason?: string }
    expect(status.status).toBe('disabled')
    expect(status.disabledReason).toBeTruthy()
    expect(await invoke('app:update-check')).toMatchObject({ status: 'disabled' })
    expect(await invoke('app:update-download')).toMatchObject({ status: 'disabled' })
    expect(await invoke('app:update-install')).toBe(false)
  })
})

describe('迷你窗口控制', () => {
  it('mini-window:toggle 在窗口存在时切换显示/隐藏', () => {
    const win = makeWindow({ isVisible: vi.fn(), hide: vi.fn(), show: vi.fn() })
    state.miniWindow = win as never

    const isVisible = vi.mocked(win.isVisible as (...args: unknown[]) => unknown)
    const hide = vi.mocked(win.hide as (...args: unknown[]) => unknown)
    const show = vi.mocked(win.show as (...args: unknown[]) => unknown)
    isVisible.mockReturnValue(false)
    emit('mini-window:toggle')
    expect(show).toHaveBeenCalled()
    expect(windowsSpies.broadcast).toHaveBeenCalled()

    isVisible.mockReturnValue(true)
    emit('mini-window:toggle')
    expect(hide).toHaveBeenCalled()
  })

  it('mini-window:toggle 在窗口不存在时创建', () => {
    state.miniWindow = null
    emit('mini-window:toggle')
    expect(windowsSpies.createMini).toHaveBeenCalled()
    expect(windowsSpies.broadcast).toHaveBeenCalled()
  })

  it('mini-window:close 走 hideMiniWindow（隐藏并清掉让位标记）', () => {
    const win = makeWindow({ hide: vi.fn() })
    state.miniWindow = win as never
    emit('mini-window:close')
    expect(windowsSpies.hideMini).toHaveBeenCalled()
    expect(win.hide).toHaveBeenCalled()
  })

  it('mini-window:query-visible 返回窗口真实可见状态', async () => {
    const win = makeWindow({ isVisible: vi.fn().mockReturnValue(true), isDestroyed: vi.fn().mockReturnValue(false) })
    state.miniWindow = win as never
    expect(await invoke('mini-window:query-visible')).toBe(true)

    const hidden = makeWindow({ isVisible: vi.fn().mockReturnValue(false), isDestroyed: vi.fn().mockReturnValue(false) })
    state.miniWindow = hidden as never
    expect(await invoke('mini-window:query-visible')).toBe(false)

    const destroyed = makeWindow({ isVisible: vi.fn().mockReturnValue(true), isDestroyed: vi.fn().mockReturnValue(true) })
    state.miniWindow = destroyed as never
    expect(await invoke('mini-window:query-visible')).toBe(false)

    state.miniWindow = null
    expect(await invoke('mini-window:query-visible')).toBe(false)
  })

  it('mini-window:set-expanded 转发给 resizeMiniWindow 并强制布尔', () => {
    emit('mini-window:set-expanded', 1)
    expect(windowsSpies.resize).toHaveBeenCalledWith(true)
    emit('mini-window:set-expanded', 0)
    expect(windowsSpies.resize).toHaveBeenCalledWith(false)
  })

  it('mini-window:get-position 在无窗口时返回 {0,0}', async () => {
    state.miniWindow = null
    const pos = await invoke('mini-window:get-position')
    expect(pos).toEqual({ x: 0, y: 0 })
  })

  it('mini-window:get-position 有窗口时取整坐标', async () => {
    const win = makeWindow({ getPosition: () => [10.7, 20.2] })
    state.miniWindow = win as never
    const pos = (await invoke('mini-window:get-position')) as { x: number; y: number }
    expect(pos).toEqual({ x: 11, y: 20 })
  })

  it('mini-window:save-position 立即返回 true（写盘有 50ms debounce）', async () => {
    const win = makeWindow({ getBounds: () => ({ x: 5, y: 50, width: 360, height: 96 }) })
    state.miniWindow = win as never
    const result = await invoke('mini-window:save-position', { x: 100, y: 200 })
    expect(result).toBe(true)
  })
})

describe('文件系统', () => {
  it('fs:open-directory 取消时返回 null', async () => {
    state.mainWindow = makeWindow() as never
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: true, filePaths: [] } as never)
    const result = await invoke('fs:open-directory')
    expect(result).toBeNull()
  })

  it('fs:open-directory 成功时返回目录路径（C3：不自动授权）', async () => {
    state.mainWindow = makeWindow() as never
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({
      canceled: false,
      filePaths: ['/allowed/music'],
    } as never)
    const result = await invoke('fs:open-directory')
    expect(result).toBe('/allowed/music')
    expect(pathAuth.authorizeDir).not.toHaveBeenCalled()
  })

  it('fs:authorize-directory 仅在系统目录对话框选中后、确认同一路径时持久授权', async () => {
    state.mainWindow = makeWindow() as never
    // 真实存在的目录：授权前会检查「存在 + 是目录 + 可读」。
    // 注意不能放在 tmpdir（Windows 下位于 AppData，属策略排除项）。
    const tempDir = mkdtempSync(join(process.cwd(), '.auth-test-'))
    try {
      vi.mocked(dialog.showOpenDialog).mockResolvedValue({
        canceled: false,
        filePaths: [tempDir],
      } as never)
      expect(await invoke('fs:open-directory')).toBe(tempDir)
      expect(pathAuth.authorizeDir).not.toHaveBeenCalled()

      expect(await invoke('fs:authorize-directory', tempDir)).toBe(true)
      expect(pathAuth.authorizeDir).toHaveBeenCalledWith(tempDir)

      // 一次性令牌：重放被拒绝
      expect(await invoke('fs:authorize-directory', tempDir)).toBe(false)
      expect(pathAuth.authorizeDir).toHaveBeenCalledTimes(1)
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('fs:authorize-directory 拒绝不能扫描的目录（系统目录 / 整个磁盘）', async () => {
    state.mainWindow = makeWindow() as never
    for (const bad of ['C:\\', 'C:\\Windows']) {
      vi.mocked(dialog.showOpenDialog).mockResolvedValue({
        canceled: false,
        filePaths: [bad],
      } as never)
      expect(await invoke('fs:open-directory')).toBe(bad)
      expect(await invoke('fs:authorize-directory', bad), bad).toBe(false)
    }
    expect(pathAuth.authorizeDir).not.toHaveBeenCalled()
  })

  it('fs:validate-music-root 给出可展示的拒绝原因，并放行真实音乐目录', async () => {
    state.mainWindow = makeWindow() as never
    const drive = (await invoke('fs:validate-music-root', 'C:\\')) as { ok: boolean; reason?: string }
    expect(drive.ok).toBe(false)
    expect(drive.reason).toContain('整个磁盘')

    const system = (await invoke('fs:validate-music-root', 'C:\\Windows\\System32')) as {
      ok: boolean
      reason?: string
    }
    expect(system.ok).toBe(false)
    expect(system.reason).toContain('系统或程序目录')

    const missing = (await invoke('fs:validate-music-root', join(process.cwd(), 'no-such-dir-xyz'))) as {
      ok: boolean
      reason?: string
    }
    expect(missing.ok).toBe(false)
    expect(missing.reason).toContain('不存在')

    const tempDir = mkdtempSync(join(process.cwd(), '.ok-root-'))
    try {
      expect(await invoke('fs:validate-music-root', tempDir)).toEqual({ ok: true })
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('fs:authorize-directory 无对话框令牌时拒绝任意路径', async () => {
    state.mainWindow = makeWindow() as never
    expect(await invoke('fs:authorize-directory', '/allowed/other')).toBe(false)
    expect(pathAuth.authorizeDir).not.toHaveBeenCalled()
  })

  it('fs:authorize-directory 对非字符串静默拒绝', async () => {
    state.mainWindow = makeWindow() as never
    expect(await invoke('fs:authorize-directory', 123 as never)).toBe(false)
    expect(pathAuth.authorizeDir).not.toHaveBeenCalled()
  })

  it('data:configure-realtime 对不可信参数再次夹紧并写入主进程配置', async () => {
    resetRealtimeConfig()
    try {
      const applied = (await invoke('data:configure-realtime', {
        enabled: true,
        debounceMs: 999,
        stabilityThresholdMs: 999,
        pollIntervalMs: 1,
        maxBatch: 0,
      })) as {
        debounceMs: number
        stabilityThresholdMs: number
        pollIntervalMs: number
        maxBatch: number
      }
      expect(applied.debounceMs).toBe(80)
      expect(applied.debounceMs + applied.stabilityThresholdMs).toBeLessThanOrEqual(90)
      expect(applied.pollIntervalMs).toBe(10)
      expect(applied.maxBatch).toBe(1)
      expect(getRealtimeConfig()).toMatchObject(applied)
    } finally {
      resetRealtimeConfig()
    }
  })

  it('fs:open-files 取消时返回空数组', async () => {
    state.mainWindow = makeWindow() as never
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: true, filePaths: [] } as never)
    const result = await invoke('fs:open-files')
    expect(result).toEqual([])
    expect(pathAuth.authorizeDirForSession).not.toHaveBeenCalled()
  })

  it('fs:open-files 成功时返回路径并做会话级授权其目录', async () => {
    state.mainWindow = makeWindow() as never
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({
      canceled: false,
      filePaths: ['/allowed/dir/cover.jpg'],
    } as never)
    const result = await invoke('fs:open-files')
    expect(result).toEqual(['/allowed/dir/cover.jpg'])
    expect(pathAuth.authorizeDirForSession).toHaveBeenCalledWith('/allowed/dir')
  })

  it('fs:scan-audio-files 路径未授权时返回空结果', async () => {
    const result = await invoke('fs:scan-audio-files', '/forbidden/folder')
    expect(result).toMatchObject({ files: [], cancelled: false, dirs: 0 })
  })

  it('fs:scan-audio-files 空路径返回空结果', async () => {
    const result = await invoke('fs:scan-audio-files', '')
    expect(result).toMatchObject({ files: [], cancelled: false, dirs: 0 })
  })

  it('fs:scan-audio-files 返回遍历结果与统计，并把遍历心跳转发给发起窗口', async () => {
    const win = makeWindow()
    state.mainWindow = win as never
    const result = (await invoke('fs:scan-audio-files', '/allowed/music')) as {
      files: string[]
      skippedDirs: number
      skippedFiles: number
      failedDirs: number
    }
    expect(result.files).toEqual(['/allowed/music/a.mp3'])
    // 统计随结果返回，供 UI 展示「跳过系统目录 / 忽略非音频」
    expect(result).toMatchObject({ skippedDirs: 1, skippedFiles: 4, failedDirs: 1 })
    const send = (win.webContents as { send: ReturnType<typeof vi.fn> }).send
    expect(send).toHaveBeenCalledWith('fs:scan-audio-progress', {
      files: 3,
      dirs: 2,
      skippedDirs: 1,
      failedDirs: 1,
      skippedFiles: 4,
      currentDir: '/allowed/music',
    })
  })

  it('app:report-renderer-error 把渲染进程错误写入主进程日志（超长截断）', () => {
    emit('app:report-renderer-error', 'uncaught error: boom')
    expect(runtimeSpies.err).toHaveBeenCalledWith('[Renderer] uncaught error: boom')

    runtimeSpies.err.mockClear()
    emit('app:report-renderer-error', 'x'.repeat(10_000))
    const arg = String(runtimeSpies.err.mock.calls[0][0])
    expect(arg.startsWith('[Renderer] ')).toBe(true)
    // 4000 字上限 + 前缀，避免渲染进程把日志撑爆
    expect(arg.length).toBeLessThanOrEqual(4000 + '[Renderer] '.length)

    // 非字符串载荷静默忽略
    runtimeSpies.err.mockClear()
    emit('app:report-renderer-error', 123 as never)
    expect(runtimeSpies.err).not.toHaveBeenCalled()
  })

  it('fs:stat-files 非数组返回空 Map', async () => {
    const result = (await invoke('fs:stat-files', 'not-array' as never)) as Map<string, { exists: boolean }>
    expect(result instanceof Map).toBe(true)
    expect(result.size).toBe(0)
  })

  it('fs:stat-files 空数组返回空 Map', async () => {
    const result = (await invoke('fs:stat-files', [])) as Map<string, { exists: boolean }>
    expect(result.size).toBe(0)
  })

  it('fs:stat-files 未授权路径记 exists=false 且 missing=false（不可作为删除依据）', async () => {
    const result = (await invoke('fs:stat-files', ['/forbidden/x.mp3'])) as Map<
      string,
      { exists: boolean; missing: boolean; error?: string }
    >
    expect(result.get('/forbidden/x.mp3')).toMatchObject({
      exists: false,
      missing: false,
      error: 'unauthorized',
    })
  })

  it('fs:stat-files 非字符串项记 exists=false / missing=false', async () => {
    const result = (await invoke('fs:stat-files', [42, null, 'ok'] as never)) as Map<
      string,
      { exists: boolean; missing: boolean }
    >
    // typeof 42 !== 'string' → 直接 set(42, {exists:false})，Map key 为数字 42
    expect(result.get(42 as never)).toMatchObject({ exists: false, missing: false })
    // typeof null !== 'string' → 直接 set(null, {exists:false})，Map key 为 null
    expect(result.get(null as never)).toMatchObject({ exists: false, missing: false })
    // 'ok' 是字符串但非 /allowed 前缀 → isAllowed 返回 false → set('ok', {exists:false})
    expect(result.get('ok')).toMatchObject({ exists: false, missing: false })
  })

  it('fs:stat-files 真实 ENOENT 记 missing=true，非文件系统错误不误判为缺失', async () => {
    const { mkdtempSync, writeFileSync } = await import('fs')
    const root = mkdtempSync(join(tmpdir(), 'qymp-stat-'))
    try {
      const existing = join(root, 'exists.mp3')
      const absent = join(root, 'absent.mp3')
      const invalid = join(root, 'bad\0name.mp3')
      writeFileSync(existing, 'x')
      pathAuth.isAllowed.mockImplementation((p: string) => p.startsWith(root))
      const result = (await invoke('fs:stat-files', [existing, absent, invalid])) as Map<
        string,
        { exists: boolean; missing: boolean; error?: string; size: number }
      >
      expect(result.get(existing)).toMatchObject({ exists: true, missing: false, size: 1 })
      expect(result.get(absent)).toMatchObject({ exists: false, missing: true, error: 'not_found' })
      expect(result.get(invalid)).toMatchObject({ exists: false, missing: false, error: 'stat_failed' })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('fs:stat-files 大小写不敏感命中候选并返回真实路径 realPath', async () => {
    const { mkdtempSync: mk, writeFileSync: wr } = await import('fs')
    const root = mk(join(tmpdir(), 'qymp-case-stat-'))
    try {
      const cover = join(root, 'Cover.JPG')
      const lyric = join(root, 'Song.LRC')
      const song = join(root, 'Song.mp3')
      wr(cover, 'image')
      wr(lyric, '[00:00.00]hi')
      wr(song, 'audio')
      pathAuth.isAllowed.mockImplementation((p: string) => p.startsWith(root))
      const lowerCover = join(root, 'cover.jpg')
      const lowerLyric = join(root, 'song.lrc')
      const result = (await invoke('fs:stat-files', [
        lowerCover, lowerLyric, song, join(root, 'nope.png'),
      ])) as Map<string, {
        exists: boolean
        missing: boolean
        size: number
        realPath?: string
      }>
      // Windows 大小写不敏感：精确 stat 直接命中，realPath 为请求路径；
      // Linux 大小写敏感：经目录条目回退命中，realPath 为磁盘真实大小写。
      // 两种平台均须 exists=true 且 realPath 指向磁盘真实文件（大小写不敏感比较）
      expect(result.get(lowerCover)?.exists).toBe(true)
      expect(result.get(lowerCover)?.realPath?.toLowerCase()).toBe(cover.toLowerCase())
      expect(result.get(lowerLyric)?.exists).toBe(true)
      expect(result.get(lowerLyric)?.realPath?.toLowerCase()).toBe(lyric.toLowerCase())
      expect(result.get(song)).toMatchObject({ exists: true, missing: false, realPath: song })
      expect(result.get(join(root, 'nope.png'))).toMatchObject({
        exists: false, missing: true, error: 'not_found',
      })
    } finally {
      pathAuth.isAllowed.mockImplementation((p: string) => p.startsWith('/allowed'))
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('fs:read-audio-header 未授权路径返回 null', async () => {
    const result = await invoke('fs:read-audio-header', '/forbidden/x.mp3', 4096)
    expect(result).toBeNull()
  })

  it('fs:read-audio-header 空路径返回 null', async () => {
    const result = await invoke('fs:read-audio-header', '', 4096)
    expect(result).toBeNull()
  })

  it('song:save-cover 缺 songId/filePath 返回 null', async () => {
    const result = await invoke('song:save-cover', { songId: '', filePath: '/allowed/x.jpg' })
    expect(result).toBeNull()
  })

  it('song:save-cover 源图未授权返回 null', async () => {
    const result = await invoke('song:save-cover', { songId: 'abc', filePath: '/forbidden/x.jpg' })
    expect(result).toBeNull()
  })

  it('song:save-cover svg 被明确拒绝（不在多格式白名单内，无脚本注入面）', async () => {
    // svg 可携带 <script>，被排除在 COVER_IMAGE_EXTS 之外；即便路径已授权，
    // 也会在格式闸门处于任何文件系统副作用之前返回 null
    const result = await invoke('song:save-cover', { songId: 'abc', filePath: '/allowed/x.svg' })
    expect(result).toBeNull()
  })

  it('cover:extract-embedded 参数非法 / 越权返回 null，不触碰文件系统', async () => {
    expect(await invoke('cover:extract-embedded', null)).toBeNull()
    expect(await invoke('cover:extract-embedded', { songId: '', filePath: '/allowed/a.mp3' })).toBeNull()
    expect(await invoke('cover:extract-embedded', { songId: '../x', filePath: '/allowed/a.mp3' })).toBeNull()
    expect(await invoke('cover:extract-embedded', { songId: 'abc', filePath: '/forbidden/a.mp3' })).toBeNull()
    expect(await invoke('cover:extract-embedded', { songId: 'abc', filePath: 123 })).toBeNull()
  })

  it('cover:extract-embedded 文件不存在时返回 null（不抛错）', async () => {
    const result = await invoke('cover:extract-embedded', { songId: 'abc', filePath: '/allowed/missing.mp3' })
    expect(result).toBeNull()
  })

  it('cover:link-to-song 缺 songId / files 时返回空结果（不触碰文件系统）', async () => {
    const empty = { added: [], primaryPath: null, sharedWith: [], duplicates: [], missing: [] }
    expect(await invoke('cover:link-to-song', { songId: '', files: ['a.png'] })).toEqual(empty)
    expect(await invoke('cover:link-to-song', { songId: 'abc', files: [] })).toEqual(empty)
    expect(await invoke('cover:link-to-song', null as never)).toEqual(empty)
  })

  it('cover:link-to-song 拒绝含路径分隔符 / 上级目录的 songId', async () => {
    const empty = { added: [], primaryPath: null, sharedWith: [], duplicates: [], missing: [] }
    expect(await invoke('cover:link-to-song', { songId: '../x', files: ['a.png'] })).toEqual(empty)
    expect(await invoke('cover:link-to-song', { songId: 'a/b', files: ['a.png'] })).toEqual(empty)
  })
})

describe('曲库快照导出（D7）', () => {
  it('非对象载荷返回 null', async () => {
    expect(await invoke('library:export-snapshot', null as never)).toBeNull()
    expect(await invoke('library:export-snapshot', 'nope' as never)).toBeNull()
  })

  it('用户取消保存对话框返回 null', async () => {
    state.mainWindow = makeWindow() as never
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: true, filePath: undefined } as never)
    expect(await invoke('library:export-snapshot', { songs: [] })).toBeNull()
  })

  it('成功写盘：返回路径，快照含 generatedAt/appVersion，非数组字段归一化为空数组', async () => {
    state.mainWindow = makeWindow() as never
    const outFile = join(tmpdir(), `lib-snapshot-${Date.now()}-${Math.random().toString(36).slice(2)}.json`)
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: outFile } as never)

    const songs = [{ id: 'a', path: '/allowed/a.mp3', title: 'T', artist: 'A', album: '', duration: 100, addedAt: 1, updatedAt: 1 }]
    const result = await invoke('library:export-snapshot', { songs, artists: undefined, albums: 'bad' })

    expect(result).toBe(outFile)
    const written = JSON.parse(readFileSync(outFile, 'utf-8'))
    expect(written.appVersion).toBe('2.0.0-alpha')
    expect(typeof written.generatedAt).toBe('string')
    expect(written.songs).toEqual(songs)
    // artists/albums 非数组 → 归一化为空数组
    expect(written.artists).toEqual([])
    expect(written.albums).toEqual([])
    rmSync(outFile, { force: true })
  })

  it('写盘失败（目标目录不存在）返回 null', async () => {
    state.mainWindow = makeWindow() as never
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({
      canceled: false,
      filePath: join(tmpdir(), 'no-such-dir-xyz', 'out.json'),
    } as never)
    expect(await invoke('library:export-snapshot', { songs: [] })).toBeNull()
    expect(runtimeSpies.err).toHaveBeenCalled()
  })
})

describe('插件配置 / 数据导出（plugin:export-data）', () => {
  const validPayload = { format: 'qy-plugin-data', version: 1, plugins: [] }

  it('非法载荷（非对象 / 魔数不符 / plugins 非数组）返回 null', async () => {
    expect(await invoke('plugin:export-data', null as never)).toBeNull()
    expect(await invoke('plugin:export-data', 'nope' as never)).toBeNull()
    expect(await invoke('plugin:export-data', { format: 'qy-backup', plugins: [] })).toBeNull()
    expect(await invoke('plugin:export-data', { format: 'qy-plugin-data', plugins: 'bad' })).toBeNull()
  })

  it('用户取消保存对话框返回 null', async () => {
    state.mainWindow = makeWindow() as never
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: true, filePath: undefined } as never)
    expect(await invoke('plugin:export-data', validPayload)).toBeNull()
  })

  it('成功写盘：返回路径且文件内容为导出包 JSON', async () => {
    state.mainWindow = makeWindow() as never
    const outFile = join(tmpdir(), `plugin-data-${Date.now()}-${Math.random().toString(36).slice(2)}.json`)
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: outFile } as never)

    const payload = {
      format: 'qy-plugin-data',
      version: 1,
      exportedAt: '2026-12-29T00:00:00.000Z',
      plugins: [{
        id: 'resume',
        config: { enabled: true },
        storage: { resume: { songPath: '/a.mp3', position: 12, savedAt: 1 } },
      }],
    }
    const result = await invoke('plugin:export-data', payload)

    expect(result).toBe(outFile)
    expect(JSON.parse(readFileSync(outFile, 'utf-8'))).toEqual(payload)
    rmSync(outFile, { force: true })
  })

  it('写盘失败（目标目录不存在）返回 null', async () => {
    state.mainWindow = makeWindow() as never
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({
      canceled: false,
      filePath: join(tmpdir(), 'no-such-dir-plugin-xyz', 'out.json'),
    } as never)
    expect(await invoke('plugin:export-data', validPayload)).toBeNull()
  })
})

describe('歌词读取', () => {
  it('lyric:read 空路径返回 null', async () => {
    const result = await invoke('lyric:read', '')
    expect(result).toBeNull()
  })

  it('lyric:read 未授权路径返回 null', async () => {
    const result = await invoke('lyric:read', '/forbidden/song.lrc')
    expect(result).toBeNull()
  })
})

describe('歌词写入（lyric:write）', () => {
  it('空路径 / 非字符串 text 均返回 false（不写盘）', async () => {
    expect(await invoke('lyric:write', '', '[00:00.00]hello')).toBe(false)
    expect(await invoke('lyric:write', '/allowed/x.lrc', 123)).toBe(false)
  })

  it('越权路径返回 false（白名单拦截，不触碰文件系统）', async () => {
    const result = await invoke('lyric:write', '/forbidden/x.lrc', '[00:00.00]hello')
    expect(result).toBe(false)
  })

  it('授权路径但文本超 512KB 上限返回 false（大小守卫先于写盘）', async () => {
    const huge = 'x'.repeat(600 * 1024)
    const result = await invoke('lyric:write', '/allowed/x.lrc', huge)
    expect(result).toBe(false)
  })
})

describe('托盘状态', () => {
  it('tray:set-playing 无托盘时静默跳过', () => {
    state.trayInstance = null
    expect(() => emit('tray:set-playing', true)).not.toThrow()
  })

  it('tray:set-playing 播放态使用播放图标路径', () => {
    const win = makeWindow({ setImage: vi.fn() })
    state.trayInstance = win as never
    state.trayPlayingIconPath = '/tray/playing.png'
    emit('tray:set-playing', true)
    // isPlaying=true 且有播放图标 → 使用 trayPlayingIconPath
    expect(win.setImage).toHaveBeenCalledWith('/tray/playing.png')
  })

  it('tray:set-playing 非播放态回退到默认托盘图标', () => {
    const win = makeWindow({ setImage: vi.fn() })
    state.trayInstance = win as never
    state.trayPlayingIconPath = '/tray/playing.png'
    emit('tray:set-playing', false)
    // isPlaying=false → getTrayIconPath('icon-32x32.png')（Windows 托盘标准尺寸）= '/tray/icon-32x32.png'
    expect(win.setImage).toHaveBeenCalledWith('/tray/icon-32x32.png')
  })

  it('tray:set-playing 托盘已 destroy（will-quit 竞态期）时静默跳过', () => {
    // will-quit 先 destroy 托盘再置 state.trayInstance=null；竞态窗口内
    // 渲染层仍可能发来最后一次广播。守卫需识别 isDestroyed 并静默跳过，
    // 不对 destroyed Tray 调 setImage（否则抛 Object has been destroyed）
    const setImage = vi.fn()
    const destroyedTray = { setImage, isDestroyed: () => true }
    state.trayInstance = destroyedTray as never
    expect(() => emit('tray:set-playing', true)).not.toThrow()
    expect(setImage).not.toHaveBeenCalled()
  })
})

describe('主进程广播白名单', () => {
  // P1-3 发送端身份校验：sender 必须属于「已知窗口」，这里注入一个 webContents.id 与
  // emit 夹具 sender（id=1）一致的主窗口，让用例聚焦在「通道白名单」本身
  beforeEach(() => {
    const win = makeWindow({ isDestroyed: () => false })
    ;(win.webContents as Record<string, unknown>).isDestroyed = () => false
    state.mainWindow = win as never
  })

  it('main:broadcast 未知发送端被拒绝', () => {
    const h = handlers.on.get('main:broadcast')
    expect(h).toBeTruthy()
    h?.({ sender: { id: 999 }, senderFrame: { url: 'file://' } } as never, 'audio-state:update', {})
    expect(runtimeSpies.warn).toHaveBeenCalledWith(
      expect.stringContaining('rejected unknown sender'),
    )
  })

  it('main:broadcast 未知通道被拒绝', () => {
    emit('main:broadcast', 'evil-channel', { data: 1 })
    expect(runtimeSpies.warn).toHaveBeenCalledWith(
      expect.stringContaining('rejected unknown channel: evil-channel'),
    )
  })

  it('main:broadcast 非字符串通道被拒绝', () => {
    emit('main:broadcast', 42 as never, {})
    expect(runtimeSpies.warn).toHaveBeenCalled()
  })

  it('main:broadcast 白名单通道转发到所有窗口', () => {
    const winA = makeWindow()
    const winB = makeWindow()
    // 动态注入两个窗口，getAllWindows 返回可变列表 windowList.list
    windowList.list = [winA, winB]

    emit('main:broadcast', 'audio-state:update', { currentTime: 0, isPlaying: true })
    const sendA = (winA.webContents as { send: (...args: unknown[]) => void }).send
    const sendB = (winB.webContents as { send: (...args: unknown[]) => void }).send
    expect(sendA).toHaveBeenCalledWith('audio-state:update', { currentTime: 0, isPlaying: true })
    expect(sendB).toHaveBeenCalledWith('audio-state:update', { currentTime: 0, isPlaying: true })
  })
})

describe('迷你窗口播放控制白名单', () => {
  it('mini:control 未知动作被拒绝', () => {
    state.mainWindow = makeWindow() as never
    emit('mini:control', 'evil-action', 1)
    expect(runtimeSpies.warn).toHaveBeenCalledWith(
      expect.stringContaining('rejected unknown action: evil-action'),
    )
  })

  it('mini:control 非字符串动作被拒绝', () => {
    state.mainWindow = makeWindow() as never
    emit('mini:control', 99 as never, 1)
    expect(runtimeSpies.warn).toHaveBeenCalled()
  })

  it('mini:control 白名单动作转发 seek 数值', () => {
    const win = makeWindow()
    state.mainWindow = win as never
    emit('mini:control', 'seek', 30.5)
    const send = (win.webContents as { send: (...args: unknown[]) => void }).send
    expect(send).toHaveBeenCalledWith('audio-control', 'seek', 30.5)
  })

  it('mini:control 白名单动作忽略非数值 value', () => {
    const win = makeWindow()
    state.mainWindow = win as never
    emit('mini:control', 'play-pause', 'not-a-number' as never)
    const send = (win.webContents as { send: (...args: unknown[]) => void }).send
    expect(send).toHaveBeenCalledWith('audio-control', 'play-pause', undefined)
  })

  it('mini:control 无主窗口时静默跳过', () => {
    state.mainWindow = null
    expect(() => emit('mini:control', 'play-pause')).not.toThrow()
  })
})


describe('歌曲附件 IPC（白名单 / 穿越 / 回收）', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'qymp-att-'))
    mkdirSync(join(root, 'attachments'), { recursive: true })
    // 附件根目录 = 临时 userData/attachments（handler 每次调用时读 app.getPath）
    vi.mocked(app.getPath).mockReturnValue(root)
    pathAuth.isAllowed.mockImplementation(() => true)
  })

  afterEach(() => {
    vi.mocked(app.getPath).mockReturnValue('/userdata')
    rmSync(root, { recursive: true, force: true })
  })

  it('song:save-attachment 拒绝非白名单扩展名、非法 songId 与不存在的源文件', async () => {
    const exe = join(root, 'a.exe')
    writeFileSync(exe, 'x')
    expect(await invoke('song:save-attachment', { songId: 's1', filePath: exe })).toBeNull()

    const pdf = join(root, 'a.pdf')
    writeFileSync(pdf, 'x')
    // 含路径字符的 songId 直接拒绝（不清洗干净后落盘到另一个目录）
    expect(await invoke('song:save-attachment', { songId: '../evil', filePath: pdf })).toBeNull()
    expect(await invoke('song:save-attachment', { songId: 's1', filePath: join(root, 'missing.pdf') })).toBeNull()
    expect(await invoke('song:save-attachment', { songId: '', filePath: pdf })).toBeNull()
    expect(await invoke('song:save-attachment', { songId: 's1', filePath: '' })).toBeNull()
  })

  it('证件 / 合同落入 attachments/{songId}，侵权附件落入 infringement 子目录，文件名删除分隔符', async () => {
    const pdf = join(root, 'cert.pdf')
    writeFileSync(pdf, 'hello')
    const saved = (await invoke('song:save-attachment', {
      songId: 'song_1', filePath: pdf, fileName: '证书.pdf',
    })) as string
    expect(saved).toBe(join(root, 'attachments', 'song_1', '证书.pdf'))
    expect(readFileSync(saved, 'utf8')).toBe('hello')

    const savedInf = (await invoke('song:save-infringement-attachment', {
      songId: 'song_1', filePath: pdf,
    })) as string
    expect(savedInf).toBe(join(root, 'attachments', 'song_1', 'infringement', 'cert.pdf'))

    // 文件名中的路径分隔符被清洗，始终留在目标目录内
    const escaped = (await invoke('song:save-attachment', {
      songId: 'song_1', filePath: pdf, fileName: 'sub/evil.pdf',
    })) as string
    expect(escaped).toBe(join(root, 'attachments', 'song_1', 'subevil.pdf'))
    // 清洗后仍以 .. 开头的文件名直接拒绝
    expect(await invoke('song:save-attachment', {
      songId: 'song_1', filePath: pdf, fileName: '../../evil.pdf',
    })).toBeNull()
  })

  it('attachment:open / remove-file 只允许 attachments 内白名单普通文件', async () => {
    const outside = join(root, 'outside.pdf')
    writeFileSync(outside, 'x')
    expect(await invoke('attachment:open', outside)).toBe(false)
    expect(await invoke('attachment:remove-file', outside)).toBe(false)
    expect(existsSync(outside)).toBe(true)

    mkdirSync(join(root, 'attachments', 's1'), { recursive: true })
    const txt = join(root, 'attachments', 's1', 'note.txt')
    writeFileSync(txt, 'x')
    expect(await invoke('attachment:open', txt)).toBe(false)
    expect(await invoke('attachment:remove-file', txt)).toBe(false)
    expect(existsSync(txt)).toBe(true)

    const pdf = join(root, 'attachments', 's1', 'cert.pdf')
    writeFileSync(pdf, 'x')
    expect(await invoke('attachment:open', pdf)).toBe(true)
    expect(shellSpy.openPath).toHaveBeenCalledTimes(1)
    expect(await invoke('attachment:remove-file', pdf)).toBe(true)
    expect(existsSync(pdf)).toBe(false)
    // 已删除 / 不存在
    expect(await invoke('attachment:remove-file', pdf)).toBe(false)
    // 非字符串入参
    expect(await invoke('attachment:open', 123)).toBe(false)
    expect(await invoke('attachment:remove-file', null)).toBe(false)
  })

  it('attachment:cascade-remove 仅删除合法 songId 对应的歌曲目录', async () => {
    mkdirSync(join(root, 'attachments', 's1', 'infringement'), { recursive: true })
    writeFileSync(join(root, 'attachments', 's1', 'cert.pdf'), 'x')
    writeFileSync(join(root, 'attachments', 's1', 'infringement', 'shot.png'), 'x')
    mkdirSync(join(root, 'attachments', 'keep'), { recursive: true })
    writeFileSync(join(root, 'attachments', 'keep', 'cert.pdf'), 'x')

    const res = (await invoke('attachment:cascade-remove', ['s1', '../keep', 'nope', 42, ''])) as { removed: number }
    expect(res.removed).toBe(1)
    expect(existsSync(join(root, 'attachments', 's1'))).toBe(false)
    // 异常 songId 被跳过，不误删同名合法目录；空目录不计入 removed
    expect(existsSync(join(root, 'attachments', 'keep', 'cert.pdf'))).toBe(true)
    expect(await invoke('attachment:cascade-remove', 's1')).toEqual({ removed: 0 })
    expect(await invoke('attachment:cascade-remove', [])).toEqual({ removed: 0 })
  })
})

describe('fs:read-audio-header FLAC 按块 seek', () => {
  const ascii = (s: string) => new Uint8Array(Array.from(s, (c) => c.charCodeAt(0)))
  const cat = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
    let off = 0
    for (const p of parts) { out.set(p, off); off += p.length }
    return out
  }
  const u32le = (n: number) => new Uint8Array([n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff])
  const flacBlock = (type: number, body: Uint8Array, last = false) =>
    cat(new Uint8Array([(last ? 0x80 : 0) | type, (body.length >> 16) & 0xff, (body.length >> 8) & 0xff, body.length & 0xff]), body)
  const vorbisBody = (comments: Array<[string, string]>) => {
    const vendor = ascii('libFLAC')
    const entries = comments.map(([k, v]) => {
      const b = ascii(`${k}=${v}`)
      return cat(u32le(b.length), b)
    })
    return cat(u32le(vendor.length), vendor, u32le(entries.length), ...entries)
  }

  it('VORBIS_COMMENT 位于 20KB PADDING 之后（含 ID3v2 前缀）仍能解析出标签', async () => {
    const { parseAudioHeader } = await import('@/parsers/Id3Parser')
    const root = mkdtempSync(join(tmpdir(), 'qy-flac-header-'))
    try {
      // 空 ID3v2 标签：10 字节头（syncsafe tagSize=0），其后紧跟 fLaC
      const id3 = cat(ascii('ID3'), new Uint8Array([3, 0, 0, 0, 0, 0, 0]))
      const data = cat(
        id3,
        ascii('fLaC'),
        flacBlock(0, new Uint8Array(34)),
        flacBlock(1, new Uint8Array(20 * 1024)), // PADDING 将 VORBIS_COMMENT 推到 16KB 之外
        flacBlock(4, vorbisBody([['TITLE', 'LateFlacTitle'], ['ARTIST', 'LateFlacArtist']]), true),
      )
      const file = join(root, 'late.flac')
      writeFileSync(file, data)
      pathAuth.isAllowed.mockImplementation((p: string) => p.startsWith(root))
      const buf = (await invoke('fs:read-audio-header', file, 16384)) as ArrayBuffer | null
      expect(buf).toBeInstanceOf(ArrayBuffer)
      const fields = parseAudioHeader(new Uint8Array(buf!), file)
      expect(fields.title).toBe('LateFlacTitle')
      expect(fields.artist).toBe('LateFlacArtist')
      // 只回传所需元数据块，不把 20KB PADDING 整包带上
      expect(buf!.byteLength).toBeLessThan(1024)
    } finally {
      pathAuth.isAllowed.mockImplementation((p: string) => p.startsWith('/allowed'))
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('fs:read-audio-tag-regions FLAC 按块 seek', () => {
  const ascii = (s: string) => new Uint8Array(Array.from(s, (c) => c.charCodeAt(0)))
  const cat = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
    let off = 0
    for (const p of parts) { out.set(p, off); off += p.length }
    return out
  }
  const u32le = (n: number) => new Uint8Array([n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff])
  const flacBlock = (type: number, body: Uint8Array, last = false) =>
    cat(new Uint8Array([(last ? 0x80 : 0) | type, (body.length >> 16) & 0xff, (body.length >> 8) & 0xff, body.length & 0xff]), body)
  const vorbisBody = (comments: Array<[string, string]>) => {
    const vendor = ascii('libFLAC')
    const entries = comments.map(([k, v]) => {
      const b = ascii(`${k}=${v}`)
      return cat(u32le(b.length), b)
    })
    return cat(u32le(vendor.length), vendor, u32le(entries.length), ...entries)
  }

  it('VORBIS_COMMENT 位于 2MB PADDING 之后时，详情全量分析头部仍能解析出标签', async () => {
    const { parseAudioHeader } = await import('@/parsers/Id3Parser')
    const root = mkdtempSync(join(tmpdir(), 'qy-flac-regions-'))
    try {
      const data = cat(
        ascii('fLaC'),
        flacBlock(0, new Uint8Array(34)),
        flacBlock(1, new Uint8Array(2 * 1024 * 1024 + 1024)), // PADDING 把 VORBIS_COMMENT 推到 2MB 之外
        flacBlock(4, vorbisBody([['TITLE', 'RegionFlacTitle'], ['ARTIST', 'RegionFlacArtist']]), true),
      )
      const file = join(root, 'late.flac')
      writeFileSync(file, data)
      pathAuth.isAllowed.mockImplementation((p: string) => p.startsWith(root))
      const regions = (await invoke('fs:read-audio-tag-regions', file)) as
        | { head: ArrayBuffer; tail: ArrayBuffer; size: number; mtimeMs: number }
        | null
      expect(regions).not.toBeNull()
      expect(regions!.size).toBe(data.length)
      const fields = parseAudioHeader(new Uint8Array(regions!.head), file)
      expect(fields.title).toBe('RegionFlacTitle')
      expect(fields.artist).toBe('RegionFlacArtist')
      // 与扫描口径一致：只拼装所需块，不把 2MB PADDING 整包带上
      expect(regions!.head.byteLength).toBeLessThan(1024)
      // 尾部 128KB 照常附带（虚拟音频数据从 2MB 之后开始）
      expect(regions!.tail.byteLength).toBeGreaterThan(0)
    } finally {
      pathAuth.isAllowed.mockImplementation((p: string) => p.startsWith('/allowed'))
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('非 FLAC 的 ID3 文件回退裸读头部（不误走 FLAC 拼装）', async () => {
    const root = mkdtempSync(join(tmpdir(), 'qy-flac-regions-'))
    try {
      const id3 = cat(ascii('ID3'), new Uint8Array([3, 0, 0, 0, 0, 0, 20]), new Uint8Array(256))
      const file = join(root, 'song.mp3')
      writeFileSync(file, id3)
      pathAuth.isAllowed.mockImplementation((p: string) => p.startsWith(root))
      const regions = (await invoke('fs:read-audio-tag-regions', file)) as { head: ArrayBuffer } | null
      expect(regions).not.toBeNull()
      expect(regions!.head.byteLength).toBe(id3.length)
    } finally {
      pathAuth.isAllowed.mockImplementation((p: string) => p.startsWith('/allowed'))
      rmSync(root, { recursive: true, force: true })
    }
  })
})
