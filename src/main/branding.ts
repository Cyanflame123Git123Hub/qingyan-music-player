/**
 * branding - 应用品牌自定义（安装后）
 *
 * 功能：用户可在设置中自定义「应用名称」与「应用图标」，主进程持久化到
 * userData/branding.json，并即时应用到：
 *  - 托盘 tooltip 与托盘图标（自定义图标优先；播放/暂停恒定）
 *  - 主窗口 OS 标题与任务栏图标（setTitle / setIcon）
 *  - 桌面 + 开始菜单快捷方式（shell.writeShortcutLink，名称/图标随品牌更新；
 *    改名时清理旧名称快捷方式，避免重复入口；继承 AUMID/args 并通知 Explorer 刷新缓存）
 *  - 任务栏固定项（先 TaskbarUnpin 取消旧固定项，再固定新快捷方式）与公共用户入口
 *
 * 图标文件复制进 userData/branding-icons/ 目录保存，避免用户移动原文件后失效。
 * 名称为空即视为清除自定义，回落构建期品牌（--app-name，否则「青焰音乐日记」）。
 *
 * 命名分层：本模块管理「品牌层」（窗口标题 / 托盘 tooltip / 快捷方式显示名，可自定义）；
 * 「系统层」标识固定为 MusicPlayer（package.json productName / executableName 与
 * assets/build/installer.nsh 的安装目录、注册表 Capabilities 与默认应用列表名），
 * 两层独立，自定义品牌名不会改变系统默认应用列表中的 MusicPlayer 标识。
 */

import { app, shell, BrowserWindow } from 'electron'
import { execFile } from 'child_process'
import { existsSync, mkdirSync, promises as fsPromises, readFileSync, readdirSync } from 'fs'
import { join, extname, dirname, basename } from 'path'
import { getTrayIconPath, getTaskbarIconPath, log, warn, err, safeSend } from './runtime'
import { buildIcoFromPng, buildTrayPngFromImage } from './iconPacker'
import { state } from './state'

export interface Branding {
  /** 自定义应用名称；空 = 回落构建期品牌名（默认「青焰音乐日记」） */
  appName?: string
  /** 自定义图标绝对路径（userData/branding-icons/ 内的副本）；空 = 使用构建图标 */
  iconPath?: string
  /** 当前图标来自哪个内置预设（仅用于 UI 高亮；用户上传时清除） */
  presetId?: string
}

/** 内置默认应用名（dev / 单测 / 未注入构建期品牌时回落） */
const FALLBACK_APP_NAME = '青焰音乐日记'
declare global {
  var __BUILD_APP_NAME__: string | undefined
}

/** 构建期默认应用名：安装前通道 --app-name 经 QY_APP_NAME → __BUILD_APP_NAME__ 注入 */
export function getDefaultAppName(): string {
  const injected = typeof __BUILD_APP_NAME__ === 'string' ? __BUILD_APP_NAME__.trim() : ''
  return injected || FALLBACK_APP_NAME
}

const BRANDING_FILE = 'branding.json'
const ICON_DIR_NAME = 'branding-icons'
const ALLOWED_ICON_EXTS = ['.ico', '.png']
const ICON_MAX_BYTES = 5 * 1024 * 1024
/** 统一保管的自定义图标文件名：快捷方式 .lnk 仅认 .ico，PNG 源会被转码为该文件 */
const CUSTOM_ICON_NAME = 'custom-icon.ico'
/** 托盘专用 24×24 PNG 副本（Chromium 对 ICO 按 256px 解码，托盘需精确尺寸避免模糊） */
const CUSTOM_TRAY_ICON_NAME = 'custom-icon-tray.png'

/** Windows 文件名非法标点（控制字符另用码点检查，避免 no-control-regex）；名称将直接用作 .lnk 文件名，必须前置拦截 */
const INVALID_WIN_NAME_PUNCT = /[<>:"/\\|?*]/
/** Windows 保留设备名（不允许作为文件名主体） */
const RESERVED_WIN_NAMES = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)/i
/** 只扫描开始菜单的一级子目录：覆盖 NSIS 安装器生成的 Programs\<productName>\ 结构 */
const SHORTCUT_SCAN_DEPTH = 1

interface ShortcutRoot {
  dir: string
  label: string
  /** 公共用户目录：普通权限无写入权，仅当目录内已存在本应用入口时才同步 */
  optional?: boolean
  /** 任务栏固定项：先取消旧固定项，再固定新快捷方式，避免旧项残留 */
  pinned?: boolean
}

