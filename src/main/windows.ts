/**
 * 主进程窗口管理
 *
 * 负责创建主窗口与迷你窗口，并维护窗口引用的共享状态。
 */

import { app, BrowserWindow } from 'electron'
import { existsSync, promises as fsPromises } from 'fs'
import { join } from 'path'
import { MAIN_DIR, getHTMLPath, getTaskbarIconPath, isDev, log, warn, err } from './runtime'
import { state } from './state'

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

export function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 600,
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

  hardenNavigation(win)

  win.loadURL(getHTMLPath('index.html'))

  // 黑屏诊断：捕获页面加载失败（文件缺失 / asar 打包问题 / 协议错误）
  // P1-3：error 级走 err（生产保留 + 落文件取证通道），warn 级仍静默
  win.webContents.on('did-fail-load', (_event, code, desc, url) => {
    err(`[Main] did-fail-load code=${code} desc=${desc} url=${url}`)
  })
  win.webContents.on('did-finish-load', () => {
    log('[Main] index.html loaded')
  })

  // 运行时设置任务栏图标（覆盖 Windows 11 的默认行为）
  const taskbarIconPath = getTaskbarIconPath()
  if (existsSync(taskbarIconPath)) {
    win.setIcon(taskbarIconPath)
    log('[Main] Taskbar icon set:', taskbarIconPath)
  } else {
    warn('[Main] Taskbar icon not found at:', taskbarIconPath)
  }

  // 开发工具
  if (isDev()) {
    win.webContents.openDevTools()
  }

  win.on('closed', () => {
    state.mainWindow = null
  })

  return win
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
 * 迷你窗口尺寸
 *
 * 播放器本体（320x56 / 320x110）四周各留 20px 透明边距用于渲染阴影与光晕，
 * 因此窗口需按展开态动态调整高度，否则展开时标题行会被窗口裁掉。
 */
export const MINI_WIN_WIDTH = 360
export const MINI_WIN_HEIGHT_COLLAPSED = 96
export const MINI_WIN_HEIGHT_EXPANDED = 150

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

export function createMiniWindow(): BrowserWindow {
  const posPromise = getSavedMiniPos()
  const win = new BrowserWindow({
    width: MINI_WIN_WIDTH,
    height: MINI_WIN_HEIGHT_COLLAPSED,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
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
    if (saved && typeof saved.x === 'number' && typeof saved.y === 'number') {
      state.miniWindow?.setPosition(Math.round(saved.x), Math.round(saved.y))
    }
  }).catch(() => {})

  win.loadURL(getHTMLPath('mini.html'))

  // 黑屏诊断：捕获迷你窗口加载失败
  win.webContents.on('did-fail-load', (_event, code, desc, url) => {
    console.error(`[Main] mini did-fail-load code=${code} desc=${desc} url=${url}`)
  })
  return win
}
