/**
 * 主进程系统托盘
 *
 * 创建托盘图标与菜单，并提供播放状态图标切换所需的路径。
 */

import { app, Menu, Tray } from 'electron'
import { existsSync } from 'fs'
import { getTrayIconPath, log, warn, err, safeSend } from './runtime'
import { state } from './state'

export function createTray(): Tray | null {
  try {
    const trayIconPath = getTrayIconPath('icon.png')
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
        click: () => state.mainWindow?.show(),
      },
      {
        label: '迷你模式',
        click: () => {
          if (state.miniWindow) {
            if (state.miniWindow.isVisible()) state.miniWindow.hide()
            else state.miniWindow.show()
          }
        },
      },
      { type: 'separator' },
      {
        label: '退出',
        click: () => app.quit(),
      },
    ])

    state.trayInstance = new Tray(trayIconPath)
    state.trayInstance.setToolTip('青焰音乐日记')
    state.trayInstance.setContextMenu(trayMenu)
    state.trayPlayingIconPath = playingIconPath

    state.trayInstance.on('click', () => {
      if (state.mainWindow) {
        if (state.mainWindow.isVisible()) state.mainWindow.minimize()
        else state.mainWindow.show()
      }
    })

    return state.trayInstance
  } catch (err2) {
    err('[Main] Failed to create tray:', err2)
    return null
  }
}
