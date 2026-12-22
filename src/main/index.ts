/**
 * Electron 主进程入口
 *
 * 职责：
 * - 应用生命周期（单实例、就绪、退出）
 * - 全局快捷键
 * - 自动更新
 * - 文件关联
 *
 * 其余职责已拆分到同目录模块：
 * runtime（环境 / 路径工具）、path-auth（路径授权）、state（共享状态）、
 * windows（窗口）、tray（托盘）、ipc（IPC 路由）。
 */

import { app, BrowserWindow, globalShortcut, session } from 'electron'
import { autoUpdater } from '@electron/updater'
import { dirname, join } from 'path'
import { authorizeDirForSession, loadAuthorizedRoots } from './path-auth'
import { registerMediaProtocolHandler, registerMediaScheme } from './media-protocol'
import { isDev, log, warn, err, safeSend } from './runtime'
import { state } from './state'
import { createMainWindow } from './windows'
import { createTray } from './tray'
import { applyBrandingAtStartup } from './branding'
import { registerIPCHandlers } from './ipc'
import { audioFilesFromCommandLine, createOpenFileQueue } from './open-files'
import { stopFsWatcher } from './fs-watcher'
import { stopInspection } from './inspection'
import { shutdownMpvManager } from './mpv/MpvManager'

/**
 * Windows Application User Model ID：必须与 package.json 的 build.appId 一致。
 * electron-builder NSIS 安装器会通过 WinShell::SetLnkAUMI 把该值写入桌面/开始菜单
 * 快捷方式；运行时设置相同值才能让任务栏分组、跳转列表与系统通知来源名对齐。
 * 设为其它值（如自定义应用名）反而会导致固定项与运行窗口分组分裂。
 */
const APP_USER_MODEL_ID = 'com.qingyan.musicplayer'

// ============================================================================
// 主进程全局异常兜底
//
// 主进程此前无任何 uncaughtException / unhandledRejection 处理器：任何一次未捕获
// 的同步异常（典型是「窗口已销毁仍 webContents.send」「globalShortcut 回调抛错」）
// 都会让主进程直接崩溃、应用整体退出。桌面应用宜「记录取证后尽力继续」，把偶发竞态
// 从「应用崩溃」降级为「一条 err 日志」，由渲染侧 ErrorBoundary 与各模块的
// isDestroyed 守卫兜住后续状态。必须在模块加载期（早于 app ready）挂上。
// ============================================================================
function installGlobalProcessGuards(): void {
  process.on('uncaughtException', (error: unknown) => {
    // err 在 app ready 之前调用 app.getPath 会失败，故再包一层兜底到 console.error
    try {
      err('[Main] uncaughtException (kept running):', error)
    } catch {
      console.error('[Main] uncaughtException:', error)
    }
  })
  process.on('unhandledRejection', (reason: unknown) => {
    try {
      err('[Main] unhandledRejection:', reason instanceof Error ? reason : new Error(String(reason)))
    } catch {
      console.error('[Main] unhandledRejection:', reason)
    }
  })
}

installGlobalProcessGuards()

// 必须在 app ready 之前声明自定义媒体协议（见 media-protocol.ts）
registerMediaScheme()

// ============================================================================
// E2E 隔离门控（仅测试环境）
//
// 环境变量 QYMP_E2E_USER_DATA_DIR 由 E2E 基座（tests/e2e/electron/fixtures/electronApp.ts）
// 注入，指向每次启动隔离的 userData 目录。主进程在 ready 之前 setPath，
// 避免与真实用户配置/DevToolsActivePort 串扰。生产环境该变量不存在，无副作用。
// ============================================================================
const e2eUserDataDir = process.env.QYMP_E2E_USER_DATA_DIR
if (e2eUserDataDir) {
  app.setPath('userData', e2eUserDataDir)
  app.setPath('crashDumps', join(e2eUserDataDir, 'crashDumps'))
}

