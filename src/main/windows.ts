/**
 * 主进程窗口管理
 *
 * 负责创建主窗口与迷你窗口，并维护窗口引用的共享状态。
 */

import { app, BrowserWindow, Menu, screen } from 'electron'
import { existsSync, promises as fsPromises } from 'fs'
import { join } from 'path'
import { MAIN_DIR, getHTMLPath, getTaskbarIconPath, isDev, log, warn, err, safeSend, startupLog } from './runtime'
import { getEffectiveAppName } from './branding'
import { getLaunchPrefs } from './launch-prefs'
import { state } from './state'
import { startupMark, startupSummary } from './startup-timing'
import {
  MINI_WIN_WIDTH as SHARED_MINI_WIN_WIDTH,
  MINI_WIN_HEIGHT_COLLAPSED as SHARED_MINI_WIN_HEIGHT_COLLAPSED,
  MINI_WIN_HEIGHT_EXPANDED as SHARED_MINI_WIN_HEIGHT_EXPANDED,
} from '../shared/miniGeometry'
import {
  DESKTOP_BG_COVER_WORKAREA,
  DESKTOP_BG_ALWAYS_ON_TOP,
  DESKTOP_BG_SKIP_TASKBAR,
} from '../shared/desktopBackgroundGeometry'
import {
  clampMiniPosition,
  clampToBounds,
  MAIN_WINDOW_DEFAULT_GEOMETRY,
  readMainWindowGeometry,
  writeMainWindowGeometry,
  type MainWindowGeometry,
} from '../shared/window-geometry'
import type { LayoutMode } from '../shared/layoutMode'

/**
 * 迷你播放器让位规则（主界面优先）
 *
 * 迷你窗口是「主界面的替身」而非平级第二窗口：主界面成为前台时自动收起，
 * 主界面让出前台（隐藏 / 最小化 / 关闭到托盘）时代班恢复。
 * autoHidden 用于区分「被动收起」与「用户手动关闭」——只有前者会被自动恢复，
 * 用户主动关掉的绝不复活，否则会变成关不掉的顽固悬浮窗。
 */
let miniAutoHidden = false

/**
 * S-10: 导航加固
 *
 * 渲染进程不应被导航到外部地址，也不应弹出新窗口（否则外部页面会继承 preload 能力）。
 * 统一的收紧策略：阻止一切页面自发导航，拒绝所有 window.open。
 */
function hardenNavigation(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event, url) => {
    warn(`[Main] Blocked in-page navigation to: ${url}`)
    event.preventDefault()
  })
}

