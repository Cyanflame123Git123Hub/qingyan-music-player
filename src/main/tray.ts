/**
 * 主进程系统托盘
 *
 * 创建托盘图标与菜单，并提供播放状态图标切换所需的路径。
 */

import { app, Menu, Tray } from 'electron'
import { existsSync } from 'fs'
import { getTrayIconPath, log, warn, err, safeSend } from './runtime'
import { getCustomTrayIcon, getEffectiveAppName } from './branding'
import { getLaunchPrefs } from './launch-prefs'
import { state } from './state'
import { toggleMiniWindow } from './windows'

/**
 * 取「存活」的主窗口引用（已销毁视为不存在）。
 *
 * 主窗口 closed 监听会把 state.mainWindow 置 null，但 destroy() 与 closed
 * 事件之间存在竞态窗口；此期间点托盘菜单若直接调用 show()/minimize()/
 * isVisible()，会在 destroyed 对象上抛 "Object has been destroyed"——
 * 菜单 click 回调没有 try/catch，异常会冒泡成主进程崩溃。
 * 本守卫把 destroyed 窗口按「不存在」处理，菜单项安全降级为无操作。
 */
function liveMainWindow() {
  const win = state.mainWindow
  if (!win || win.isDestroyed()) return null
  return win
}

/**
 * 构建托盘菜单（R15：「播放 / 暂停」项随播放态动态切换 label，与图标态一致）。
 * isPlaying 为播放中时文案是「暂停」（点击执行暂停），否则是「播放」。
 */
function buildTrayMenu(isPlaying: boolean): Electron.Menu {
  return Menu.buildFromTemplate([
    {
      label: isPlaying ? '暂停' : '播放',
      click: () => safeSend(state.mainWindow?.webContents, 'tray:play-pause'),
    },
    {
      label: '上一首',
      click: () => safeSend(state.mainWindow?.webContents, 'tray:prev'),
    },
    {
      label: '下一首',
      click: () => safeSend(state.mainWindow?.webContents, 'tray:next'),
    },
    { type: 'separator' },
    {
      label: '显示主窗口',
      click: () => liveMainWindow()?.show(),
    },
    {
      label: '迷你模式',
      click: () => toggleMiniWindow(),
    },
    { type: 'separator' },
    {
      label: '退出',
      click: () => app.quit(),
    },
  ])
}

/** 按播放态重建托盘菜单（ipc.ts tray:set-playing 在播放态翻转时调用） */
export function rebuildTrayMenu(isPlaying: boolean): void {
  const tray = state.trayInstance
  if (!tray || (typeof tray.isDestroyed === 'function' && tray.isDestroyed())) return
  try {
    tray.setContextMenu(buildTrayMenu(isPlaying))
  } catch (e) {
    warn(`[Main] rebuild tray menu failed: ${(e as Error).message}`)
  }
}

export function createTray(): Tray | null {
  try {
    // 托盘统一走 getCustomTrayIcon：自定义图标（24×24 PNG 副本优先）全程生效，
    // 未自定义回落默认空闲图标（播放态切换由 ipc.ts tray:set-playing 处理）
    // Windows 托盘标准尺寸为 16/32，24×24 非标准会缩放透明导致空白
    const trayIconPath = getCustomTrayIcon() ?? getTrayIconPath('icon-32x32.png')
    const playingIconPath = getTrayIconPath('icon-playing.png')
    log('[Main] Tray icon path:', trayIconPath)
    log('[Main] Icon exists:', existsSync(trayIconPath))

    if (!existsSync(trayIconPath)) {
      warn('[Main] Tray icon not found, skipping tray creation')
      return null
    }

    const trayMenu = buildTrayMenu(state.trayIsPlaying)

    state.trayInstance = new Tray(trayIconPath)
    // 托盘 tooltip 跟随品牌名（未自定义 = 默认「青焰音乐日记」）
    state.trayInstance.setToolTip(getEffectiveAppName())
    state.trayInstance.setContextMenu(trayMenu)
    state.trayPlayingIconPath = playingIconPath

    state.trayInstance.on('click', () => {
      if (getLaunchPrefs().trayClickMini) {
        toggleMiniWindow()
        return
      }
      const win = liveMainWindow()
      if (!win) return
      if (win.isVisible()) win.minimize()
      else win.show()
    })

    return state.trayInstance
  } catch (err2) {
    err('[Main] Failed to create tray:', err2)
    return null
  }
}
