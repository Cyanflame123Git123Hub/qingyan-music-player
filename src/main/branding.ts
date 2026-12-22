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

import { app, shell, BrowserWindow } from 'electron'
import { existsSync, promises as fsPromises, readFileSync, readdirSync } from 'fs'
import { join, extname, dirname, basename } from 'path'
import { getTrayIconPath, getTaskbarIconPath, log, warn, err, safeSend } from './runtime'
import { buildIcoFromPng, buildTrayPngFromImage } from './iconPacker'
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
/** 统一保管的自定义图标文件名：快捷方式 .lnk 仅认 .ico，PNG 源会被转码为该文件 */
const CUSTOM_ICON_NAME = 'custom-icon.ico'
/** 托盘专用 24×24 PNG 副本（Chromium 对 ICO 按 256px 解码，托盘需精确尺寸避免模糊） */
const CUSTOM_TRAY_ICON_NAME = 'custom-icon-tray.png'

/** Windows 文件名非法字符（含控制字符）；名称将直接用作 .lnk 文件名，必须前置拦截 */
const INVALID_WIN_NAME_CHARS = /[<>:"/\\|?*\x00-\x1F]/
/** Windows 保留设备名（不允许作为文件名主体） */
const RESERVED_WIN_NAMES = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)/i
/** 只扫描开始菜单的一级子目录：覆盖 NSIS 安装器生成的 Programs\<productName>\ 结构 */
const SHORTCUT_SCAN_DEPTH = 1

export interface ShortcutSyncResult {
  /** 全部目标是否成功（无失败项） */
  ok: boolean
  /** 已写入/重写的 .lnk 文件路径 */
  updated: string[]
  /** 已发起回收站清理的旧名 .lnk 路径 */
  removed: string[]
  /** 失败明细，用于向用户如实反馈而非虚假"已更新" */
  failed: Array<{ label: string; path: string; reason: string }>
}

/** 校验自定义应用名能否安全地作为 Windows 快捷方式文件名；null 表示合法 */
export function validateAppName(raw: string): string | null {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null
  if (trimmed.length > 60) return '应用名称过长（最多 60 字符）'
  if (INVALID_WIN_NAME_CHARS.test(trimmed)) return '应用名称不能包含 < > : " / \\ | ? * 等字符'
  if (RESERVED_WIN_NAMES.test(trimmed)) return '应用名称不能使用系统保留名（CON/PRN/AUX/NUL/COM1-9/LPT1-9）'
  if (trimmed.endsWith('.')) return '应用名称不能以点号结尾'
  return null
}

function brandingFilePath(): string {
  return join(app.getPath('userData'), BRANDING_FILE)
}

function customIconPath(): string {
  return join(app.getPath('userData'), ICON_DIR_NAME, CUSTOM_ICON_NAME)
}

function customTrayIconPath(): string {
  return join(app.getPath('userData'), ICON_DIR_NAME, CUSTOM_TRAY_ICON_NAME)
}

/**
 * 取托盘应使用的自定义图标：优先 24×24 PNG 副本，回落主 ICO 文件。
 * 供托盘创建与播放态切换共用（同一优先级口径）。
 */
export function getCustomTrayIcon(): string | null {
  const branding = getBranding()
  if (!branding.iconPath || !existsSync(branding.iconPath)) return null
  const trayPng = customTrayIconPath()
  return existsSync(trayPng) ? trayPng : branding.iconPath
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

function listShortcutRoots(): Array<{ dir: string; label: string }> {
  const roots: Array<{ dir: string; label: string }> = []
  try {
    roots.push({ dir: app.getPath('desktop'), label: '桌面' })
    roots.push({
      dir: join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
      label: '开始菜单',
    })
  } catch (e) {
    warn('[Branding] resolve shortcut dirs failed:', (e as Error).message)
  }
  return roots
}

/**
 * 枚举 root 下（含一级子目录）target 指向本应用 exe 的 .lnk。
 * 覆盖 NSIS 安装器生成的 Programs\<productName>\<productName>.lnk 层级，
 * 避免只在 Programs 根目录写新入口而旧开始菜单项原封不动。
 */
function collectAppShortcuts(dir: string, depth = 0): string[] {
  const found: string[] = []
  if (depth > SHORTCUT_SCAN_DEPTH) return found
  let entries: import('fs').Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return found
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory() && depth < SHORTCUT_SCAN_DEPTH) {
      found.push(...collectAppShortcuts(full, depth + 1))
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.lnk')) {
      try {
        const link = shell.readShortcutLink(full)
        if (link.target && link.target.toLowerCase() === process.execPath.toLowerCase()) {
          found.push(full)
        }
      } catch {
        // 非本应用创建的 .lnk 或读取失败 → 不动它
      }
    }
  }
  return found
}

/**
 * 更新快捷方式（桌面 + 开始菜单）：枚举所有指向本应用的 .lnk，原地改名并重写图标/描述，
 * 清理旧名入口；无入口时按默认位置补写。返回逐项结果，供 UI 如实反馈失败，
 * 消除"写入全部失败仍提示已更新"的虚假成功。
 */
