/**
 * 多窗口共享 localStorage 的持久化守卫
 *
 * 主窗口 / 迷你窗口 / 桌面背景窗口同 session 共享 localStorage：
 * 迷你窗口只镜像播放状态（currentSong.path 会被置空以避免二次播放），若它也触发
 * zustand persist 写回，就会覆盖主窗口保存的 currentSong / 音量 / EQ / UI 偏好，
 * 导致重启后 currentSong.path 为空 → 点播放加载失败（无声且按钮无效）。
 *
 * 镜像窗口只允许读（水合初始状态），写操作一律丢弃；主窗口行为不变。
 */

import { createJSONStorage, type StateStorage } from 'zustand/middleware'

/** 按窗口页面路径判断是否为只读镜像窗口 */
export function isMirrorPathname(pathname: string): boolean {
  return /(?:^|\/)(?:mini|desktop-background)\.html$/i.test(pathname)
}

/** 当前是否运行在只读镜像窗口（迷你播放器 / 桌面背景） */
export function isMirrorWindow(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return isMirrorPathname(window.location?.pathname ?? '')
  } catch {
    return false
  }
}

/** 镜像窗口：getItem 正常读，setItem/removeItem 空操作 */
const readOnlyMirrorStorage: StateStorage = {
  getItem: (name) => {
    try {
      return localStorage.getItem(name)
    } catch {
      return null
    }
  },
  setItem: () => {},
  removeItem: () => {},
}

/** 按窗口角色返回持久化存储：镜像窗口禁止写回共享 localStorage */
export function createStoreStorage(readOnly: boolean = isMirrorWindow()) {
  return createJSONStorage(() => (readOnly ? readOnlyMirrorStorage : localStorage))
}