interface ShortcutEntry {
  path: string
  details: Electron.ShortcutDetails
}

export interface ShortcutSyncResult {
  /** 全部目标是否成功（无失败项） */
  ok: boolean
  /** 已写入/重写的 .lnk 文件路径 */
  updated: string[]
  /** 已成功移入回收站的旧名 .lnk 路径 */
  removed: string[]
  /** 失败明细，用于向用户如实反馈而非虚假"已更新" */
  failed: Array<{ label: string; path: string; reason: string }>
  /** 逐目标摘要（桌面 / 开始菜单 / 任务栏固定 / 公共入口），设置页据此逐项展示结果 */
  targets: Array<{ label: string; ok: boolean; detail: string }>
}

/** 校验自定义应用名能否安全地作为 Windows 快捷方式文件名；null 表示合法 */
export function validateAppName(raw: string): string | null {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null
  if (trimmed.length > 60) return '应用名称过长（最多 60 字符）'
  if (INVALID_WIN_NAME_PUNCT.test(trimmed) || [...trimmed].some((ch) => ch.charCodeAt(0) < 0x20)) {
    return '应用名称不能包含 < > : " / \\ | ? * 等字符'
  }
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

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** 清理自定义图标副本（含旧版迁移遗留 PNG / 预设临时源），保证恢复默认后目录无残留 */
async function cleanupCustomIconFiles(): Promise<void> {
  const dir = join(app.getPath('userData'), ICON_DIR_NAME)
  for (const name of [CUSTOM_ICON_NAME, CUSTOM_TRAY_ICON_NAME, 'preset-source.png', 'custom-icon.png']) {
    await fsPromises.unlink(join(dir, name)).catch(() => {})
  }
}

/**
 * 内置预设图标通道：把渲染层 canvas 生成的 PNG dataURL 走与用户上传完全一致的
 * ICO + 托盘 PNG 转码链路；临时源文件在 finally 中删除，不留下额外文件。
 */
async function saveIconFromPngDataUrl(dataUrl: string): Promise<void> {
  const prefix = 'data:image/png;base64,'
  if (!dataUrl.startsWith(prefix)) throw new Error('仅支持 PNG dataURL')
  const b64 = dataUrl.slice(prefix.length)
  if (b64.length > Math.ceil(ICON_MAX_BYTES * 1.4)) throw new Error('图标数据过大')
  const buf = Buffer.from(b64, 'base64')
  if (buf.length === 0 || buf.length > ICON_MAX_BYTES || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('图标数据无效（不是有效 PNG）')
  }
  const dir = join(app.getPath('userData'), ICON_DIR_NAME)
  await fsPromises.mkdir(dir, { recursive: true })
  const tmpSource = join(dir, 'preset-source.png')
  try {
    await fsPromises.writeFile(tmpSource, buf)
    await buildIcoFromPng(tmpSource, customIconPath())
    await buildTrayPngFromImage(tmpSource, customTrayIconPath())
  } finally {
    await fsPromises.unlink(tmpSource).catch(() => {})
  }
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
      presetId: typeof data.presetId === 'string' ? data.presetId : undefined,
    }
  } catch {
    return {}
  }
}

/** 当前生效的应用名称（自定义优先，回落构建期品牌名） */
export function getEffectiveAppName(): string {
  const custom = getBranding().appName?.trim()
  return custom && custom.length > 0 ? custom : getDefaultAppName()
}

async function writeBranding(data: Branding): Promise<void> {
  await fsPromises.writeFile(brandingFilePath(), JSON.stringify(data, null, 2), 'utf-8')
}