function updateShortcuts(appName: string, iconPath: string | undefined): ShortcutSyncResult {
  const result: ShortcutSyncResult = { ok: true, updated: [], removed: [], failed: [] }
  const shortcut = {
    target: process.execPath,
    cwd: app.getAppPath(),
    // iconPath 已统一为 .ico（PNG 源在保存时转码），可直接作为快捷方式图标；
    // 未自定义时不传，保持安装器写入的默认图标
    ...(iconPath && extname(iconPath).toLowerCase() === '.ico' ? { icon: iconPath } : {}),
    description: appName,
  }

  for (const { dir: root, label } of listShortcutRoots()) {
    const existing = collectAppShortcuts(root)
    const handledDirs = new Set<string>()

    for (const lnk of existing) {
      const expected = `${appName}.lnk`
      if (basename(lnk).toLowerCase() === expected.toLowerCase()) {
        try {
          shell.writeShortcutLink(lnk, 'replace', shortcut)
          result.updated.push(lnk)
          handledDirs.add(dirname(lnk))
        } catch (e) {
          result.ok = false
          result.failed.push({ label, path: lnk, reason: (e as Error).message })
        }
      } else {
        // 旧名 .lnk 移入回收站而非直接删除，用户误操作可恢复
        void shell.trashItem(lnk).catch((e) => {
          warn('[Branding] trash old shortcut failed:', lnk, (e as Error).message)
        })
        result.removed.push(lnk)
        handledDirs.add(dirname(lnk))
      }
    }

    // 有旧入口被清理 → 在原目录补写新名（保留开始菜单子目录层级）；否则写根目录
    for (const d of handledDirs.size > 0 ? [...handledDirs] : [root]) {
      const target = join(d, `${appName}.lnk`)
      if (result.updated.some((p) => p.toLowerCase() === target.toLowerCase())) continue
      try {
        shell.writeShortcutLink(target, 'create', shortcut)
        result.updated.push(target)
      } catch (e) {
        result.ok = false
        result.failed.push({ label, path: target, reason: (e as Error).message })
      }
    }
  }

  if (!result.ok) {
    for (const f of result.failed) err(`[Branding] shortcut failed (${f.label}): ${f.path} - ${f.reason}`)
  }
  return result
}

/**
 * 向所有窗口广播品牌变更（T19 被动刷新）：名称/图标变更后，已打开窗口内的页面
 * （如 Titlebar 应用名、迷你窗口/桌面背景）订阅该事件即可跟随刷新，无需手动重载。
 * 携带当前生效应用名（自定义优先，回落默认）。
 */
function broadcastBrandingChanged(): void {
  const name = getEffectiveAppName()
  for (const win of BrowserWindow.getAllWindows()) {
    safeSend(win.webContents, 'branding:changed', name)
  }
}

/**
 * 应用品牌到运行时对象（托盘 tooltip/图标、主窗口图标）。启动与 set 后各调用一次。
 */
function applyBranding(branding: Branding): void {
  const appName = getEffectiveAppName()

  // 主窗口 OS 层标题：任务栏悬浮 / Alt-Tab / 窗口管理器显示面（页面内 Titlebar 已
  // 经 app:get-info 取自定义名，此处补齐 BrowserWindow title 的 OS 层同步）
  try {
    state.mainWindow?.setTitle(appName)
  } catch (e) {
    warn('[Branding] window setTitle failed:', (e as Error).message)
  }

  // 托盘 tooltip
  try {
    state.trayInstance?.setToolTip(appName)
  } catch (e) {
    warn('[Branding] tray tooltip failed:', (e as Error).message)
  }

  // 托盘图标即时刷新：设置后无需重启即生效。
  // 自定义图标全程生效（播放/暂停一致，见 ipc.ts tray:set-playing 同口径）；
  // 清除自定义时按最近播放态回落，避免播放中被重置成空闲图标
  try {
    const tray = state.trayInstance
    if (tray && !tray.isDestroyed()) {
      const customTray = getCustomTrayIcon()
      if (customTray) {
        tray.setImage(customTray)
      } else {
        tray.setImage(
          state.trayIsPlaying && state.trayPlayingIconPath
            ? state.trayPlayingIconPath
            : getTrayIconPath('icon.png'),
        )
      }
    }
  } catch (e) {
    warn('[Branding] tray setImage failed:', (e as Error).message)
  }

  // 主窗口任务栏图标：自定义图标存在时应用；清除自定义时回落构建图标（即时生效，无需重启）
  try {
    const win = state.mainWindow
    if (win && !win.isDestroyed()) {
      const icon = branding.iconPath && existsSync(branding.iconPath)
        ? branding.iconPath
        : getTaskbarIconPath()
      if (existsSync(icon)) win.setIcon(icon)
    }
  } catch (e) {
    warn('[Branding] window setIcon failed:', (e as Error).message)
  }

  // T19 被动刷新：向所有窗口广播品牌变更，页面内展示点（Titlebar/迷你窗口）订阅后即时跟随
  broadcastBrandingChanged()
}