/** 文件关联冷启动可隐藏主窗口：渲染层仍加载并持有音频链路，仅不显示 */
export function createMainWindow(options: { show?: boolean } = {}): BrowserWindow {
  // R3：恢复上一次窗口几何（持久化 → 按显示器 workArea 夹紧 → 最大化态）
  const userDataDir = app.getPath('userData')
  const savedGeometryPromise = readMainWindowGeometry(userDataDir)
  const defaultGeom = MAIN_WINDOW_DEFAULT_GEOMETRY

  const win = new BrowserWindow({
    width: defaultGeom.width,
    height: defaultGeom.height,
    minWidth: 900,
    minHeight: 600,
    // 统一先隐藏，等 ready-to-show（首次绘制完成）后再显示：
    // 原 `show: options.show ?? true` 会让窗口在 loadURL 完成前就出现，
    // 此时页面尚未首绘，用户先看到一整块纯 backgroundColor 空窗（即「欢迎页之前的空白」）
    show: false,
    frame: false, // 无边框窗口
    backgroundColor: '#0a0a0f',
    icon: join(MAIN_DIR, '../../assets/build/icon.ico'),
    webPreferences: {
      preload: join(MAIN_DIR, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  state.mainWindow = win
  // 空窗诊断：创建瞬间必须不可见，等待 ready-to-show 后再显示
  startupLog(`[Main] main window created (visible=${win.isVisible()})`)

  // 主窗口 OS 层标题跟随自定义品牌名（页面内 Titlebar 同名；applyBranding 在
  // 品牌变更/清除时同步 setTitle，这里补启动即生效的第一帧）
  win.setTitle(getEffectiveAppName())

  // 首次绘制完成后再显示窗口（冷启动文件关联「仅迷你」隐藏主窗口时保持隐藏）
  let revealed = false
  let pendingMaximize = false
  let revealFallbackTimer: ReturnType<typeof setTimeout> | null = null
  const applyPendingMaximize = (): void => {
    // 隐藏态 maximize 会在 Windows 上把窗口提前显出来，必须等窗口真正可见后再补
    if (pendingMaximize && !win.isDestroyed() && win.isVisible()) {
      pendingMaximize = false
      win.maximize()
    }
  }
  const reveal = (): void => {
    if (revealed || win.isDestroyed()) return
    revealed = true
    // 空窗诊断：显窗前仍应为 false，确保首绘完成后才 show()
    startupLog(`[Main] main window reveal (visibleBeforeReveal=${win.isVisible()}, allowShow=${options.show !== false})`)
    if (options.show === false) return
    win.show()
    applyPendingMaximize()
  }
  win.once('ready-to-show', reveal)
  win.on('show', applyPendingMaximize)

  // R3：恢复后应用持久化的位置 / 尺寸 / 最大化态；越界回落默认
  void savedGeometryPromise.then((savedGeom) => {
    const main = state.mainWindow
    if (!main || main.isDestroyed()) return
    const clamped = clampToBounds(savedGeom ?? defaultGeom, allWorkAreas())
    if (clamped.maximized) {
      // 仅迷你冷启动时主窗口未显示，不能 maximize（否则会被系统带出屏幕）；
      // 记 pendingMaximize，由后续任意 show 路径在显示后补上
      if (main.isVisible()) main.maximize()
      else pendingMaximize = true
    } else {
      main.setBounds({ x: clamped.x, y: clamped.y, width: clamped.width, height: clamped.height })
    }
  }).catch((e) => warn('[Main] 主窗口几何恢复失败:', e))

  // R3：几何变化时写回（resize / maximize / unmaximize / close；不挂 hide，隐藏不改几何）
  // 用闭包 win 而非 state.mainWindow：后者在 closed 回调里已置 null，且 closed 时
  // isDestroyed() 为 true 会让保存提前返回。改挂 close（销毁前）并直读 win。
  const saveGeometry = (target: BrowserWindow): void => {
    try {
      const maximized = target.isMaximized()
      const bounds = target.getBounds()
      // 最大化时 getBounds 返回的是最大化后的屏幕尺寸，持久化前记 maximized=true，
      // 恢复时先 maximize() 让系统接管位置，避免「先 setBounds 再 maximize」的抖动
      void writeMainWindowGeometry(userDataDir, { ...bounds, maximized } as MainWindowGeometry)
    } catch {
      // 窗口已销毁 / 显示器已移除：忽略最终几何写入
    }
  }
  // R13：标题栏最大化图标由主进程广播真实 isMaximized() 驱动，渲染层不再用
  // screen.availWidth/Height 近似（多屏 / 全宽手拉 / 任务栏差异会误判）
  const broadcastMaximized = (): void => {
    if (!win.isDestroyed()) safeSend(win.webContents, 'window:maximized-change', win.isMaximized())
  }
  win.on('resize', () => saveGeometry(win))
  win.on('maximize', () => { saveGeometry(win); broadcastMaximized() })
  win.on('unmaximize', () => { saveGeometry(win); broadcastMaximized() })
  win.on('close', () => saveGeometry(win))

  hardenNavigation(win)

  win.loadURL(getHTMLPath('index.html'))

  // 黑屏诊断：捕获页面加载失败（文件缺失 / asar 打包问题 / 协议错误）
  // P1-3：error 级走 err（生产保留 + 落文件取证通道），warn 级仍静默
  win.webContents.on('did-fail-load', (_event, code, desc, url) => {
    err(`[Main] did-fail-load code=${code} desc=${desc} url=${url}`)
    // 加载失败也要让窗口可见：否则隐藏的窗口永远不出现，比展示失败页更糟
    reveal()
  })
  win.webContents.on('did-finish-load', () => {
    // 启动计时单一真源：首帧锚点 + 完整分段汇总（生产环境经 startupLog 落盘）
    startupMark('firstFrame')
    startupLog(`[Main] index.html loaded (${startupSummary()})`)
    // R13：恢复最大化态时首帧同步一次，避免标题栏在挂载竞态中漏收广播
    broadcastMaximized()
    // 兜底：个别环境下 ready-to-show 未触发时，加载完成 500ms 后强制显示，避免窗口永久隐藏
    if (revealFallbackTimer) clearTimeout(revealFallbackTimer)
    revealFallbackTimer = setTimeout(reveal, 500)
  })

  // 运行时设置任务栏图标（覆盖 Windows 11 的默认行为）
  const taskbarIconPath = getTaskbarIconPath()
  if (existsSync(taskbarIconPath)) {
    win.setIcon(taskbarIconPath)
    log('[Main] Taskbar icon set:', taskbarIconPath)
  } else {
    warn('[Main] Taskbar icon not found at:', taskbarIconPath)
  }

  // 开发工具（隐藏启动时不弹出 DevTools，否则会把主窗口带出屏幕）
  if (isDev() && (options.show ?? true)) {
    win.webContents.openDevTools()
  }

  win.on('closed', () => {
    if (revealFallbackTimer) clearTimeout(revealFallbackTimer)
    state.mainWindow = null
  })

  // 迷你播放器让位：主界面成为前台（显示 / 从最小化恢复 / 被点击激活）即收起，
  // 避免置顶的小卡片压在主界面内容之上（用户反馈「迷你播放器存在感过强」的根因）
  win.on('focus', autoHideMiniForMain)
  win.on('show', autoHideMiniForMain)
  win.on('restore', autoHideMiniForMain)
  // 主界面让出前台：只恢复此前被自动收起的迷你窗口，用户手动关掉的不会复活
  win.on('hide', autoRestoreMiniAfterMain)
  win.on('minimize', autoRestoreMiniAfterMain)

  // 桌面背景联动：主界面在前台时挂起壁纸层绘制，两个窗口不同时抢 GPU
  win.on('focus', broadcastMainActiveToDesktopBg)
  win.on('blur', broadcastMainActiveToDesktopBg)
  win.on('show', broadcastMainActiveToDesktopBg)
  win.on('hide', broadcastMainActiveToDesktopBg)
  win.on('minimize', broadcastMainActiveToDesktopBg)
  win.on('restore', broadcastMainActiveToDesktopBg)

  return win
}

/** 所有显示器 workArea 列表（用于几何夹紧）；无显示器时返回空数组 */
function allWorkAreas(): Array<{ x: number; y: number; width: number; height: number }> {
  try {
    return screen.getAllDisplays().map((d) => d.workArea)
  } catch {
    return []
  }
}

async function getSavedMiniPos(): Promise<{ x: number; y: number } | null> {
  try {
    const prefFile = join(app.getPath('userData'), 'mini-pos.json')
    const data = await fsPromises.readFile(prefFile, 'utf-8')
    return JSON.parse(data) as { x: number; y: number }
  } catch {
    return null
  }
}

/**
 * 迷你窗口尺寸（单一真源见 src/shared/miniGeometry.ts）
 *
 * 播放器本体（320×38 收起 / 320×90 展开）四周各留 20px 透明边距用于渲染阴影
 * 与光晕，因此窗口需按展开态动态调整高度，否则展开时标题行会被窗口裁掉。
 * 高度构成与底部空白消除口径见 miniGeometry.ts 顶部注释。
 */
export const MINI_WIN_WIDTH = SHARED_MINI_WIN_WIDTH
export const MINI_WIN_HEIGHT_COLLAPSED = SHARED_MINI_WIN_HEIGHT_COLLAPSED
export const MINI_WIN_HEIGHT_EXPANDED = SHARED_MINI_WIN_HEIGHT_EXPANDED

/**
 * 按展开/收起切换迷你窗口高度
 *
 * 保持底边位置不变（窗口向上生长），使面板底部的屏幕位置不跳动。
 */
export function resizeMiniWindow(expanded: boolean): void {
  const win = state.miniWindow
  if (!win) return
  const [x, y] = win.getPosition()
  const [, h] = win.getSize()
  const nextH = expanded ? MINI_WIN_HEIGHT_EXPANDED : MINI_WIN_HEIGHT_COLLAPSED
  if (h === nextH) return
  win.setBounds({ x, y: y + h - nextH, width: MINI_WIN_WIDTH, height: nextH })
}

/**
 * 向所有渲染窗口广播迷你窗口的真实可见状态（权威源同步）。
 *
 * 渲染层 uiStore.miniWindowVisible 只是主进程窗口状态的镜像：主进程在
 * 创建/销毁/显示/隐藏迷你窗口时（toggle、close、托盘菜单等所有路径）都必须
 * 经由本函数同步，否则侧边栏「迷你播放器」按钮状态与实际窗口漂移，
 * 表现为「点了切换按钮无反应 / 反应相反」（UI 以为已开，主进程实际已关）。
 * 广播为幂等的：渲染层仅在镜像值与实际不符时更新，无副作用。
 */
export function broadcastMiniWindowState(): void {
  const visible = !!state.miniWindow && !state.miniWindow.isDestroyed() && state.miniWindow.isVisible()
  for (const win of BrowserWindow.getAllWindows()) {
    safeSend(win.webContents, 'mini-window:visible', visible)
  }
}

/** 向所有窗口广播当前三态布局：主窗据此同步 simpleMode，迷你窗据此显示当前态 */
export function broadcastLayoutState(mode: LayoutMode): void {
  for (const win of BrowserWindow.getAllWindows()) {
    safeSend(win.webContents, 'layout:state', mode)
  }
}

/**
 * 三态布局统一编排（单按钮循环切换的窗口侧执行点）：
 * - full / simple：先隐藏迷你窗并清让位标记，再显示 + 聚焦主窗
 * - mini：隐藏主窗并显示迷你窗，清让位标记避免自动收起 / 复活规则干扰
 * 两种方向都主动广播 layout:state，保证主窗 simpleMode 与迷你窗按钮状态不漂移。
 */
export function setWindowLayoutMode(mode: LayoutMode): void {
  const main = state.mainWindow
  if (mode === 'mini') {
    miniAutoHidden = false
    hideMiniWindow()
    if (main && !main.isDestroyed() && main.isVisible()) main.hide()
    ensureMiniWindowVisible()
  } else {
    hideMiniWindow()
    if (main && !main.isDestroyed()) {
      if (main.isMinimized()) main.restore()
      if (!main.isVisible()) main.show()
      main.focus()
    }
  }
  broadcastLayoutState(mode)
}

export function createMiniWindow(): BrowserWindow {
  const posPromise = getSavedMiniPos()
  log('[Main] createMiniWindow: creating BrowserWindow')
  const win = new BrowserWindow({
    width: MINI_WIN_WIDTH,
    height: MINI_WIN_HEIGHT_COLLAPSED,
    frame: false,
    transparent: true,
    alwaysOnTop: getLaunchPrefs().miniAlwaysOnTop,
    skipTaskbar: true,
    webPreferences: {
      preload: join(MAIN_DIR, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  state.miniWindow = win

  hardenNavigation(win)

  posPromise.then((saved) => {
    // R3：加载时越界校验——保存位置若已落在拔插后的显示器之外，回落主显示器居中
    const savedPos = saved
      ? clampMiniPosition(saved, allWorkAreas())
      : null
    if (savedPos) {
      state.miniWindow?.setPosition(savedPos.x, savedPos.y)
    } else {
      // 无保存位置或越界：把迷你窗口放到「主显示器工作区」正中（上下左右都居中）。
      // Electron 默认创建位置偏屏幕左上区，不居中会让悬浮卡片视觉贴靠上方边缘。
      // 取工作区中心减去窗口尺寸一半即中心对齐；move 监听仍按 INSET 兜底夹紧。
      const win = state.miniWindow
      if (!win || win.isDestroyed()) return
      const [w, h] = win.getSize()
      const { x: wx, y: wy, width: ww, height: wh } = screen.getPrimaryDisplay().workArea
      win.setPosition(Math.round(wx + (ww - w) / 2), Math.round(wy + (wh - h) / 2))
    }
  }).catch(() => {})

  win.loadURL(getHTMLPath('mini.html'))

  // 窗口销毁时回收 state.miniWindow 引用（对齐主窗口 closed 行为）：
  // 异常销毁路径后若引用残留，后续 get-position / set-expanded 访问 destroyed 窗口会抛错，
  // 置 null 后 IPC 处理器与托盘菜单的 state.miniWindow?.xxx 守卫即可安全跳过
  win.on('closed', () => {
    if (state.miniWindow === win) state.miniWindow = null
    // 销毁即不再存在：清掉让位标记，避免主界面让出前台时把已关闭的窗口重建出来
    miniAutoHidden = false
    // 销毁即不可见：同步广播，让渲染层镜像立即归位
    broadcastMiniWindowState()
  })

  // 黑屏诊断：捕获迷你窗口加载失败
  win.webContents.on('did-fail-load', (_event, code, desc, url) => {
    err(`[Main] mini did-fail-load code=${code} desc=${desc} url=${url}`)
  })

  // 右键开关：迷你卡片右键即可「回到主界面 / 收起」，不必记快捷键或去托盘找
  win.webContents.on('context-menu', () => {
    Menu.buildFromTemplate([
      {
        label: '打开播放器主界面',
        // 复用渲染层的展开过渡（封面点击同一条链路），避免两套动画分叉
        click: () => safeSend(win.webContents, 'mini:menu-expand'),
      },
      {
        label: '隐藏迷你播放器',
        click: () => hideMiniWindow(),
      },
    ]).popup({ window: win })
  })

  // 窗口移动监听：把越界的迷你窗口夹回「就近显示器工作区」内。
  // moveWindowAndReadClamp E2E 用例断言 setPosition 到屏幕外后窗口仍落在工作区内，
  // Electron 的 setPosition 本身不做此夹紧（允许窗口完全移出屏幕），需主进程自行补齐。
  win.on('move', () => {
    const target = state.miniWindow
    if (!target || target.isDestroyed()) return
    const [x, y] = target.getPosition()
    const [width, height] = target.getSize()
    // 取窗口几何中心点所属显示器（越界时仍能找到「就近」显示器）
    const display = screen.getDisplayNearestPoint({
      x: x + Math.round(width / 2),
      y: y + Math.round(height / 2),
    })
    const { x: workX, y: workY, width: workW, height: workH } = display.workArea
    // 4px 呼吸 inset：窗口 20px 透明边距内的卡片阴影恰好触及屏幕边缘时视觉「贴边」，
    // 夹紧时给 4px 余量，让卡片 + 阴影与屏幕边缘之间始终有可见空隙
    const INSET = 4
    let clampedX = x
    let clampedY = y
    if (x < workX + INSET) clampedX = workX + INSET
    if (x + width > workX + workW - INSET) clampedX = workX + workW - INSET - width
    if (y < workY + INSET) clampedY = workY + INSET
    if (y + height > workY + workH - INSET) clampedY = workY + workH - INSET - height
    if (clampedX !== x || clampedY !== y) {
      target.setPosition(clampedX, clampedY)
    }
  })

  return win
}

/**
 * 桌面背景「主界面是否在前台」联动广播。
 *
 * 壁纸层铺满整个工作区并持续绘制频谱，若在主界面聚焦时照常渲染，两个窗口会
 * 同时占用 GPU 合成（透明窗口 + 毛玻璃主界面），表现为「开启桌面背景后主界面
 * 卡顿/未响应」。这里把「主界面当前是否前台」同步给壁纸层，由它挂起绘制循环：
 * 主界面在前台时不动画，切到其他应用/桌面时再恢复。
 */
function broadcastMainActiveToDesktopBg(): void {
  const bg = state.desktopBackgroundWindow
  if (!bg || bg.isDestroyed() || bg.webContents.isDestroyed()) return
  const main = state.mainWindow
  const active = !!main && !main.isDestroyed() && main.isVisible() && !main.isMinimized() && main.isFocused()
  safeSend(bg.webContents, 'desktop-background:main-active', active)
}

/**
 * 桌面背景窗口：透明、无边框、非置顶、不显示任务栏，铺满主显示器工作区。
 * 作为「壁纸层」渲染实时频谱 + 歌词；作为桌面层不接收焦点、不拦截指针事件，
 * 桌面图标与常规窗口仍可正常交互（区别于主窗口内的「全屏沉浸模式」覆盖层）。
 *
 * 与迷你窗口共用同一套 webPreferences（preload / contextIsolation / sandbox）。
 * 窗口创建后初始为隐藏态，由 IPC 控制 show/hide；销毁时同步 state 与广播。
 */
export function createDesktopBackgroundWindow(): BrowserWindow {
  const display = screen.getPrimaryDisplay()
  const workArea = DESKTOP_BG_COVER_WORKAREA ? display.workArea : display.bounds

  const win = new BrowserWindow({
    x: workArea.x,
    y: workArea.y,
    width: workArea.width,
    height: workArea.height,
    frame: false,
    transparent: true,
    alwaysOnTop: DESKTOP_BG_ALWAYS_ON_TOP,
    skipTaskbar: DESKTOP_BG_SKIP_TASKBAR,
    // 桌面层语义：不抢焦点（点击桌面/切换窗口时不会把它顶到最前），也不进任务栏
    focusable: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: join(MAIN_DIR, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  state.desktopBackgroundWindow = win

  // 鼠标完全穿透：窗口铺满工作区，若不穿透会把桌面图标与其他软件一起挡住
  // （用户反馈「开启后遮挡其他软件」的根因）。
  // 不启用 forward：全屏窗口的每一次 mousemove 都会被转发进渲染进程，
  // 这是「开启桌面背景后主界面卡顿」的主要来源之一；壁纸层无需任何悬停交互。
  win.setIgnoreMouseEvents(true)
  // 显式压到底层并禁止置顶（防止从其他窗口继承的置顶状态把它盖在常规窗口之上）
  win.setAlwaysOnTop(false)
  win.setFocusable(false)

  // R7：桌面背景窗口长期处于「后台」（focusable:false 不抢焦点），Chromium 默认会对
  // 非前台窗口降帧节流，即便渲染层未挂起也可能被系统压到 1fps，导致频谱动画不顺。
  // 显式禁用后台节流让 rAF 循环在显示期间保持目标帧率；隐藏时（hideDesktopBackgroundWindow）
  // 恢复默认节流，避免隐藏窗口仍空耗 GPU。与 main-active 挂起逻辑正交：节流控制「是否被系统降帧」，
  // 挂起控制「本窗口是否主动停帧」。
  win.webContents.setBackgroundThrottling(false)

  // 与迷你窗口一致的导航加固：阻止页面自发导航与弹出
  hardenNavigation(win)

  win.loadURL(getHTMLPath('desktop-background.html'))

  // 黑屏诊断
  win.webContents.on('did-fail-load', (_event, code, desc, url) => {
    err(`[Main] desktop-background did-fail-load code=${code} desc=${desc} url=${url}`)
  })

  // 加载完成即同步一次「主界面是否前台」，壁纸层据此决定是否挂起绘制
  win.webContents.on('did-finish-load', () => broadcastMainActiveToDesktopBg())

  // 窗口销毁时回收引用并同步广播
  win.on('closed', () => {
    if (state.desktopBackgroundWindow === win) {
      state.desktopBackgroundWindow = null
    }
    state.desktopBackground.enabled = false
    broadcastDesktopBackgroundState()
  })

  // 初始隐藏：窗口创建不立即显示，由 IPC set-enabled(true) 触发
  state.desktopBackground.enabled = false

  return win
}

/** 桌面背景窗口可见/启用状态广播（幂等同步，供渲染层镜像纠正） */
export function broadcastDesktopBackgroundState(): void {
  const visible = !!state.desktopBackgroundWindow && !state.desktopBackgroundWindow.isDestroyed() && state.desktopBackgroundWindow.isVisible()
  state.desktopBackground.enabled = visible
  for (const win of BrowserWindow.getAllWindows()) {
    safeSend(win.webContents, 'desktop-background:visible', visible)
  }
}

/** 显示桌面背景窗口（若已销毁则重建） */
export function showDesktopBackgroundWindow(): void {
  const win = state.desktopBackgroundWindow
  if (win && !win.isDestroyed()) {
    // showInactive：显示但不抢焦点（桌面层不能把用户当前窗口的焦点抢走）
    win.showInactive()
    win.setIgnoreMouseEvents(true)
    win.setAlwaysOnTop(false)
    // R7：重新显示时恢复「不禁后台节流」，避免隐藏期间被系统降帧后恢复仍停留在低帧率
    win.webContents.setBackgroundThrottling(false)
    // 重新显示时补发一次前台状态，避免挂起 / 恢复状态停留在上次
    broadcastMainActiveToDesktopBg()
  } else {
    createDesktopBackgroundWindow()
    const w = state.desktopBackgroundWindow
    if (w) w.showInactive()
    broadcastMainActiveToDesktopBg()
  }
  state.desktopBackground.enabled = true
  broadcastDesktopBackgroundState()
}

/** 隐藏桌面背景窗口（不销毁，保留窗口实例以便快速恢复） */
export function hideDesktopBackgroundWindow(): void {
  const win = state.desktopBackgroundWindow
  if (win && !win.isDestroyed()) {
    win.hide()
    // R7：隐藏时恢复默认后台节流（被系统降帧），避免隐藏窗口仍持续空耗 GPU
    win.webContents.setBackgroundThrottling(true)
  }
  state.desktopBackground.enabled = false
  broadcastDesktopBackgroundState()
}

/** 迷你窗口置顶偏好热更新（设置页切换后立即作用于存活窗口） */
export function applyMiniAlwaysOnTop(): void {
  const win = state.miniWindow
  if (win && !win.isDestroyed()) win.setAlwaysOnTop(getLaunchPrefs().miniAlwaysOnTop)
}

/** 确保迷你窗口存在且可见（文件关联 / 托盘唤起统一入口） */
export function ensureMiniWindowVisible(): void {
  // 用户显式唤起优先级最高：清掉让位标记，此后不会因主界面重新获得焦点被立刻吞掉
  miniAutoHidden = false
  const win = state.miniWindow
  if (!win || win.isDestroyed()) {
    state.miniWindow = null
    createMiniWindow()
  } else if (!win.isVisible()) {
    win.show()
  }
  // 诊断日志：冷启动文件关联「主窗隐藏 + 迷你窗应显示」路径的最终可见性确认，
  // 若此处 isVisible()=false 说明迷你窗创建或 show 失败，上层兜底（index.ts 冷启动检查）将接管
  const finalWin = state.miniWindow
  log(`[Main] ensureMiniWindowVisible: miniWindow exists=${!!finalWin}, destroyed=${finalWin?.isDestroyed() ?? true}, visible=${finalWin?.isVisible() ?? false}`)
  broadcastMiniWindowState()
}

/** 迷你窗口显隐切换（IPC / 托盘 / 全局快捷键统一入口，主进程直接执行不经渲染层） */
export function toggleMiniWindow(): void {
  miniAutoHidden = false
  const win = state.miniWindow
  if (win && !win.isDestroyed()) {
    if (win.isVisible()) win.hide()
    else win.show()
  } else {
    state.miniWindow = null
    createMiniWindow()
  }
  broadcastMiniWindowState()
}

/** 用户主动关闭迷你窗口：清掉让位标记，后续主界面最小化不会把它复活 */
export function hideMiniWindow(): void {
  miniAutoHidden = false
  const win = state.miniWindow
  if (win && !win.isDestroyed()) win.hide()
  broadcastMiniWindowState()
}

/**
 * 主界面成为前台 → 自动收起迷你窗口（仅隐藏，不销毁，播放与状态继续）。
 * 由 launch-prefs.miniAutoHideOnMain 控制，默认开；关闭后回到并行双窗口行为。
 */
export function autoHideMiniForMain(): void {
  if (!getLaunchPrefs().miniAutoHideOnMain) return
  const win = state.miniWindow
  if (!win || win.isDestroyed() || !win.isVisible()) return
  win.hide()
  miniAutoHidden = true
  broadcastMiniWindowState()
}

/**
 * 主界面让出前台（隐藏 / 最小化 / 关闭到托盘）→ 代班恢复此前被自动收起的迷你窗口。
 * 仅在「后台正在播放」时恢复：暂停中的迷你播放器不主动弹出（主界面不在时，
 * 只有真的在听歌才需要它）；播放随后开始时由 syncMiniWithPlayback 补上。
 * showInactive 保证不抢焦点：用户刚点了最小化，前台焦点应留在原应用而非迷你播放器。
 */
export function autoRestoreMiniAfterMain(): void {
  if (!miniAutoHidden) return
  // 暂停态保留让位标记，等播放真正开始再显示
  if (!state.trayIsPlaying) return
  miniAutoHidden = false
  const win = state.miniWindow
  if (!win || win.isDestroyed()) {
    state.miniWindow = null
    createMiniWindow()
  } else if (!win.isVisible()) {
    win.showInactive()
  }
  broadcastMiniWindowState()
}

/**
 * 播放态变化：主界面不在前台、而迷你窗口正被让位规则收起时，随播放开始自动显示。
 * 主界面在前台时不打扰（用户正在主界面里操作）。
 */
export function syncMiniWithPlayback(): void {
  if (!state.trayIsPlaying) return
  const main = state.mainWindow
  if (main && !main.isDestroyed() && main.isVisible() && !main.isMinimized()) return
  autoRestoreMiniAfterMain()
}
