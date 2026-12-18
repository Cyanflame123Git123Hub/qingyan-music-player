/**
 * branding - 应用品牌自定义（安装后）
 *
 * 功能：用户可在设置中自定义「应用名称」与「应用图标」，主进程持久化到
 * userData/branding.json，并即时应用到：
 *  - 托盘 tooltip 与托盘图标（自定义图标优先；播放态图标保持默认）
 *  - 主窗口任务栏图标（win.setIcon）
 *  - 桌面 + 开始菜单快捷方式（shell.writeShortcutLink，名称/图标随品牌更新；
 *    改名时清理旧名称快捷方式，避免重复入口）
 *
 * 图标文件复制进 userData/branding-icons/ 目录保存，避免用户移动原文件后失效。
 * 名称为空即视为清除自定义，回落默认（青焰音乐日记 / 构建图标）。
 */

import { app, shell } from 'electron'
import { existsSync, promises as fsPromises, readFileSync } from 'fs'
import { join, extname } from 'path'
import { log, warn, err } from './runtime'
import { state } from './state'

export interface Branding {
  /** 自定义应用名称；空 = 使用默认「青焰音乐日记」 */
  appName?: string
  /** 自定义图标绝对路径（userData/branding-icons/ 内的副本）；空 = 使用构建图标 */
  iconPath?: string
  /** 上一次使用的自定义名称（用于改名后清理旧快捷方式） */
  prevAppName?: string
}

const DEFAULT_APP_NAME = '青焰音乐日记'
const BRANDING_FILE = 'branding.json'
const ICON_DIR_NAME = 'branding-icons'
const ALLOWED_ICON_EXTS = ['.ico', '.png']
const ICON_MAX_BYTES = 5 * 1024 * 1024

function brandingFilePath(): string {
  return join(app.getPath('userData'), BRANDING_FILE)
}

export function getBranding(): Branding {
  try {
    const raw = readFileSync(brandingFilePath(), 'utf-8')
    const data = JSON.parse(raw) as Branding
    return {
      appName: typeof data.appName === 'string' ? data.appName : undefined,
      iconPath: typeof data.iconPath === 'string' ? data.iconPath : undefined,
      prevAppName: typeof data.prevAppName === 'string' ? data.prevAppName : undefined,
    }
  } catch {
    return {}
  }
}

/** 当前生效的应用名称（自定义优先，回落默认） */
export function getEffectiveAppName(): string {
  const custom = getBranding().appName?.trim()
  return custom && custom.length > 0 ? custom : DEFAULT_APP_NAME
}

async function writeBranding(data: Branding): Promise<void> {
  await fsPromises.writeFile(brandingFilePath(), JSON.stringify(data, null, 2), 'utf-8')
}

/**
 * 更新快捷方式（桌面 + 开始菜单）：以当前生效名称/图标重写；旧名称快捷方式清理。
 * 任一位置写入失败仅告警不阻断（例如 OneDrive 桌面重定向的权限差异）。
 */
function updateShortcuts(appName: string, iconPath: string | undefined, prevAppName?: string): void {
  const targets: Array<{ dir: string; label: string }> = []
  try {
    targets.push({ dir: app.getPath('desktop'), label: '桌面' })
    targets.push({
      dir: join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
      label: '开始菜单',
    })
  } catch (e) {
    warn('[Branding] resolve shortcut dirs failed:', (e as Error).message)
  }

  const shortcut = {
    target: process.execPath,
    cwd: app.getAppPath(),
    // 仅 .ico 可作为快捷方式图标（PNG 不被 .lnk 支持）；未自定义时不传，保持安装器写入的默认图标
    ...(iconPath && extname(iconPath).toLowerCase() === '.ico' ? { icon: iconPath } : {}),
    description: appName,
  }

  for (const { dir, label } of targets) {
    try {
      // 改名后清理旧名称快捷方式（仅当旧快捷方式确实指向本应用时）
      if (prevAppName && prevAppName !== appName) {
        const oldLnk = join(dir, `${prevAppName}.lnk`)
        if (existsSync(oldLnk)) {
          try {
            const oldLink = shell.readShortcutLink(oldLnk)
            if (oldLink.target === process.execPath) {
              // 移入回收站而非直接删除，用户误操作可恢复
              void shell.trashItem(oldLnk).catch(() => {})
            }
          } catch {
            // readShortcutLink 对非本应用创建的 .lnk 会抛错 → 不动它
          }
        }
      }
      shell.writeShortcutLink(join(dir, `${appName}.lnk`), 'replace', shortcut)
      log(`[Branding] ${label} shortcut updated: ${appName}.lnk`)
    } catch (e) {
      err(`[Branding] ${label} shortcut update failed:`, (e as Error).message)
    }
  }
}

