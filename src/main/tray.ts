/**
 * 主进程系统托盘
 *
 * 创建托盘图标与菜单，并提供播放状态图标切换所需的路径。
 */

import { app, Menu, Tray } from 'electron'
import { existsSync } from 'fs'
import { getTrayIconPath, log, warn, err, safeSend } from './runtime'
import { getBranding, getEffectiveAppName } from './branding'
import { state } from './state'
import { createMiniWindow, broadcastMiniWindowState } from './windows'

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

export function createTray(): Tray | null {
  try {
    // 空闲态优先使用自定义品牌图标（安装后自定义），播放态仍用专用播放图标
    const brandingIcon = getBranding().iconPath
    const trayIconPath = brandingIcon && existsSync(brandingIcon)
      ? brandingIcon
      : getTrayIconPath('icon.png')
    const playingIconPath = getTrayIconPath('icon-playing.png')
    log('[Main] Tray icon path:', trayIconPath)
    log('[Main] Icon exists:', existsSync(trayIconPath))

    if (!existsSync(trayIconPath)) {
      warn('[Main] Tray icon not found, skipping tray creation')
      return null
    }

    const trayMenu = Menu.buildFromTemplate([
      {
        label: '播放',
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
        click: () => {
          // 与 mini-window:toggle 同语义：未创建则创建，可见则隐藏，隐藏则显示。
          // 旧实现仅在 state.miniWindow 存在时 hide/show：窗口从未创建或被销毁后
          // 点菜单毫无反应（“切换无反应”根因之一），且从不通知渲染层，侧边栏按钮状态漂移。
          if (state.miniWindow && !state.miniWindow.isDestroyed()) {
            if (state.miniWindow.isVisible()) state.miniWindow.hide()
            else state.miniWindow.show()
          } else {
            state.miniWindow = null
            createMiniWindow()
          }
          broadcastMiniWindowState()
        },
      },
      { type: 'separator' },
      {
        label: '退出',
        click: () => app.quit(),
      },
    ])

    state.trayInstance = new Tray(trayIconPath)
    // 托盘 tooltip 跟随品牌名（未自定义 = 默认「青焰音乐日记」）
    state.trayInstance.setToolTip(getEffectiveAppName())
    state.trayInstance.setContextMenu(trayMenu)
    state.trayPlayingIconPath = playingIconPath

    state.trayInstance.on('click', () => {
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