function listShortcutRoots(): ShortcutRoot[] {
  const roots: ShortcutRoot[] = []
  try {
    roots.push({ dir: app.getPath('desktop'), label: '桌面' })
    roots.push({
      dir: join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
      label: '开始菜单',
    })
    if (process.platform === 'win32') {
      const appData = app.getPath('appData')
      // Windows「固定到任务栏」的快捷方式是独立 .lnk 副本，与桌面/开始菜单互不联动
      roots.push({
        dir: join(appData, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar'),
        label: '任务栏固定',
        pinned: true,
      })
      // 管理员/所有用户安装场景：公共桌面与公共开始菜单；仅在已存在本应用入口时尝试同步
      if (process.env.PUBLIC) {
        roots.push({ dir: join(process.env.PUBLIC, 'Desktop'), label: '公共桌面', optional: true })
      }
      if (process.env.ProgramData) {
        roots.push({
          dir: join(process.env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
          label: '公共开始菜单',
          optional: true,
        })
      }
    }
  } catch (e) {
    warn('[Branding] resolve shortcut dirs failed:', (e as Error).message)
  }
  return roots
}

/**
 * 枚举 root 下（含一级子目录）target 指向本应用 exe 的 .lnk，并保留原快捷方式详情。
 * 覆盖 NSIS 安装器生成的 Programs\<productName>\<productName>.lnk 层级，
 * 以及任务栏固定项；返回详情用于继承 AUMID / args / iconIndex，避免重写后破坏系统关联。
 */
function collectAppShortcuts(dir: string, depth = 0): ShortcutEntry[] {
  const found: ShortcutEntry[] = []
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
        const details = shell.readShortcutLink(full)
        if (details.target && details.target.toLowerCase() === process.execPath.toLowerCase()) {
          found.push({ path: full, details })
        }
      } catch {
        // 非本应用创建的 .lnk 或读取失败 → 不动它
      }
    }
  }
  return found
}

/**
 * 解码 PowerShell 输出。
 *
 * Windows PowerShell 5.1 按控制台代码页（简体中文系统为 GBK/936）写 stderr，
 * Node 默认按 UTF-8 解码，中文错误信息会变成 U+FFFD（界面上表现为「乱码」，
 * 例如「PowerShell 写快捷方式失败：�޷������ݷ�ʽ…」）。
 * 这里统一以 buffer 取回：本身是合法 UTF-8 就按 UTF-8，否则回落 GBK。
 */
export function decodePowerShellOutput(buf: Buffer | string | null | undefined): string {
  if (!buf) return ''
  if (typeof buf === 'string') return buf
  const utf8 = buf.toString('utf8')
  if (!utf8.includes('\uFFFD')) return utf8
  try {
    return new TextDecoder('gbk').decode(buf)
  } catch {
    // 运行时不带 GBK 解码表时退化为剔除替换字符，至少不留乱码块
    return utf8.replace(/\uFFFD/g, '')
  }
}

/**
 * 写完后通知 Windows Explorer 刷新 .lnk 图标缓存。
 * writeShortcutLink 只改磁盘文件，不触发 SHChangeNotify；Explorer 会继续显示旧图标，
 * 而托盘走 Shell_NotifyIcon 立即生效——这正是「通知栏变了、桌面/任务栏没变」的成因。
 */
function notifyExplorerShortcutUpdate(paths: string[]): void {
  if (process.platform !== 'win32' || paths.length === 0) return
  const quote = (p: string) => `'${p.replace(/'/g, "''")}'`
  const calls = paths.map((p) => `[QyShell]::SHChangeNotify(0x2000, 0x5, ${quote(p)}, [IntPtr]::Zero)`).join('; ')
  const script =
    `Add-Type -Namespace Win32 -Name QyShell -MemberDefinition ` +
    `'[DllImport("shell32.dll", CharSet=CharSet.Unicode)] public static extern void SHChangeNotify(int eventId, uint flags, string item1, IntPtr item2);' ` +
    `-ErrorAction SilentlyContinue; ${calls}`
  execFile(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { timeout: 5000, windowsHide: true, encoding: 'buffer' },
    (e, _stdout, stderr) => {
      if (e) warn('[Branding] shell icon refresh failed:', decodePowerShellOutput(stderr) || e.message)
    },
  )
}

/**
 * 通过 Windows Shell.Application COM 的 TaskbarUnpin / TaskbarPin 动词操作任务栏固定项。
 * 不能只删 .lnk：Explorer 在 HKCU\...\Explorer\Taskband 的 Favorites 二进制项里也维护
 * 固定列表，直接删文件会留下幽灵固定项，必须走 Shell 动词保持注册表与文件同步。
 */