/**
 * 应用品牌到运行时对象（托盘 tooltip/图标、主窗口图标）。启动与 set 后各调用一次。
 */
function applyBranding(branding: Branding): void {
  const appName = getEffectiveAppName()

  // 托盘 tooltip
  try {
    state.trayInstance?.setToolTip(appName)
  } catch (e) {
    warn('[Branding] tray tooltip failed:', (e as Error).message)
  }

  // 主窗口任务栏图标：自定义图标存在且为 ico/png 时应用
  if (branding.iconPath && existsSync(branding.iconPath)) {
    try {
      state.mainWindow?.setIcon(branding.iconPath)
    } catch (e) {
      warn('[Branding] window setIcon failed:', (e as Error).message)
    }
  }
}

/**
 * 设置品牌（appName / iconPath 传 null 表示清除对应项）。
 * iconPath 传源文件路径时复制进 userData/branding-icons/ 统一保管。
 * 返回更新后的完整品牌信息；非法图标（格式/大小/不存在）返回 { error } 原因。
 */
export async function setBranding(patch: {
  appName?: string | null
  iconPath?: string | null
}): Promise<Branding & { error?: string }> {
  const current = getBranding()
  const next: Branding = { ...current }

  if (patch.appName !== undefined) {
    const trimmed = patch.appName?.trim() ?? ''
    if (trimmed.length === 0) {
      // 清除自定义名称
      if (next.appName) next.prevAppName = next.appName
      next.appName = undefined
    } else if (trimmed.length > 60) {
      return { ...next, error: '应用名称过长（最多 60 字符）' }
    } else {
      next.prevAppName = next.appName
      next.appName = trimmed
    }
  }

  if (patch.iconPath !== undefined) {
    if (patch.iconPath === null || patch.iconPath === '') {
      next.iconPath = undefined
    } else {
      const src = patch.iconPath
      const ext = extname(src).toLowerCase()
      if (!ALLOWED_ICON_EXTS.includes(ext)) {
        return { ...next, error: '图标仅支持 .ico / .png 格式' }
      }
      try {
        const st = await fsPromises.stat(src)
        if (!st.isFile() || st.size > ICON_MAX_BYTES) {
          return { ...next, error: '图标文件无效或超过 5MB' }
        }
        const iconDir = join(app.getPath('userData'), ICON_DIR_NAME)
        await fsPromises.mkdir(iconDir, { recursive: true })
        const dest = join(iconDir, `custom-icon${ext}`)
        await fsPromises.copyFile(src, dest)
        next.iconPath = dest
      } catch (e) {
        warn('[Branding] copy icon failed:', (e as Error).message)
        return { ...next, error: '图标文件读取失败' }
      }
    }
  }

  await writeBranding(next)
  applyBranding(next)

  // 名称发生任何变更（设置或清除）都要同步快捷方式：
  // - 设置名称：写入自定义名 .lnk，清理旧名 .lnk
  // - 清除名称：next.appName 为 undefined，此时 effectiveName 回落默认名、
  //   prevAppName 已记录旧自定义名 → updateShortcuts 恢复默认 .lnk 并清理旧 .lnk
  //   （否则快捷方式残留旧自定义名，与 resetBranding 的恢复行为不一致）
  // - 仅改图标且从未自定义名称时不改写，保持安装器写入的默认快捷方式
  const effectiveName = getEffectiveAppName()
  if (next.appName || current.appName) {
    updateShortcuts(effectiveName, next.iconPath, next.prevAppName)
  }

  return next
}

/** 启动时调用：应用持久化品牌（快捷方式不在启动时重写，避免每次启动都写盘） */
export function applyBrandingAtStartup(): void {
  try {
    applyBranding(getBranding())
  } catch (e) {
    warn('[Branding] apply at startup failed:', (e as Error).message)
  }
}

/** 清除全部自定义（名称与图标回落默认），并恢复默认快捷方式名称 */
export async function resetBranding(): Promise<Branding> {
  const current = getBranding()
  const prevName = current.appName
  const next: Branding = {}
  await writeBranding(next)
  applyBranding(next)
  if (prevName && prevName !== DEFAULT_APP_NAME) {
    // 恢复默认名称快捷方式（图标保持当前构建图标）
    updateShortcuts(DEFAULT_APP_NAME, undefined, prevName)
  }
  return next
}
