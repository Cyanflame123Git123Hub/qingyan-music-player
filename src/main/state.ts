/**
 * 主进程共享可变状态
 *
 * 窗口 / 托盘引用由多个模块共享，集中在此处声明，避免循环依赖与重复变量。
 */

import type { BrowserWindow, Tray } from 'electron'

export const state = {
  mainWindow: null as BrowserWindow | null,
  miniWindow: null as BrowserWindow | null,
  trayInstance: null as Tray | null,
  trayPlayingIconPath: null as string | null,
  /** 最近一次渲染层广播的播放态：品牌图标变更时据此选择回落的托盘图标 */
  trayIsPlaying: false,
}