function runTaskbarVerb(verb: 'TaskbarUnpin' | 'TaskbarPin', lnkPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') return resolve()
    const q = (s: string) => `'${s.replace(/'/g, "''")}'`
    const fallbackPattern = verb === 'TaskbarUnpin' ? '取消固定|Unpin' : '固定到任务栏|Pin to taskbar'
    const script =
      `$shell = New-Object -ComObject Shell.Application; ` +
      `$folder = $shell.NameSpace(${q(dirname(lnkPath))}); ` +
      `if (-not $folder) { exit 1 }; ` +
      `$item = $folder.ParseName(${q(basename(lnkPath))}); ` +
      `if (-not $item) { exit 1 }; ` +
      `try { $item.InvokeVerb('${verb}') } catch { ` +
      `$match = $item.Verbs() | Where-Object { $_.Name -match '${fallbackPattern}' } | Select-Object -First 1; ` +
      `if ($match) { $match.DoIt() } else { exit 1 } }`
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 10000, windowsHide: true, encoding: 'buffer' },
      (e, _stdout, stderr) => {
        if (e) {
          warn(`[Branding] taskbar ${verb} failed:`, lnkPath, decodePowerShellOutput(stderr) || e.message)
          reject(e)
        } else resolve()
      },
    )
  })
}

/**
 * PowerShell / WScript.Shell 兜底写 .lnk。
 *
 * Electron 44.x 实测：`shell.writeShortcutLink` 在本机环境对 create / update / replace
 * 全部返回 false（同参数下 WScript.Shell 可正常创建），导致改品牌后桌面与开始菜单
 * 入口「删了却没建」。这里用系统自带的 COM 接口补写，保证入口不丢。
 * 已知限制：WScript.Shell 无法写入 AppUserModelID / ToastActivatorCLSID，
 * 因此同步后的任务栏分组与 Toast 归属依赖系统默认行为。
 */
function writeLinkViaWScript(
  target: string,
  details: Electron.ShortcutDetails,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({ ok: false, reason: '当前平台不支持写入快捷方式' })
      return
    }
    const q = (v: string) => `'${v.replace(/'/g, "''")}'`
    const script = [
      '$ErrorActionPreference = "Stop"',
      '$ws = New-Object -ComObject WScript.Shell',
      `$lnk = $ws.CreateShortcut(${q(target)})`,
      `$lnk.TargetPath = ${q(details.target)}`,
      ...(details.args ? [`$lnk.Arguments = ${q(details.args)}`] : []),
      ...(details.cwd ? [`$lnk.WorkingDirectory = ${q(details.cwd)}`] : []),
      ...(details.description ? [`$lnk.Description = ${q(details.description)}`] : []),
      ...(details.icon ? [`$lnk.IconLocation = ${q(`${details.icon},${details.iconIndex ?? 0}`)}`] : []),
      '$lnk.Save()',
    ].join('; ')
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 8000, windowsHide: true, encoding: 'buffer' },
      (e, _stdout, stderr) => {
        if (e) {
          const raw = decodePowerShellOutput(stderr).trim() || e.message
          const detail = raw.split(/\r?\n/)[0].slice(0, 160)
          resolve({ ok: false, reason: `PowerShell 写快捷方式失败：${detail}` })
          return
        }
        if (!existsSync(target)) {
          resolve({ ok: false, reason: '写入后快捷方式文件不存在' })
          return
        }
        resolve({ ok: true })
      },
    )
  })
}

/**
 * 写入 .lnk 并校验「真的写成功了」。
 *
 * shell.writeShortcutLink 失败时不抛异常，而是返回 false —— 旧实现只 try/catch 就把它
 * 计入 updated，于是「旧的已删除、新的没创建」也照样提示已更新（用户看到的就是
 * 开始菜单入口消失且再也不回来）。这里把返回值与落盘存在性都当作成功判据，
 * 并在 Electron 写入被系统拒绝时回落到 PowerShell COM 通道。
 */
async function writeLink(
  target: string,
  details: Electron.ShortcutDetails,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  // 父目录缺失时两条通道都只会报「无法保存 / 拒绝写入」，把可修复前提混进了系统拒绝：
  // 先补建目录（开始菜单层级被清理、桌面被重定向到新目录等场景下很常见）。
  try {
    mkdirSync(dirname(target), { recursive: true })
  } catch {
    // 无权限时不拦截：让下面的真实写入结果如实回报失败原因
  }
  let primaryReason: string
  try {
    const ret = shell.writeShortcutLink(target, 'replace', details)
    if (ret !== false && existsSync(target)) return { ok: true }
    primaryReason = ret === false ? 'writeShortcutLink 返回 false' : '写入后快捷方式文件不存在'
  } catch (e) {
    primaryReason = (e as Error).message
  }
  const fallback = await writeLinkViaWScript(target, details)
  if (fallback.ok) return fallback
  return {
    ok: false,
    reason: `系统拒绝写入快捷方式（${primaryReason}）；PowerShell 兜底失败：${fallback.reason}`,
  }
}

