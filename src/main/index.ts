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
import { dirname, join } from 'path'
import { readFileSync } from 'fs'
import { authorizeDirForSession, loadAuthorizedRoots } from './path-auth'
import { registerMediaProtocolHandler, registerMediaScheme } from './media-protocol'
import { isDev, log, warn, err, safeSend, getBuildVersion } from './runtime'
import { startupMark } from './startup-timing'
import { state, type ShortcutRegisterResult } from './state'
import { createMainWindow, ensureMiniWindowVisible, toggleMiniWindow } from './windows'
import { createTray } from './tray'
import { applyBrandingAtStartup } from './branding'
import { registerIPCHandlers } from './ipc'
import { getLaunchPrefs, loadLaunchPrefs } from './launch-prefs'
import { classifyCommandLineFiles, createOpenFileQueue, markExternalLaunch } from './open-files'
import { CUE_UNSUPPORTED_HINT } from '../shared/audio-formats'
import { initAutoUpdate, setAutoUpdateNotifier } from './auto-update'
import { scheduleFsWatcherStart, stopFsWatcher } from './fs-watcher'
import { stopInspection } from './inspection'
import { startPowerMonitor } from './power-monitor'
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
  // R19：两层兜底说明——外层 try/catch 覆盖 err 内部任何同步异常，包括：
  //   1) app ready 前 err 落盘调 app.getPath('userData') 失败（见 runtime.ts）；
  //   2) formatLogArgs 里 JSON.stringify 遇循环引用 / 不可序列化对象抛错。
  // 这两类异常都落在同一 try 内被接住并降级 console.error，取证通道不会反向
  // 崩掉主进程。重构时若拆出 formatLogArgs / 落盘逻辑，必须保持该 try 覆盖范围
  // 不缩小，否则 stringify 循环引用会把 uncaughtException 处理器本身再炸一次。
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

// ============================================================================
// 崩溃诊断
//
// 渲染进程 / GPU / 工具子进程异常退出时，默认只有 stderr 一条无上下文的
// crashpad 告警，无法区分「哪个窗口、什么原因、退出码多少」。统一挂
// render-process-gone / child-process-gone / preload-error 取证日志，
// 并在渲染进程消失时带上 URL 与 PID，便于定位 E2E 偶发崩溃与线上异常。
// 必须早于任何窗口创建（模块加载期）注册。
// ============================================================================
function installCrashDiagnostics(): void {
  const write = (msg: string): void => {
    // err 在 app ready 前调用 app.getPath 会失败，包一层兜底到 console.error
    try {
      err(msg)
    } catch {
      console.error(msg)
    }
  }

  app.on('render-process-gone', (_event, contents, details) => {
    let url = ''
    let pid = -1
    let dumps: string
    try {
      url = contents.getURL()
      pid = contents.getOSProcessId()
    } catch {
      // webContents 可能已销毁，取证字段降级为空
    }
    try {
      dumps = app.getPath('crashDumps')
    } catch {
      dumps = ''
    }
    write(
      `[Main] CRASH render-process-gone pid=${pid} reason=${details.reason} exitCode=${details.exitCode} url=${url} crashDumps=${dumps}`
    )
  })

  app.on('child-process-gone', (_event, details) => {
    write(
      `[Main] CRASH child-process-gone type=${details.type} reason=${details.reason} exitCode=${details.exitCode} name=${details.name ?? ''} service=${details.serviceName ?? ''}`
    )
  })

  app.on('web-contents-created', (_event, contents) => {
    contents.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
      write(`[Main] did-fail-load code=${code} desc=${desc} mainFrame=${isMainFrame} url=${url}`)
    })
    contents.on('preload-error', (_e, preloadPath, error) => {
      write(`[Main] preload-error path=${preloadPath} error=${error?.stack || String(error)}`)
    })
  })
}

installCrashDiagnostics()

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
  // 状态变化推送给渲染层（主窗口）：AboutView / 顶栏更新横幅消费
  setAutoUpdateNotifier((updateState) => {
    safeSend(state.mainWindow?.webContents, 'app:update-status', updateState)
  })
  // 默认关闭：需同时满足「打包态 + MUSIC_PLAYER_ENABLE_AUTO_UPDATE=1 + https 更新源」才启用
  // （判定与事件接线见 auto-update.ts；未启用时状态恒为 disabled，UI 保持手动检查链路）
  const { state: updateState, warnings } = initAutoUpdate({
    isDev: isDev(),
    isPackaged: app.isPackaged,
    envEnabled: process.env.MUSIC_PLAYER_ENABLE_AUTO_UPDATE === '1',
    feedUrl: process.env.MUSIC_PLAYER_UPDATE_FEED_URL,
    updateConfigYaml: readUpdateConfigYaml(),
    currentVersion: getBuildVersion(),
  })
  for (const w of warnings) warn(`[Update] ${w}`)
  if (updateState.status === 'disabled' && app.isPackaged) {
    // 打包态未启用时记录原因，避免「以为开了自动更新」排查无门
    log(`[Update] 自动更新未启用：${updateState.disabledReason ?? '未知原因'}`)
  }
}

