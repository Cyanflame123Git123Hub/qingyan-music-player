/**
 * 主进程共享可变状态
 *
 * 窗口 / 托盘引用由多个模块共享，集中在此处声明，避免循环依赖与重复变量。
 */

import type { BrowserWindow, Tray } from 'electron'

export interface DesktopBackgroundWindowState {
  enabled: boolean
}

/** R10：全局快捷键注册结果（主进程持有，供设置页随时拉取） */
export interface ShortcutRegisterResult {
  label: string
  ok: boolean
  primary: string
  fallback: string | null
}

export const state = {
  mainWindow: null as BrowserWindow | null,
  miniWindow: null as BrowserWindow | null,
  /** 桌面背景窗口（透明、无边框、非置顶；作为壁纸层渲染频谱动画） */
  desktopBackgroundWindow: null as BrowserWindow | null,
  trayInstance: null as Tray | null,
  trayPlayingIconPath: null as string | null,
  /** 最近一次渲染层广播的播放态：品牌图标变更时据此选择回落的托盘图标 */
  trayIsPlaying: false,
  /** 桌面背景窗口状态（enabled = 是否显示；主进程为真相源） */
  desktopBackground: { enabled: false } as DesktopBackgroundWindowState,
  /** R10：全局快捷键注册结果；启动注册后写入，设置页挂载时主动拉取 */
  shortcutRegisterResults: [] as ShortcutRegisterResult[],
}