/**
 * 设置品牌（appName / iconPath 传 null 表示清除对应项）。
 * iconPath 传源文件路径时复制进 userData/branding-icons/ 统一保管。
 * 返回更新后的完整品牌信息；非法图标（格式/大小/不存在）返回 { error } 原因。
 */
export async function setBranding(patch: {
  appName?: string | null
  iconPath?: string | null
}): Promise<Branding & { error?: string; shortcut?: ShortcutSyncResult }> {
  const current = getBranding()
  const next: Branding = { ...current }

  if (patch.appName !== undefined) {
    const trimmed = patch.appName?.trim() ?? ''
    const nameError = validateAppName(trimmed)
    if (nameError) return { ...next, error: nameError }
    if (trimmed.length === 0) {
      // 清除自定义名称
      if (next.appName) next.prevAppName = next.appName
      next.appName = undefined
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
        const dest = customIconPath()
        if (ext === '.ico') {
          await fsPromises.copyFile(src, dest)
        } else {
          // PNG → 多尺寸 ICO 转码：快捷方式 .lnk 的图标字段仅支持 .ico，
          // 统一转码后桌面/开始菜单/任务栏消费这份文件
          await buildIcoFromPng(src, dest)
        }
        // 托盘专用 24×24 PNG：Chromium 对 ICO 统一按 256px 解码（小条目被放大），
        // 托盘用精确尺寸副本保证清晰；源为 .ico 时同样能解码出最大档后缩放
        await buildTrayPngFromImage(src, customTrayIconPath())
        next.iconPath = dest
      } catch (e) {
        warn('[Branding] copy icon failed:', (e as Error).message)
        return { ...next, error: '图标文件读取失败（可能不是有效图片）' }
      }
    }
  }

  await writeBranding(next)
  applyBranding(next)

  // 快捷方式同步触发条件：名称变更或图标变更任一发生即重写。
  // - 设置名称：写入自定义名 .lnk，清理旧名 .lnk
  // - 清除名称：next.appName 为 undefined，此时 effectiveName 回落默认名、
  //   prevAppName 已记录旧自定义名 → updateShortcuts 恢复默认 .lnk 并清理旧 .lnk
  //   （否则快捷方式残留旧自定义名，与 resetBranding 的恢复行为不一致）
  // - 仅改图标（含首次设置/更换/清除）：同样重写快捷方式——图标是 .lnk 的
  //   一部分，「只改图标不改名」的用户此前永远看不到快捷方式更新
  const effectiveName = getEffectiveAppName()
  const iconChanged = next.iconPath !== current.iconPath
  let shortcut: ShortcutSyncResult | undefined
  if (patch.appName !== undefined || iconChanged) {
    shortcut = updateShortcuts(effectiveName, next.iconPath)
  }

  return { ...next, ...(shortcut ? { shortcut } : {}) }
}

/** 启动时调用：应用持久化品牌（快捷方式不在启动时重写，避免每次启动都写盘） */
export function applyBrandingAtStartup(): void {
  try {
    const branding = getBranding()
    // 旧数据迁移：早期版本把 PNG 原样存为 custom-icon.png，快捷方式 .lnk
    // 无法消费 PNG（图标字段仅支持 .ico）→ 首次启动时现场转码为统一 .ico。
    // 迁移完成后 iconPath 已是 .ico，此分支下次启动不再进入（一次性、幂等）
    if (branding.iconPath && extname(branding.iconPath).toLowerCase() === '.png') {
      void migrateLegacyPngIcon(branding).catch((e) => {
        warn('[Branding] legacy icon migration failed:', (e as Error).message)
      })
    }
    applyBranding(branding)
  } catch (e) {
    warn('[Branding] apply at startup failed:', (e as Error).message)
  }
}

/** 旧版 PNG 图标迁移：转码为 .ico + 托盘 PNG → 写回 branding.json → 补写快捷方式图标 */
async function migrateLegacyPngIcon(branding: Branding): Promise<void> {
  const dest = customIconPath()
  await buildIcoFromPng(branding.iconPath!, dest)
  await buildTrayPngFromImage(branding.iconPath!, customTrayIconPath())
  const next = { ...branding, iconPath: dest }
  await writeBranding(next)
  // 迁移即「图标变更」：补写快捷方式，让此前从未生效的自定义图标落地
  updateShortcuts(getEffectiveAppName(), next.iconPath)
  log('[Branding] legacy PNG icon migrated to unified .ico')
}

/** 清除全部自定义（名称与图标回落默认），并恢复默认快捷方式名称与图标 */
export async function resetBranding(): Promise<Branding & { shortcut?: ShortcutSyncResult }> {
  const next: Branding = {}
  await writeBranding(next)
  applyBranding(next)
  // 无条件同步：即使只自定义过图标未改名，也要把快捷方式图标恢复为安装器默认
  const shortcut = updateShortcuts(DEFAULT_APP_NAME, undefined)
  return { ...next, shortcut }
}