/** 读取打包产物里的更新配置（publisherName 等）；不存在时返回 null */
function readUpdateConfigYaml(): string | null {
  try {
    return readFileSync(join(process.resourcesPath, 'app-update.yml'), 'utf8')
  } catch {
    return null
  }
}

// ============================================================================
// 文件关联：由操作系统转交的音频文件
// ============================================================================

const openFileQueue = createOpenFileQueue((files) => {
  safeSend(state.mainWindow?.webContents, 'app:open-files', files)
})
const openLyricQueue = createOpenFileQueue((files) => {
  safeSend(state.mainWindow?.webContents, 'app:open-lyric', files)
})

/** macOS open-file 可能在 app ready 前触发，此时禁止创建 BrowserWindow，先暂存路径 */
const preReadyFiles: string[] = []

/**
 * 处理「由操作系统转交文件」请求（双击文件关联、命令行参数、macOS open-file）。
 *
 * 音频与 .lrc 走不同通道：.lrc 不可播放，交给渲染层打开歌词页（预览或绑定同名音频）。
 * 会话级授权仅覆盖文件所在目录，不持久化到白名单（见 path-auth.ts）。
 */
function handleExternalFiles(argv: readonly string[], opts: { coldStart?: boolean } = {}): void {
  // ready 前不创建任何窗口、不投递队列：等 whenReady 合并 process.argv 后统一处理
  if (!app.isReady()) {
    preReadyFiles.push(...argv)
    return
  }
  const { audio, lyric, cue } = classifyCommandLineFiles(argv)
  // .cue 只是曲目索引（不含音频流）：既不播放也不入库，但要明确告知用户为什么没反应
  for (const f of cue) warn(`[Main] 忽略 ${f}：${CUE_UNSUPPORTED_HINT}`)
  if (audio.length === 0 && lyric.length === 0) return
  // 外部文件唤起：渲染层跳过欢迎页，避免 App 未挂载导致事件投递无人接收
  markExternalLaunch()
  for (const f of audio.concat(lyric)) authorizeDirForSession(dirname(f))

  const miniOnly = audio.length > 0 && lyric.length === 0 && getLaunchPrefs().fileAssocMiniOnly
  if (miniOnly) {
    // 文件关联 → 迷你模式：主窗口保持隐藏（渲染层仍加载并持有 mpv 控制链路）。
    // 热启动时主窗口可能可见，须主动 hide；不可 destroy，否则 window-all-closed 会退出应用
    state.mainWindow?.hide()
    ensureMiniWindowVisible()
  } else {
    // 含 .lrc 或关闭了迷你模式：显示主窗口。
    // 冷启动时主窗口尚未首绘（createMainWindow 已按 show:true 在 ready-to-show 后自行 reveal），
    // 此处不能 show()（会把未首绘的空窗露出来）；只有热启动（窗口早已就绪）才在这里补显示。
    // 不用 webContents.isLoading() 判断：它表示「资源加载中」，与「首次绘制完成」不是同一时序。
    const main = state.mainWindow
    if (!opts.coldStart && main && !main.isDestroyed()) main.show()
    if (audio.length > 0) ensureMiniWindowVisible()
  }
  openFileQueue.push(audio)
  openLyricQueue.push(lyric)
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
    // 已有实例在运行时，外部再次唤起：
    // 1) 先唤醒旧窗口（从隐藏/最小化态恢复并聚焦），避免用户以为"没启动"再点一次
    // 2) 再处理命令行携带的音频/歌词文件（文件关联唤起）
    const main = state.mainWindow
    if (main && !main.isDestroyed()) {
      if (main.isMinimized()) main.restore()
      if (!main.isVisible()) main.show()
      main.focus()
    }
    handleExternalFiles(commandLine)
  })
}

