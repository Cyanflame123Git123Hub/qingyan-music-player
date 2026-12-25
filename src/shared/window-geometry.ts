/**
 * 窗口几何持久化（R3）
 *
 * 主窗口 / 迷你窗口的 bounds 与最大化态序列化为单一真源，重启后恢复：
 * - serialize / restore 纯逻辑（可单测）；持久化读写分离，避免与 electron app 耦合；
 * - 夹紧策略：恢复时校验坐标是否落在任一显示器 workArea 内，越界回落主显示器居中，
 *   处理「拔显示器 / 改分辨率后旧坐标失效」的场景；
 * - 主窗口 save 挂在 resize / maximize / unmaximize / close（不挂 hide：隐藏不改变几何）。
 */

import { join } from 'path'
import { promises as fsPromises } from 'fs'

/** 主窗口默认尺寸（与 createMainWindow 的 width/height 一致，作为持久化缺省） */
export const MAIN_WINDOW_DEFAULT_WIDTH = 1200
export const MAIN_WINDOW_DEFAULT_HEIGHT = 800
/** 主窗口最小尺寸（与 createMainWindow 的 minWidth/minHeight 一致，用于夹紧） */
export const MAIN_WINDOW_MIN_WIDTH = 900
export const MAIN_WINDOW_MIN_HEIGHT = 600

export interface MainWindowGeometry {
  x: number
  y: number
  width: number
  height: number
  maximized: boolean
}

export const MAIN_WINDOW_DEFAULT_GEOMETRY: MainWindowGeometry = {
  x: 0,
  y: 0,
  width: MAIN_WINDOW_DEFAULT_WIDTH,
  height: MAIN_WINDOW_DEFAULT_HEIGHT,
  maximized: false,
}

export interface MiniWindowGeometry {
  x: number
  y: number
}

/** 持久化文件路径（userData 下），与 mini-pos.json 同目录约定 */
export function mainWindowGeometryFile(userDataDir: string): string {
  return join(userDataDir, 'main-window-geometry.json')
}

/**
 * 把一组显示器 workArea 中「与候选 bounds 有交集」的那个 workArea 作为夹紧基。
 * 越界 / 落在多屏之外时，回落到主显示器 workArea 并做居中。
 */
export function clampToBounds(
  geom: MainWindowGeometry,
  workAreas: Array<{ x: number; y: number; width: number; height: number }>,
  minWidth: number = MAIN_WINDOW_MIN_WIDTH,
  minHeight: number = MAIN_WINDOW_MIN_HEIGHT,
): MainWindowGeometry {
  // 宽度 / 高度夹紧到合法区间（用户拖得太小 / 异常值）
  const width = Math.max(minWidth, Math.round(geom.width))
  const height = Math.max(minHeight, Math.round(geom.height))

  // 找与候选 (x, y) 中心点有重叠的 workArea；找不到则用第一个（主显示器）。
  // R3：显示器枚举失败 / 无可用 workArea 时回落到原点等大虚拟区（x/y 夹紧为 0），
  // 避免 target 为 undefined 触发 TypeError 并被上层静默吞掉
  const cx = Math.round(geom.x + width / 2)
  const cy = Math.round(geom.y + height / 2)
  let target = workAreas[0] ?? { x: 0, y: 0, width, height }
  for (const wa of workAreas) {
    if (
      cx >= wa.x &&
      cx < wa.x + wa.width &&
      cy >= wa.y &&
      cy < wa.y + wa.height
    ) {
      target = wa
      break
    }
  }

  let x = Math.round(geom.x)
  let y = Math.round(geom.y)
  // 左上角超出 workArea 可见区时拉回；宽高超过 workArea 时贴左上对齐
  if (width > target.width) x = target.x
  else {
    const minLeft = target.x
    const maxLeft = target.x + target.width - width
    if (x < minLeft) x = minLeft
    else if (x > maxLeft) x = maxLeft
  }
  if (height > target.height) y = target.y
  else {
    const minTop = target.y
    const maxTop = target.y + target.height - height
    if (y < minTop) y = minTop
    else if (y > maxTop) y = maxTop
  }

  return { x, y, width, height, maximized: geom.maximized }
}

/** 迷你窗位置：与任一显示器 workArea 有交集（含部分重叠）才有效，否则回落 null */
export function clampMiniPosition(
  pos: { x: number; y: number },
  workAreas: Array<{ x: number; y: number; width: number; height: number }>,
): { x: number; y: number } | null {
  if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return null
  for (const wa of workAreas) {
    // 允许迷你窗左上角落在 workArea 内（与既有 move 监听的夹紧口径一致）
    if (pos.x >= wa.x && pos.x < wa.x + wa.width && pos.y >= wa.y && pos.y < wa.y + wa.height) {
      return { x: Math.round(pos.x), y: Math.round(pos.y) }
    }
  }
  return null
}

/** 读取并归一化主窗口几何；文件缺失 / 损坏 / 非对象 时返回 null（调用方回落默认） */
export async function readMainWindowGeometry(userDataDir: string): Promise<MainWindowGeometry | null> {
  try {
    const file = mainWindowGeometryFile(userDataDir)
    const raw = await fsPromises.readFile(file, 'utf-8')
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return null
    const p = parsed as Record<string, unknown>
    const geom: MainWindowGeometry = {
      x: typeof p.x === 'number' && Number.isFinite(p.x) ? p.x : 0,
      y: typeof p.y === 'number' && Number.isFinite(p.y) ? p.y : 0,
      width: typeof p.width === 'number' && p.width > 0 ? p.width : MAIN_WINDOW_DEFAULT_WIDTH,
      height: typeof p.height === 'number' && p.height > 0 ? p.height : MAIN_WINDOW_DEFAULT_HEIGHT,
      maximized: p.maximized === true,
    }
    return geom
  } catch {
    return null
  }
}

/** 写入主窗口几何；写失败静默（不影响运行态） */
export async function writeMainWindowGeometry(
  userDataDir: string,
  geom: MainWindowGeometry,
): Promise<void> {
  try {
    const file = mainWindowGeometryFile(userDataDir)
    await fsPromises.writeFile(file, JSON.stringify(geom, null, 2), 'utf-8')
  } catch {
    // 持久化失败不影响当前会话，下次启动回落默认
  }
}