// ============================================================================
// 自动更新
// ============================================================================

function setupAutoUpdater(): void {
  if (!isDev() && app.isPackaged) {
    const updateFeedUrl = process.env.MUSIC_PLAYER_UPDATE_FEED_URL
    const enableAutoUpdate = process.env.MUSIC_PLAYER_ENABLE_AUTO_UPDATE === '1'

    if (enableAutoUpdate && updateFeedUrl) {
      autoUpdater.setFeedURL({ provider: 'generic', url: updateFeedUrl })
      autoUpdater.autoDownload = false
      autoUpdater.autoInstallOnAppQuit = true
    }
  }
}

// ============================================================================
// 文件关联：由操作系统转交的音频文件
// ============================================================================

const openFileQueue = createOpenFileQueue((files) => {
  safeSend(state.mainWindow?.webContents, 'app:open-files', files)
})

/**
 * 处理「打开音频文件」请求（双击文件关联、命令行参数、macOS open-file）。
 *
 * 这些路径只做会话级授权：用户的意图是「打开这个文件」，而不是把其所在目录
 * 永久加入白名单（见 path-auth.ts 中 authorizeDirForSession 的说明）。
 */
function handleOpenFiles(files: string[]): void {
  if (files.length === 0) return
  for (const f of files) authorizeDirForSession(dirname(f))
  state.mainWindow?.show()
  openFileQueue.push(files)
}

// ============================================================================
// 应用生命周期
// ============================================================================

// 防止多实例
const isFirstInstance = app.requestSingleInstanceLock()
if (!isFirstInstance) {
  app.quit()
} else {
  app.on('second-instance', (_event, commandLine) => {
    // 已有实例在运行时，外部再次打开音频文件
    handleOpenFiles(audioFilesFromCommandLine(commandLine))
  })
}

