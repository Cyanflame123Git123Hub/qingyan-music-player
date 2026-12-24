/**
 * 文件对话框的授权级别
 *
 * 策略：用户在对话框里「选目录」（曲库）→ 持久授权，重启后仍要能扫描；
 *      「选文件」（当前仅用于选一张封面图片）→ 仅本次会话授权。
 * 若选文件也走持久化，用户随手挑一张下载目录里的图，就会把整个下载目录
 * 永久写进 allowed-roots.json，之后每次启动都能读取该目录下的任意文件。
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { dirname, join } from 'path'
import { mkdtempSync, mkdirSync, rmSync } from 'fs'

/** 捕获 registerIPCHandlers 注册的处理器 */
const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())

/** path-auth 的两种授权级别替身 */
const authSpies = vi.hoisted(() => ({
  persist: vi.fn(),
  session: vi.fn(),
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => {
      handlers.set(channel, fn)
    },
    on: vi.fn(),
  },
  dialog: { showOpenDialog: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
  // runtime.ts 在模块加载时执行 MAIN_DIR = join(app.getAppPath(), ...)，
  // path-auth 用 app.getPath() 拼接 covers / allowed-roots 路径，两者都需存在。
  app: {
    isPackaged: false,
    getAppPath: () => '/app',
    getPath: () => '/userdata',
  },
  net: { fetch: vi.fn() },
}))

vi.mock('@main/path-auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@main/path-auth')>()
  return {
    ...actual,
    // registerIPCHandlers 末尾会调用 startFsWatcher()，其内部依赖 getWatchableRoots()；
    // 返回空列表让 watcher 直接跳过，避免触碰 chokidar 与真实文件系统。
    getWatchableRoots: () => [],
    authorizeDir: authSpies.persist,
    authorizeDirForSession: authSpies.session,
  }
})

import { registerIPCHandlers } from '@main/ipc'
import { state } from '@main/state'
import { dialog } from 'electron'

/** 主窗口 webContents 替身：主进程仅信任 from mainWindow/mainFrame 的目录授权 */
const mainSender = { id: 1, mainFrame: {}, send: vi.fn() }

/** 触发某个已注册的 handle 型处理器（默认以主窗口身份调用） */
async function invokeHandler(
  channel: string,
  ...args: unknown[]
): Promise<unknown> {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`未注册的 IPC 通道: ${channel}`)
  const event = { sender: mainSender, senderFrame: mainSender.mainFrame }
  return handler(event, ...args)
}

describe('IPC 文件对话框的授权级别', () => {
  beforeEach(() => {
    handlers.clear()
    authSpies.persist.mockClear()
    authSpies.session.mockClear()
    state.mainWindow = { webContents: mainSender } as never
    registerIPCHandlers()
  })

  it('选文件（封面图片）只做会话级授权，不写白名单', async () => {
    const file = 'C:\\Users\\me\\Downloads\\cover.jpg'
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: false, filePaths: [file] } as never)

    const result = await invokeHandler('fs:open-files')

    expect(result).toEqual([file])
    expect(authSpies.session).toHaveBeenCalledWith(dirname(file))
    expect(authSpies.persist).not.toHaveBeenCalled()
  })

  it('选目录（曲库）不自动授权，确认后消费一次性令牌显式授权', async () => {
    // 授权前会校验「存在 + 是目录 + 可读」，故用真实目录；
    // 不放 tmpdir（Windows 下位于 AppData，属扫描策略的排除项）。
    const base = mkdtempSync(join(process.cwd(), '.dlg-auth-'))
    const folder = join(base, 'Music')
    mkdirSync(folder)
    try {
      vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: false, filePaths: [folder] } as never)

      // C3：选目录仅返回路径，不自动持久化授权
      const result = await invokeHandler('fs:open-directory')
      expect(result).toBe(folder)
      expect(authSpies.persist).not.toHaveBeenCalled()
      expect(authSpies.session).not.toHaveBeenCalled()

      // 用户确认后通过 fs:authorize-directory 显式授权（路径与对话框一致）
      expect(await invokeHandler('fs:authorize-directory', folder)).toBe(true)
      expect(authSpies.persist).toHaveBeenCalledWith(folder)

      // 一次性令牌：再次授权同一路径被拒绝
      expect(await invokeHandler('fs:authorize-directory', folder)).toBe(false)
      expect(authSpies.persist).toHaveBeenCalledTimes(1)
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('未经过系统目录对话框时，直接自报路径授权被拒绝', async () => {
    expect(await invokeHandler('fs:authorize-directory', 'E:\\Secrets')).toBe(false)
    expect(authSpies.persist).not.toHaveBeenCalled()
  })

  it('确认路径与对话框返回路径不一致时拒绝授权并消费令牌', async () => {
    const folder = 'E:\\Music'
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: false, filePaths: [folder] } as never)
    expect(await invokeHandler('fs:open-directory')).toBe(folder)

    expect(await invokeHandler('fs:authorize-directory', 'E:\\Other')).toBe(false)
    expect(authSpies.persist).not.toHaveBeenCalled()
    // 令牌已被消费，原路径也不能再使用（防试探重放）
    expect(await invokeHandler('fs:authorize-directory', folder)).toBe(false)
    expect(authSpies.persist).not.toHaveBeenCalled()
  })

  it('非主窗口 sender 无法选择或授权目录', async () => {
    const folder = 'E:\\Music'
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: false, filePaths: [folder] } as never)
    const otherSender = { id: 2, mainFrame: {} }
    const handler = handlers.get('fs:open-directory')!
    expect(await handler({ sender: otherSender, senderFrame: otherSender.mainFrame })).toBeNull()
    expect(await handler({ sender: mainSender, senderFrame: mainSender.mainFrame })).toBe(folder)
    // 其他 sender 即使拿着路径也无法消费主窗口令牌
    const authHandler = handlers.get('fs:authorize-directory')!
    expect(await authHandler({ sender: otherSender, senderFrame: otherSender.mainFrame }, folder)).toBe(false)
  })

  it('取消选择时不授权任何目录', async () => {
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: true, filePaths: [] } as never)

    expect(await invokeHandler('fs:open-files')).toEqual([])
    expect(authSpies.session).not.toHaveBeenCalled()
    expect(authSpies.persist).not.toHaveBeenCalled()
  })
})