app.whenReady().then(async () => {
  startupMark('whenReady')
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

  // 冷启动首帧即载入启动偏好（文件关联是否隐藏主窗口 / 迷你窗置顶）
  loadLaunchPrefs()
  // 先恢复已授权的音乐库目录，再注册 IPC 与媒体协议，避免首帧读取被误拒
  await loadAuthorizedRoots()
  startupMark('authorizedRootsLoaded')
  registerMediaProtocolHandler()

  // P1-2：权限请求纵深防御。渲染层 CSP + sandbox 已为主要防线，此处为兜底：
  // 默认一律拒绝（cb(false)），按白名单放行。本地音频播放走 local-media:// 协议，
  // 不需要 HTML5 <video> 的 'media' 权限；'clipboard-read'/'clipboard-write' 在
  // 桌面音乐播放器场景也无必要。显式拒绝避免 Electron 系统默认策略失控。
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false)
  })

  // 合并 ready 前 macOS open-file 暂存路径与 argv，统一判定冷启动是否隐藏主窗口
  const coldArgs = [...preReadyFiles, ...process.argv]
  preReadyFiles.length = 0
  const coldLaunch = classifyCommandLineFiles(coldArgs)
  const coldMiniOnly = coldLaunch.audio.length > 0
    && coldLaunch.lyric.length === 0
    && getLaunchPrefs().fileAssocMiniOnly
  // 诊断日志：区分「冷启动文件关联进入迷你模式」与「窗口加载失败」，
  // 否则用户感觉「应用启动后什么都没有」会被误判成白屏
  if (coldMiniOnly) {
    log(`[Main] cold launch mini-only: hide main window, show mini player (audio=${coldLaunch.audio.length}, lyric=${coldLaunch.lyric.length})`)
  }
  startupMark('windowCreated')
  createMainWindow({ show: !coldMiniOnly })
  // 冷启动文件关联：Windows/Linux 通过 argv 传入（macOS 走 open-file 事件）
  // 双队列等渲染层监听注册完成（app:renderer-ready）后再投递，避免 send 被丢弃
  handleExternalFiles(coldArgs, { coldStart: true })
  // 应用持久化品牌（自定义名称/图标）：应用到托盘与窗口图标
  applyBrandingAtStartup()
  const tray = createTray()
  // 冷启动迷你模式兜底：托盘创建失败（图标缺失等）且主窗口被隐藏时，
  // 延迟 800ms 检查迷你窗是否真正可见；仍不可见则显示主窗口，避免「应用启动后完全无窗口」
  if (coldMiniOnly && !tray) {
    warn('[Main] cold launch mini-only but tray creation failed; scheduling mini visibility fallback check')
    setTimeout(() => {
      const mini = state.miniWindow
      const miniVisible = !!mini && !mini.isDestroyed() && mini.isVisible()
      if (!miniVisible) {
        log('[Main] mini window not visible after cold launch; showing main window as fallback')
        const main = state.mainWindow
        if (main && !main.isDestroyed()) {
          main.show()
          main.focus()
        }
      }
    }, 800)
  }
  registerIPCHandlers(() => {
    openFileQueue.markReady()
    openLyricQueue.markReady()
  })
  startupMark('ipcRegistered')
  // 首帧后空闲再启动 chokidar：避免启动期同步递归遍历授权目录 / 系统卷阻塞主进程
  startupMark('fsWatcherScheduled')
  scheduleFsWatcherStart(1200)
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

  // 收集快捷键注册结果，供设置页 UI 展示「被占用 / 注册失败」提示（R10）
  const shortcutResults: ShortcutRegisterResult[] = []
  // S-05: 注册失败时尝试备用加速键，提高在不同系统/已占用快捷键场景下的可用性
  // 失败项仅汇总一条 warn 落盘，避免 13 组快捷键被系统占用时刷 20 条冗余日志
  const shortcutFailures: string[] = []
  const registerWithFallback = (
    primary: string,
    fallback: string | null,
    callback: () => void,
    label: string
  ): void => {
    let ok = false
    if (globalShortcut.register(primary, callback)) {
      ok = true
    } else if (fallback && globalShortcut.register(fallback, callback)) {
      ok = true
    } else {
      shortcutFailures.push(`${label}: ${primary} / ${fallback ?? 'none'}`)
    }
    shortcutResults.push({ label, ok, primary, fallback })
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
      // R10：导航键此前无回落（fallback:null），被系统占用即静默失效；
      // 补一组 CmdOrCtrl+Alt 组合的备用键（macOS 用 Cmd+Option 已被主键占用，改用 CmdOrCtrl+数字）
      const navFallback = process.platform === 'darwin'
        ? `CmdOrCtrl+Alt+${key}`
        : `CmdOrCtrl+Alt+${key}`
      registerWithFallback(accel, navFallback, () => {
        safeSend(state.mainWindow?.webContents, event)
      }, `nav-${key}`)
    }

    // 全局唤起/隐藏迷你播放器（主进程直接切换，不依赖主窗口渲染层）
    const miniPrimary = process.platform === 'darwin' ? 'Cmd+Option+M' : 'Alt+M'
    // R10：Alt+M 此前无回落；补 CmdOrCtrl+M 备用
    const miniFallback = 'CmdOrCtrl+M'
    registerWithFallback(miniPrimary, miniFallback, () => {
      toggleMiniWindow()
    }, 'mini-toggle')

    if (shortcutFailures.length > 0) {
      warn(`[Main] globalShortcut 注册失败 ${shortcutFailures.length} 项（主/备键均被占用）: ${shortcutFailures.join('; ')}`)
    }
    // R10：缓存到共享状态（设置页挂载时主动拉取）+ 即时推送（若渲染层已监听）
    state.shortcutRegisterResults = shortcutResults
    safeSend(state.mainWindow?.webContents, 'shortcut:register-results', shortcutResults)
  }

  registerShortcuts()

  // R1：系统休眠/恢复后重探设备并重启音频与频谱链路（见 power-monitor.ts）
  startPowerMonitor()

  // S-05: before-quit 兜底清理，确保 will-quit 处理失败时快捷键仍会被释放。
  // R4：mpv 优雅停止在 will-quit 里 fire-and-forget 发起（不 preventDefault 拦截，
  // 避免 Playwright E2E app.close() 等不到主进程 exit 而 60s 超时）；这里不重复发。
  app.on('before-quit', () => {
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

  // 首帧汇总由 windows.ts 的 did-finish-load 统一输出（计时单一真源：startup-timing.ts）
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

// ============================================================================
// R4：退出时序 —— 让 mpv 优雅停止与进程退出重叠进行，避免孤儿 mpv 进程
//
// 关键约束（Playwright E2E 行为，playwright-core 43906-43911）：
//   app.close() 经 setCustomCloseHandler 调主进程 app.quit()，断开 node 连接后
//   只等 Electron onExit（主进程真正退出）才 resolve。因此 will-quit 一旦
//   preventDefault 拦住 quit，E2E 收尾就卡在「二次 app.quit() 才放行」上；若放行
//   路径上还有任一 ref 句柄未清空（IPC socket / 未 unref 定时器 / watcher），
//   主进程退不出，onExit 永不触发 → 60s 超时（曾致 49 个用例全挂收尾）。
//
// 方案：will-quit 不 preventDefault，一次 quit 走完 → onExit 正常。mpv 优雅停止
// 用 fire-and-forget：controller.stop() 内部「quit 命令 → QUIT_GRACE_MS(1s) 强杀
// 兜底」有界，且其强杀定时器 unref（见 MpvController.stop），故不挂事件循环；
// 进程退出的最后一瞬 mpv 子进程或已退出、或被 1s 强杀。孤儿风险收敛到「主进程
// 已 exit 而 mpv 仍在收尾」的亚秒级窗口，Windows 上由 Job Object / 句柄继承随父
// 进程回收，可接受。同步清理（watcher / 巡检 / 快捷键）在 will-quit 内完成，
// 托盘 / 桌面背景同帧销毁。
//
// 幂等：mpvQuitStarted 保证重复 will-quit 不重复清理；shutdownMpvManager 内部
// 单例置 null 后再次调用为 no-op。
// ============================================================================
let mpvQuitStarted = false

app.on('will-quit', () => {
  if (mpvQuitStarted) return // 幂等：重复 will-quit 不重复清理
  mpvQuitStarted = true

  // mpv 优雅停止（fire-and-forget，有界）：stop() 内部 quit→1s 强杀兜底，
  // 强杀定时器已 unref，不阻断事件循环排空；主进程退出前 mpv 即已收尾
  void shutdownMpvManager().catch((e) => warn(`[Main] will-quit mpv shutdown failed: ${e}`))

  // 同步释放 watcher / 巡检 / 快捷键（stopFsWatcher 清掉 deferredRoots 等
  // ref 定时器；deferredRoots 的定时器本身已 unref，双重保险）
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
  handleExternalFiles([filePath])
})