app.whenReady().then(async () => {
  // 尽早设置 AUMID（在创建窗口/显示通知之前），开发模式与打包后均生效
  if (process.platform === 'win32') {
    try {
      app.setAppUserModelId(APP_USER_MODEL_ID)
    } catch (e) {
      warn('[Main] setAppUserModelId failed:', (e as Error).message)
    }
  }
  log('[Main] App ready, isPackaged:', app.isPackaged)
  log('[Main] resourcesPath:', process.resourcesPath)
  log('[Main] appPath:', app.getAppPath())

  // 先恢复已授权的音乐库目录，再注册 IPC 与媒体协议，避免首帧读取被误拒
  await loadAuthorizedRoots()
  registerMediaProtocolHandler()

  // P1-2：权限请求纵深防御。渲染层 CSP + sandbox 已为主要防线，此处为兜底：
  // 默认一律拒绝（cb(false)），按白名单放行。本地音频播放走 local-media:// 协议，
  // 不需要 HTML5 <video> 的 'media' 权限；'clipboard-read'/'clipboard-write' 在
  // 桌面音乐播放器场景也无必要。显式拒绝避免 Electron 系统默认策略失控。
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false)
  })

  const win = createMainWindow()
  // 冷启动时 argv 里的文件在本函数执行时已被解析出来，而渲染进程此时尚未加载完成，
  // 必须等 did-finish-load 后再投递，否则 send 会被丢弃、文件关联静默失效
  win.webContents.once('did-finish-load', () => openFileQueue.markReady())
  // 冷启动文件关联：Windows/Linux 通过 argv 传入（macOS 走 open-file 事件）
  handleOpenFiles(audioFilesFromCommandLine(process.argv))
  // 应用持久化品牌（自定义名称/图标）：应用到托盘与窗口图标
  applyBrandingAtStartup()
  createTray()
  registerIPCHandlers()
  setupAutoUpdater()

  // ===== 全局快捷键 =====
  // 媒体控制：Ctrl/Cmd + 数字键
  const mediaShortcuts: Array<{ key: string; event: string }> = [
    { key: '1', event: 'global-shortcut:play-pause' },
    { key: '2', event: 'global-shortcut:prev' },
    { key: '3', event: 'global-shortcut:next' },
    { key: '4', event: 'global-shortcut:mute' },
    { key: '5', event: 'global-shortcut:volume-up' },
    { key: '6', event: 'global-shortcut:volume-down' },
  ]

  // 页面导航：Alt/Cmd+Option + 数字键（0=日记首页, 1=播放, 2=歌单, 3=音乐库, 4=歌词, 5=设置）
  const navShortcuts: Array<{ key: string; event: string }> = [
    { key: '0', event: 'global-shortcut:nav-diary' },
    { key: '1', event: 'global-shortcut:nav-player' },
    { key: '2', event: 'global-shortcut:nav-playlist' },
    { key: '3', event: 'global-shortcut:nav-library' },
    { key: '4', event: 'global-shortcut:nav-lyrics' },
    { key: '5', event: 'global-shortcut:nav-settings' },
  ]

  // S-05: 注册失败时尝试备用加速键，提高在不同系统/已占用快捷键场景下的可用性
  const registerWithFallback = (
    primary: string,
    fallback: string | null,
    callback: () => void,
    label: string
  ): void => {
    if (globalShortcut.register(primary, callback)) return
    warn(`[Main] Failed to register primary shortcut ${label} (${primary})`)
    if (fallback && globalShortcut.register(fallback, callback)) return
    warn(
      `[Main] Failed to register fallback shortcut ${label} (${fallback ?? 'none'}) — giving up`
    )
  }

  const registerShortcuts = () => {
    for (const { key, event } of mediaShortcuts) {
      const primary =
        process.platform === 'darwin' ? `Cmd+${key}` : `Control+${key}`
      // 备用：CmdOrCtrl 组合键（兼容跨平台已注册 Ctrl+数字的冲突场景）
      const fallback = `CmdOrCtrl+Shift+${key}`
      registerWithFallback(primary, fallback, () => {
        safeSend(state.mainWindow?.webContents, event)
      }, `media-${key}`)
    }

    for (const { key, event } of navShortcuts) {
      const accel = process.platform === 'darwin'
        ? `CommandOption+${key}`   // Cmd+Option+数字
        : `Alt+${key}`            // Alt+数字
      registerWithFallback(accel, null, () => {
        safeSend(state.mainWindow?.webContents, event)
      }, `nav-${key}`)
    }
  }

  registerShortcuts()

  // S-05: before-quit 兜底清理，确保 will-quit 处理失败时快捷键仍会被释放
  app.on('before-quit', () => {
    void shutdownMpvManager().catch((e) => warn(`[Main] before-quit mpv shutdown failed: ${e}`))
    try {
      globalShortcut.unregisterAll()
    } catch (e) {
      warn(`[Main] before-quit unregisterAll failed: ${e}`)
    }
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow()
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('will-quit', () => {
  globalShortcut.unregisterAll()
  stopFsWatcher()
  stopInspection()
  // 桌面背景窗口退出前销毁（避免透明窗口残留到进程结束）
  const desktopBg = state.desktopBackgroundWindow
  if (desktopBg && !desktopBg.isDestroyed()) desktopBg.destroy()
  state.desktopBackgroundWindow = null
  state.desktopBackground.enabled = false
  state.trayInstance?.destroy()
  // destroy 后引用归零：退出竞态期渲染层仍在发 tray:set-playing 时，
  // ipc 侧守卫可识别「已销毁托盘」静默跳过，避免对 destroyed Tray 调 setImage
  state.trayInstance = null
})

// 处理文件关联打开（macOS 双击文件；该事件可能在 app ready 之前触发）
app.on('open-file', (event, filePath: string) => {
  event.preventDefault()
  handleOpenFiles(audioFilesFromCommandLine([filePath]))
})
