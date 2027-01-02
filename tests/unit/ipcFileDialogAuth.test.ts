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
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs'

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
// ============================================================================
// 拖入目录（fs:prepare-dropped-directory）：与系统对话框同权的预检 + 令牌签发
// ============================================================================

describe('fs:prepare-dropped-directory 拖入目录预检与令牌', () => {
  /** 真实临时目录（tmpdir 在 Windows 属扫描策略排除项，与上方用例同口径放 cwd 下） */
  function makeTempFolder(): { base: string; folder: string } {
    const base = mkdtempSync(join(process.cwd(), '.dlg-drop-'))
    const folder = join(base, 'Music')
    mkdirSync(folder)
    return { base, folder }
  }

  it('合法目录签发一次性令牌，确认后消费且不能重放', async () => {
    const { base, folder } = makeTempFolder()
    try {
      const result = (await invokeHandler('fs:prepare-dropped-directory', folder)) as { ok: boolean }
      expect(result).toEqual({ ok: true })
      expect(authSpies.persist).not.toHaveBeenCalled() // 预检只签令牌，不授权

      // 用户确认后消费令牌（与系统对话框完全同一授权通道）
      expect(await invokeHandler('fs:authorize-directory', folder)).toBe(true)
      expect(authSpies.persist).toHaveBeenCalledWith(folder)

      // 一次性：同一路径不能二次消费
      expect(await invokeHandler('fs:authorize-directory', folder)).toBe(false)
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('拖入的是文件（非文件夹）时拒绝且不签令牌', async () => {
    authSpies.persist.mockReset()
    const { base, folder } = makeTempFolder()
    const file = join(folder, 'song.mp3')
    writeFileSync(file, 'x')
    try {
      const result = (await invokeHandler('fs:prepare-dropped-directory', file)) as { ok: boolean; reason?: string }
      expect(result.ok).toBe(false)
      expect(String(result.reason)).toContain('不是文件夹')
      // 无令牌：确认授权必然失败
      expect(await invokeHandler('fs:authorize-directory', file)).toBe(false)
      expect(authSpies.persist).not.toHaveBeenCalled()
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('不存在的路径拒绝；非字符串入参按不可信输入拒绝', async () => {
    authSpies.persist.mockReset()
    const missing = join(process.cwd(), '.dlg-drop-missing', 'nope')
    const r1 = (await invokeHandler('fs:prepare-dropped-directory', missing)) as { ok: boolean }
    expect(r1.ok).toBe(false)

    const r2 = (await invokeHandler('fs:prepare-dropped-directory', 12345)) as { ok: boolean }
    expect(r2.ok).toBe(false)
    expect(await invokeHandler('fs:authorize-directory', missing)).toBe(false)
    expect(authSpies.persist).not.toHaveBeenCalled()
  })

  it('新令牌覆盖旧令牌；错配确认会消费令牌（防试探重放）', async () => {
    const a = makeTempFolder()
    const b = makeTempFolder()
    try {
      expect(await invokeHandler('fs:prepare-dropped-directory', a.folder)).toEqual({ ok: true })
      expect(await invokeHandler('fs:prepare-dropped-directory', b.folder)).toEqual({ ok: true })
      // 旧令牌被同 sender 新拖入覆盖；确认 a 属错配 → 失败且消费掉 b 的令牌
      expect(await invokeHandler('fs:authorize-directory', a.folder)).toBe(false)
      expect(await invokeHandler('fs:authorize-directory', b.folder)).toBe(false)
      expect(authSpies.persist).not.toHaveBeenCalled()
      // 重新拖入 b 后确认成功：覆盖语义对用户始终成立（最近一次拖入可确认）
      expect(await invokeHandler('fs:prepare-dropped-directory', b.folder)).toEqual({ ok: true })
      expect(await invokeHandler('fs:authorize-directory', b.folder)).toBe(true)
      expect(authSpies.persist).toHaveBeenCalledWith(b.folder)
    } finally {
      rmSync(a.base, { recursive: true, force: true })
      rmSync(b.base, { recursive: true, force: true })
    }
  })

  it('非主窗口 sender 拖入被拒绝', async () => {
    const { base, folder } = makeTempFolder()
    try {
      const handler = handlers.get('fs:prepare-dropped-directory')!
      const otherSender = { id: 3, mainFrame: {} }
      const r = (await handler({ sender: otherSender, senderFrame: otherSender.mainFrame }, folder)) as { ok: boolean }
      expect(r.ok).toBe(false)
      // 主窗口令牌未被污染：其他 sender 也无法消费
      expect(await invokeHandler('fs:authorize-directory', folder)).toBe(false)
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })
})

// ============================================================================
// 拖入音频文件（fs:prepare-dropped-audio-files）：逐项校验 + 会话级授权所在目录
// ============================================================================

describe('fs:prepare-dropped-audio-files 拖入音频文件校验与会话授权', () => {
  function makeTempDir(): { base: string; mp3: string; flac: string; txt: string } {
    const base = mkdtempSync(join(process.cwd(), '.dlg-dropa-'))
    const mp3 = join(base, 'song.mp3')
    const flac = join(base, 'song.flac')
    const txt = join(base, 'note.txt')
    writeFileSync(mp3, 'x')
    writeFileSync(flac, 'x')
    writeFileSync(txt, 'x')
    return { base, mp3, flac, txt }
  }

  beforeEach(() => {
    handlers.clear()
    authSpies.persist.mockClear()
    authSpies.session.mockClear()
    state.mainWindow = { webContents: mainSender } as never
    registerIPCHandlers()
  })

  it('合法音频文件通过并对其所在目录做会话级授权（不写白名单）', async () => {
    const { base, mp3, flac } = makeTempDir()
    try {
      const r = (await invokeHandler('fs:prepare-dropped-audio-files', [mp3, flac])) as {
        ok: string[]
        rejected: Array<{ path: string; reason: string }>
      }
      expect(r.ok).toEqual([mp3, flac])
      expect(r.rejected).toEqual([])
      // 仅会话授权，且按所在目录授权（与 fs:open-files 同权）
      expect(authSpies.session).toHaveBeenCalledWith(dirname(mp3))
      expect(authSpies.persist).not.toHaveBeenCalled()
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('非音频扩展名 / 目录（即使名为 .mp3）/ 不存在 / 非法入参逐项拒绝且不授权', async () => {
    const { base, txt } = makeTempDir()
    const missing = join(base, 'nope.mp3')
    const dirNamedMp3 = join(base, 'fake.mp3')
    mkdirSync(dirNamedMp3)
    try {
      const r = (await invokeHandler('fs:prepare-dropped-audio-files', [
        txt,
        dirNamedMp3,
        missing,
        'relative/a.mp3',
        12345,
      ])) as { ok: string[]; rejected: Array<{ path: string; reason: string }> }
      expect(r.ok).toEqual([])
      expect(r.rejected).toHaveLength(5)
      const reasons = r.rejected.map((x) => x.reason)
      expect(reasons).toContain('不是支持的音频格式')
      expect(reasons).toContain('不是文件')
      expect(reasons).toContain('文件不存在或不可读')
      expect(reasons).toContain('路径无效')
      expect(authSpies.session).not.toHaveBeenCalled()
      expect(authSpies.persist).not.toHaveBeenCalled()
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('混合列表：通过的进 ok、其余进 rejected 并带原因', async () => {
    const { base, mp3, txt } = makeTempDir()
    try {
      const r = (await invokeHandler('fs:prepare-dropped-audio-files', [mp3, txt])) as {
        ok: string[]
        rejected: Array<{ path: string; reason: string }>
      }
      expect(r.ok).toEqual([mp3])
      expect(r.rejected).toEqual([{ path: txt, reason: '不是支持的音频格式' }])
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('非主窗口 sender 被拒绝且不授权任何目录', async () => {
    const { base, mp3 } = makeTempDir()
    try {
      const handler = handlers.get('fs:prepare-dropped-audio-files')!
      const otherSender = { id: 4, mainFrame: {} }
      const r = (await handler({ sender: otherSender, senderFrame: otherSender.mainFrame }, [mp3])) as {
        ok: string[]
        rejected: unknown[]
      }
      expect(r.ok).toEqual([])
      expect(authSpies.session).not.toHaveBeenCalled()
      expect(authSpies.persist).not.toHaveBeenCalled()
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('不消费文件夹确认令牌：目录预检 → 音频会话授权 → 确认目录仍成功', async () => {
    const { base, mp3 } = makeTempDir()
    const folder = join(base, 'Music')
    mkdirSync(folder)
    try {
      expect(await invokeHandler('fs:prepare-dropped-directory', folder)).toEqual({ ok: true })
      const r = (await invokeHandler('fs:prepare-dropped-audio-files', [mp3])) as { ok: string[] }
      expect(r.ok).toEqual([mp3])
      // 音频会话授权走的是独立通道，未触碰 sender 的一次性令牌
      expect(await invokeHandler('fs:authorize-directory', folder)).toBe(true)
      expect(authSpies.persist).toHaveBeenCalledWith(folder)
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })
})