/**
 * 更新快捷方式（桌面 + 开始菜单 + 任务栏固定 + 公共入口）：
 * - 普通入口：枚举所有指向本应用的 .lnk，原地改名并重写图标/描述，旧名入口 await 清理后补写新名
 * - 任务栏固定项：先 Shell 动词 TaskbarUnpin 取消所有旧固定项并清理残留 .lnk，
 *   再写入新名 .lnk 并 TaskbarPin 固定新快捷方式（仅当用户原本有固定项时执行）
 * - 继承原 .lnk 的 AUMID / args / iconIndex / toastActivatorClsid，避免破坏任务栏分组与跳转列表
 * 返回逐项结果，供 UI 如实反馈失败，消除"写入全部失败仍提示已更新"的虚假成功。
 */
async function updateShortcuts(appName: string, iconPath: string | undefined): Promise<ShortcutSyncResult> {
  const result: ShortcutSyncResult = { ok: true, updated: [], removed: [], failed: [], targets: [] }
  const expected = `${appName}.lnk`
  const base = {
    target: process.execPath,
    cwd: app.getAppPath(),
    // Electron 要求 icon 与 iconIndex 同时设置，否则 .lnk 图标字段被忽略；
    // iconPath 已统一为 .ico（PNG 源在保存时转码），未自定义时不传，保持安装器默认图标
    ...(iconPath && extname(iconPath).toLowerCase() === '.ico' ? { icon: iconPath, iconIndex: 0 } : {}),
    description: appName,
  }

  /** 基于原快捷方式详情合成新详情：覆盖品牌字段，继承系统关联字段 */
  const mergeDetails = (old?: Electron.ShortcutDetails): Electron.ShortcutDetails => ({
    ...base,
    ...(old?.cwd ? { cwd: old.cwd } : {}),
    ...(old?.args ? { args: old.args } : {}),
    ...(old?.appUserModelId ? { appUserModelId: old.appUserModelId } : {}),
    ...(old?.toastActivatorClsid ? { toastActivatorClsid: old.toastActivatorClsid } : {}),
    // 未自定义图标时不继承旧 iconIndex：replace 会新建默认图标快捷方式，保持字段干净
  })

  /** 单目标收尾摘要：以本目标新增的 updated/failed 数量判定该目标是否成功 */
  const summarize = (root: ShortcutRoot, updStart: number, failStart: number): void => {
    const updated = result.updated.length - updStart
    const failed = result.failed.slice(failStart)
    result.targets.push({
      label: root.label,
      ok: failed.length === 0,
      detail: failed.length > 0
        ? `${failed[0].reason}${failed.length > 1 ? ` 等 ${failed.length} 项失败` : ''}`
        : updated > 0
          ? `已创建/更新 ${updated} 个入口`
          : '未发现本应用入口',
    })
  }

  for (const root of listShortcutRoots()) {
    const updStart = result.updated.length
    const failStart = result.failed.length
    const existing = collectAppShortcuts(root.dir)
    // 公共目录仅在本应用确有入口时同步，避免普通权限用户每次改品牌都看到权限失败
    if (existing.length === 0 && root.optional) { summarize(root, updStart, failStart); continue }

    if (root.pinned) {
      // 未固定过本应用时不主动往用户任务栏塞图标
      if (existing.length === 0) { summarize(root, updStart, failStart); continue }
      const inherited = existing[0].details
      // 1) 先取消全部旧固定项（Shell 动词同步 Taskband 注册表），再清理可能残留的 .lnk
      for (const entry of existing) {
        try {
          await runTaskbarVerb('TaskbarUnpin', entry.path)
        } catch (e) {
          result.ok = false
          result.failed.push({ label: root.label, path: entry.path, reason: `取消旧固定项失败：${(e as Error).message}` })
        }
        if (existsSync(entry.path)) {
          try {
            await shell.trashItem(entry.path)
            result.removed.push(entry.path)
          } catch (e) {
            result.ok = false
            result.failed.push({ label: root.label, path: entry.path, reason: `旧固定项清理失败：${(e as Error).message}` })
          }
        }
      }
      // 2) 生成新名快捷方式（新名称/新图标，继承 AUMID/args 等系统关联字段）
      const target = join(root.dir, expected)
      const written = await writeLink(target, mergeDetails(inherited))
      if (!written.ok) {
        result.ok = false
        result.failed.push({ label: root.label, path: target, reason: written.reason })
        summarize(root, updStart, failStart)
        continue
      }
      result.updated.push(target)
      // 3) 固定新快捷方式；Win11 若禁止程序化固定，如实反馈并提示手动固定
      try {
        await runTaskbarVerb('TaskbarPin', target)
      } catch (e) {
        result.ok = false
        result.failed.push({
          label: root.label,
          path: target,
          reason: `新快捷方式已生成，但固定失败（可手动拖拽到任务栏）：${(e as Error).message}`,
        })
      }
      summarize(root, updStart, failStart)
      continue
    }

    /** 需要补写新名 .lnk 的目录（桌面根 / 开始菜单子目录等） */
    const targetDirs = new Set<string>()
    /** 改名重建时从被清理的旧入口继承 AUMID / args 等系统关联字段 */
    const inherited = new Map<string, Electron.ShortcutDetails>()
    for (const entry of existing) {
      const dir = dirname(entry.path)
      if (basename(entry.path).toLowerCase() === expected.toLowerCase()) {
        const written = await writeLink(entry.path, mergeDetails(entry.details))
        if (written.ok) result.updated.push(entry.path)
        else {
          result.ok = false
          result.failed.push({ label: root.label, path: entry.path, reason: written.reason })
          // 同名入口写失败也要登记目录：后面的补写分支再试一次，双保险
          targetDirs.add(dir)
        }
        continue
      }
      // 旧名 .lnk 移入回收站而非直接删除，必须等待完成才补写；失败如实上报
      try {
        await shell.trashItem(entry.path)
        result.removed.push(entry.path)
      } catch (e) {
        result.ok = false
        result.failed.push({ label: root.label, path: entry.path, reason: `旧快捷方式清理失败：${(e as Error).message}` })
      }
      // 无论旧项是否清理成功都登记目录：宁可多一个入口，也不能「删了却没建」
      targetDirs.add(dir)
      if (!inherited.has(dir)) inherited.set(dir, entry.details)
    }

    // 有旧入口被清理 → 在原目录补写新名（保留开始菜单子目录层级）；否则写根目录
    for (const d of targetDirs.size > 0 ? [...targetDirs] : [root.dir]) {
      const target = join(d, expected)
      if (result.updated.some((p) => p.toLowerCase() === target.toLowerCase())) continue
      const written = await writeLink(target, mergeDetails(inherited.get(d)))
      if (written.ok) {
        result.updated.push(target)
        continue
      }
      // 子目录（如 Programs\<productName>\）写不进去时回落到该根目录，至少保证开始菜单里有入口
      if (d !== root.dir) {
        const fallback = join(root.dir, expected)
        const alreadyWritten = result.updated.some((p) => p.toLowerCase() === fallback.toLowerCase())
        const retried = alreadyWritten ? { ok: true as const } : await writeLink(fallback, mergeDetails(inherited.get(d)))
        if (retried.ok) {
          if (!result.updated.some((p) => p.toLowerCase() === fallback.toLowerCase())) {
            result.updated.push(fallback)
          }
          continue
        }
      }
      result.ok = false
      result.failed.push({ label: root.label, path: target, reason: written.reason })
    }
    summarize(root, updStart, failStart)
  }

  notifyExplorerShortcutUpdate([...result.updated, ...result.removed])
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
 * 设置品牌（appName / iconPath / iconDataUrl 传 null 表示清除对应项）。
 * - iconPath：用户上传的本地 .ico / .png 源文件路径，复制进 userData/branding-icons/
 * - iconDataUrl：系统内置预设图标的 PNG dataURL，与上传通道走同一 ICO/托盘转码链路
 * 返回更新后的完整品牌信息；非法图标（格式/大小/不存在）返回 { error } 原因。
 */
export async function setBranding(patch: {
  appName?: string | null
  iconPath?: string | null
  iconDataUrl?: string | null
  presetId?: string | null
}): Promise<Branding & { error?: string; shortcut?: ShortcutSyncResult }> {
  const current = getBranding()
  const next: Branding = { ...current }

  if (patch.appName !== undefined) {
    const trimmed = patch.appName?.trim() ?? ''
    const nameError = validateAppName(trimmed)
    if (nameError) return { ...next, error: nameError }
    next.appName = trimmed.length > 0 ? trimmed : undefined
  }

  if (patch.iconDataUrl !== undefined) {
    // 内置预设通道：与上传通道互斥，优先处理并清除 presetId 标记
    if (patch.iconDataUrl === null || patch.iconDataUrl === '') {
      next.iconPath = undefined
      next.presetId = undefined
    } else {
      try {
        await saveIconFromPngDataUrl(patch.iconDataUrl)
        next.iconPath = customIconPath()
        next.presetId = typeof patch.presetId === 'string' ? patch.presetId : undefined
      } catch (e) {
        warn('[Branding] preset icon failed:', (e as Error).message)
        return { ...next, error: '预设图标无效（不是有效 PNG）' }
      }
    }
  } else if (patch.iconPath !== undefined) {
    if (patch.iconPath === null || patch.iconPath === '') {
      next.iconPath = undefined
      next.presetId = undefined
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
        next.presetId = undefined
      } catch (e) {
        warn('[Branding] copy icon failed:', (e as Error).message)
        return { ...next, error: '图标文件读取失败（可能不是有效图片）' }
      }
    }
  }

  // 清除自定义图标后删除磁盘副本，保证「干净无残留」
  if (current.iconPath && !next.iconPath) {
    await cleanupCustomIconFiles()
  }

  await writeBranding(next)
  applyBranding(next)

  // 快捷方式同步触发条件：名称变更或图标变更任一发生即重写。
  // - 设置/清除名称：effectiveName 回落构建期品牌名，updateShortcuts 全量枚举并清理旧名入口
  // - 仅改图标（含首次设置/更换/清除/切换预设）：图标是 .lnk 的一部分，必须重写
  const effectiveName = getEffectiveAppName()
  const iconChanged = next.iconPath !== current.iconPath
  let shortcut: ShortcutSyncResult | undefined
  if (patch.appName !== undefined || iconChanged) {
    shortcut = await updateShortcuts(effectiveName, next.iconPath)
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
  await updateShortcuts(getEffectiveAppName(), next.iconPath)
  log('[Branding] legacy PNG icon migrated to unified .ico')
}

/** 清除全部自定义（名称与图标回落默认），并恢复默认快捷方式名称与图标 */
export async function resetBranding(): Promise<Branding & { shortcut?: ShortcutSyncResult }> {
  const next: Branding = {}
  await cleanupCustomIconFiles()
  await writeBranding(next)
  applyBranding(next)
  // 无条件同步：即使只自定义过图标未改名，也要把快捷方式图标恢复为安装器默认
  const shortcut = await updateShortcuts(getDefaultAppName(), undefined)
  return { ...next, shortcut }
}

/** 仅恢复默认应用名称（保留自定义图标），并同步快捷方式名称 */
export async function resetBrandingName(): Promise<Branding & { shortcut?: ShortcutSyncResult }> {
  const current = getBranding()
  const next: Branding = { ...current, appName: undefined }
  await writeBranding(next)
  applyBranding(next)
  const shortcut = await updateShortcuts(getDefaultAppName(), next.iconPath)
  return { ...next, shortcut }
}

/** 仅恢复默认图标（保留自定义名称），清理自定义图标文件并同步快捷方式图标 */
export async function resetBrandingIcon(): Promise<Branding & { shortcut?: ShortcutSyncResult }> {
  const current = getBranding()
  const next: Branding = { ...current, iconPath: undefined, presetId: undefined }
  await cleanupCustomIconFiles()
  await writeBranding(next)
  applyBranding(next)
  const shortcut = await updateShortcuts(getEffectiveAppName(), undefined)
  return { ...next, shortcut }
}

/**
 * 手动重建桌面 / 开始菜单 / 任务栏固定入口。
 *
 * 用于「保存品牌后入口消失」或用户主动要求刷新入口的场景：按当前生效品牌名与图标
 * 重新枚举、清理旧名入口并补写新入口，返回逐项目标结果供 UI 如实展示。
 */
export async function rebuildShortcuts(): Promise<ShortcutSyncResult> {
  const branding = getBranding()
  return updateShortcuts(getEffectiveAppName(), branding.iconPath)
}
