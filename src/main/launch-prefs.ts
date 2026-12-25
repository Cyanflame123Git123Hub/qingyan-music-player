/**
 * 主进程启动偏好（冷启动首帧可读）
 *
 * 与渲染层 settingsStore（localStorage）分开持久化：主进程在 app.whenReady 时
 * 就要决定「文件关联是否隐藏主窗口 / 迷你窗口是否置顶」，此时渲染层尚未加载，
 * 无法读取 localStorage。故由主进程独立持有 userData/launch-prefs.json，
 * 设置页通过 launch-prefs:get/set 与之同步。
 */

import { app } from 'electron'
import { existsSync, promises as fsPromises, readFileSync } from 'fs'
import { join } from 'path'
import { warn } from './runtime'

export interface LaunchPrefs {
  /** 文件关联打开音频时仅显示迷你播放器（不弹出主窗口），默认开 */
  fileAssocMiniOnly: boolean
  /** 迷你播放器始终置顶，默认开 */
  miniAlwaysOnTop: boolean
  /** 托盘图标单击切换迷你播放器；默认关 = 单击托盘回到播放器主界面 */
  trayClickMini: boolean
  /**
   * 主界面打开时自动收起迷你播放器（主界面隐藏/最小化后自动回来）；
   * 默认开 = 迷你播放器是「主界面的替身」，不压在主界面上
   */
  miniAutoHideOnMain: boolean
}

export const DEFAULT_LAUNCH_PREFS: LaunchPrefs = {
  fileAssocMiniOnly: true,
  miniAlwaysOnTop: true,
  trayClickMini: false,
  miniAutoHideOnMain: true,
}

let current: LaunchPrefs = { ...DEFAULT_LAUNCH_PREFS }
/** 写盘串行链：快速连点开关时保证磁盘内容与最后一次内存态一致 */
let writeChain: Promise<void> = Promise.resolve()

function getPrefsFile(): string {
  return join(app.getPath('userData'), 'launch-prefs.json')
}

function sanitize(raw: unknown): LaunchPrefs {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return {
    fileAssocMiniOnly: typeof src.fileAssocMiniOnly === 'boolean'
      ? src.fileAssocMiniOnly : DEFAULT_LAUNCH_PREFS.fileAssocMiniOnly,
    miniAlwaysOnTop: typeof src.miniAlwaysOnTop === 'boolean'
      ? src.miniAlwaysOnTop : DEFAULT_LAUNCH_PREFS.miniAlwaysOnTop,
    trayClickMini: typeof src.trayClickMini === 'boolean'
      ? src.trayClickMini : DEFAULT_LAUNCH_PREFS.trayClickMini,
    miniAutoHideOnMain: typeof src.miniAutoHideOnMain === 'boolean'
      ? src.miniAutoHideOnMain : DEFAULT_LAUNCH_PREFS.miniAutoHideOnMain,
  }
}

/**
 * 在 app.whenReady 早期调用：同步读盘，保证创建窗口前偏好已生效。
 *
 * R18：本读盘是同步的（readFileSync），会短暂阻塞 whenReady 回调链。
 * 该假设：userData 目录位于本地磁盘（默认 %APPDATA% / 用户配置目录），
 * 同步读一个几十字节的 JSON 毫秒级完成，不构造成长阻塞。
 * 若未来 userData 落到网络盘 / 映射驱动器，应改为异步读并在 createMainWindow
 * 前 await（loadLaunchPrefs 需返回 Promise），当前不改时序以免牵涉多处消费点。
 */
export function loadLaunchPrefs(): LaunchPrefs {
  try {
    const file = getPrefsFile()
    if (existsSync(file)) {
      current = sanitize(JSON.parse(readFileSync(file, 'utf-8')) as unknown)
    }
  } catch (e) {
    warn('[Main] 读取 launch-prefs.json 失败，回落默认偏好:', e)
    current = { ...DEFAULT_LAUNCH_PREFS }
  }
  return getLaunchPrefs()
}

export function getLaunchPrefs(): LaunchPrefs {
  return { ...current }
}

/** 归一化并串行写盘；写失败仅告警，不影响内存态（下次启动回落旧文件） */
export function setLaunchPrefs(patch: unknown): LaunchPrefs {
  const src = patch && typeof patch === 'object' ? (patch as Record<string, unknown>) : {}
  current = sanitize({ ...current, ...src })
  const snapshot = current
  writeChain = writeChain
    .then(() => fsPromises.writeFile(getPrefsFile(), JSON.stringify(snapshot, null, 2), 'utf-8'))
    .catch((e) => { warn('[Main] 写入 launch-prefs.json 失败:', e) })
  return getLaunchPrefs()
}
