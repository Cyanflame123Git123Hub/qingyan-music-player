/**
 * 主进程 IPC 处理
 *
 * 集中注册所有 ipcMain 处理器：窗口控制、迷你窗口、文件系统（含路径白名单校验）、
 * 歌词读取、托盘状态与主进程广播。
 */

import { ipcMain, dialog, BrowserWindow, app, shell, session } from 'electron'
import { existsSync, promises as fsPromises } from 'fs'
import { join, extname, dirname, relative, isAbsolute, basename, resolve } from 'path'
import type { FileStatEntry } from '../renderer/types/api'
import { authorizeDir, authorizeDirForSession, isPathInAllowedRoot, isPathInAllowedRootAsync } from './path-auth'
import { scanAudioFiles } from './scanAudio'
import type { ScanAudioResult, ScanCancelSignal } from './scanAudio'
import { checkMusicRootPath, type MusicRootCheck } from '../shared/scanPolicy'
import { findActualCasePath } from './case-insensitive-path'
import { getTrayIconPath, warn, err, getBuildVersion, safeSend } from './runtime'
import { state } from './state'
import { resizeMiniWindow, broadcastMiniWindowState, toggleMiniWindow, ensureMiniWindowVisible, hideMiniWindow, syncMiniWithPlayback, applyMiniAlwaysOnTop, MINI_WIN_HEIGHT_COLLAPSED, showDesktopBackgroundWindow, hideDesktopBackgroundWindow, setWindowLayoutMode } from './windows'
import { isLayoutMode, type LayoutMode } from '../shared/layoutMode'
import { getLaunchPrefs, setLaunchPrefs } from './launch-prefs'
import { isExternalLaunch } from './open-files'
import { rebuildTrayMenu } from './tray'
import { decodeLyricBuffer } from './lyrics/textDecode'
import { syncPowerDeviceFingerprint } from './power-monitor'
import { refreshFsWatcher, restartFsWatcher, notifyScanFinished } from './fs-watcher'
import { clearRegenerableCacheFiles } from './cache-cleaner'
import { startInspection } from './inspection'
import { getRealtimeConfig, setRealtimeConfig } from './realtime-config'
import { checkForUpdate } from './update-check'
import { fetchReleaseMetadata } from './release-metadata'
import { downloadCoverArt, fetchCoverPreviewDataUrl, saveFetchedLyric } from './release-media'
import { extractEmbeddedCoverToCache, removeEmbeddedCoverCache } from './embedded-cover'
import { FLAC_BLOCK_STREAMINFO, FLAC_BLOCK_VORBIS_COMMENT } from '../shared/flac-metadata'
import { isAudioFile } from '../shared/audio-formats'
import { getAutoUpdateState, checkForAutoUpdate, downloadAutoUpdate, installAutoUpdate } from './auto-update'
import { getBranding, getCustomTrayIcon, setBranding, resetBranding, resetBrandingName, resetBrandingIcon, rebuildShortcuts, getEffectiveAppName } from './branding'
import { getMpvManager } from './mpv/MpvManager'
import { probeDurationsWithMpv } from './mpv/duration-probe'
import { MpvDurationCache } from './mpv/duration-cache'
import { extractAudioSegmentWithMpv } from './mpv/audio-extract'
import { expandCueFiles } from './cue-library'
import type { CueExpansion } from '../shared/cue'
import type { MpvAudioOutputOptions } from './mpv/MpvController'
import {
  emptyIndex,
  addToSong,
  removeFromSong,
  setPrimary,
  reorderSong,
  cascadeRemoveSongs,
  pruneMissingFiles,
  resolveSongCovers,
  dedicatedFileName,
  findReferencingSongs,
  isIndexShape,
  linkExistingToSong,
  type CoverAssociationsIndex,
} from './cover-associations'

/**
 * 多格式封面白名单：浏览器/Chromium 可解码的位图扩展名。
 * 明确拒绝 .svg（可携带脚本，不给内容注入留面）与 .tiff 等无法渲染的格式。
 * 与渲染层 SongDetailPanel 文件选择器 filters 保持同一集合。
 */
const COVER_IMAGE_EXTS = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.avif']
/** 歌曲附件白名单（版权证书 / 签约合同文件）：图片 + PDF。存到 userData/attachments/{songId}/，
 * 与封面目录解耦（附件可非图片，封面必须可解码位图）；大小上限同封面 20MB。 */
const SONG_ATTACHMENT_EXTS = ['.jpg', '.jpeg', '.png', '.webp', '.pdf']
/** 单张封面大小上限（20MB）：封面仅作显示用，防止超大原图灌满缓存目录 */
const COVER_MAX_BYTES = 20 * 1024 * 1024

interface SaveAttachmentOptions {
  songId: string
  filePath: string
  fileName?: string
}

/**
 * 歌曲附件保存公共实现（版权证书 / 签约合同 / 侵权取证附件共用）。
 * 源文件须在已授权目录内、扩展名限 SONG_ATTACHMENT_EXTS（图片 + PDF）、普通文件且 ≤ 20MB；
 * 复制到 userData/attachments/{songId}/[subDir]/{fileName}，返回绝对路径。
 * 任一校验失败返回 null（校验前置，不产生磁盘副作用）。
 */
async function saveSongAttachmentImpl(options: SaveAttachmentOptions, subDir?: string): Promise<string | null> {
  if (!options?.songId || !options?.filePath) return null
  if (!isPathInAllowedRoot(options.filePath)) return null
  try {
    const ext = extname(options.filePath).toLowerCase()
    if (!SONG_ATTACHMENT_EXTS.includes(ext)) return null
    // songId 只允许 [A-Za-z0-9_-]（真实 id 均由 generateId / generateSafeId 生成）；
    // 含路径分隔符 / 点号等异常字符直接拒绝，不做「清洗后改名写盘」避免落点与调用方 id 不一致
    const safeSongId = options.songId
    if (!/^[A-Za-z0-9_-]+$/.test(safeSongId)) return null
    const rawBase = options.fileName?.trim() || basename(options.filePath)
    // 非法字符清洗 + 限长（与 cover:rename 同口径）
    const safeBase = rawBase.replace(/[/\\:*?"<>|]/g, '').trim().slice(0, 120)
    if (!safeBase) return null
    const attRoot = join(app.getPath('userData'), 'attachments', safeSongId)
    const attDir = subDir ? join(attRoot, subDir) : attRoot
    const dest = join(attDir, safeBase)
    // 相对路径包含性校验：确保最终写入位置始终位于目标目录内
    const relToAtt = relative(attDir, dest)
    if (relToAtt === '' || relToAtt.startsWith('..') || isAbsolute(relToAtt)) return null
    const st = await fsPromises.stat(options.filePath)
    if (!st.isFile() || st.size > COVER_MAX_BYTES) return null
    await fsPromises.mkdir(attDir, { recursive: true })
    await fsPromises.copyFile(options.filePath, dest)
    return dest
  } catch {
    return null
  }
}

/**
 * 校验并返回 attachments 目录内合法附件文件的真实路径；不合法返回 null。
 * 约束：位于 userData/attachments 内（realpath 包含校验，防符号链接逃逸）、
 * 扩展名在 SONG_ATTACHMENT_EXTS 白名单、且为普通文件。供 attachment:open / attachment:remove-file 共用。
 */
async function resolveAttachmentFile(input: unknown): Promise<string | null> {
  if (typeof input !== 'string' || input.length === 0) return null
  try {
    const root = await fsPromises.realpath(join(app.getPath('userData'), 'attachments'))
    const real = await fsPromises.realpath(input)
    const rel = relative(root, real)
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return null
    if (!SONG_ATTACHMENT_EXTS.includes(extname(real).toLowerCase())) return null
    const st = await fsPromises.stat(real)
    if (!st.isFile()) return null
    return real
  } catch {
    return null
  }
}

/**
 * 目录授权一次性令牌：仅允许授权“主窗口刚通过系统目录对话框选择”的目录。
 * key = 主窗口 webContents.id；消费即删除；超时失效。
 */
const DIRECTORY_GRANT_TTL_MS = 10 * 60 * 1000
const pendingDirectoryGrants = new Map<number, { path: string; expiresAt: number }>()

/** 仅主窗口主 frame 可触发目录选择/授权（迷你窗口、桌面背景窗口不提供该能力） */
function isTrustedMainFrameSender(event: {
  sender?: { id?: unknown; mainFrame?: unknown }
  senderFrame?: unknown
}): boolean {
  const sender = event?.sender
  if (!sender || typeof sender.id !== 'number') return false
  if (event.senderFrame && sender.mainFrame && event.senderFrame !== sender.mainFrame) return false
  const main = state.mainWindow
  if (!main || !main.webContents) return false
  if (typeof main.isDestroyed === 'function' && main.isDestroyed()) return false
  return sender === main.webContents
}

/** 受信任的应用内窗口（主窗口或迷你播放器），用于三态布局切换等双窗口共享命令 */
function isTrustedAppFrameSender(event: {
  sender?: { id?: unknown; mainFrame?: unknown }
  senderFrame?: unknown
}): boolean {
  if (isTrustedMainFrameSender(event)) return true
  const mini = state.miniWindow
  return !!mini && !mini.isDestroyed() && event?.sender === mini.webContents
}

/** 授权路径比较用归一化（Windows 大小写不敏感） */
function normalizeGrantPath(p: string): string {
  const resolved = resolve(p)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/**
 * 目录能否作为音乐库根：策略层纯路径判定 + 主进程叠加现实性检查。
 * 不能扫描的目录（系统目录 / 整个磁盘 / 不存在 / 不可读）一律不允许加入，
 * 否则会带来整盘遍历、权限报错与大量无意义扫描。
 */
async function checkDirScannable(dirPath: string): Promise<MusicRootCheck> {
  const policy = checkMusicRootPath(dirPath)
  if (!policy.ok) return policy
  try {
    const stat = await fsPromises.stat(dirPath)
    if (!stat.isDirectory()) return { ok: false, reason: '所选路径不是文件夹' }
    // 能打开目录句柄才算可扫描（权限不足 / 网络盘断连会在这里抛出）。
    // 用异步 opendir 只验证「可列举」而非 readdirSync 枚举全部直接子项：
    // 同步 IO 会阻塞主进程消息泵（网络盘 / 大目录时整个应用窗口无响应），
    // 而枚举大目录对「能否添加」毫无必要。
    const handle = await fsPromises.opendir(dirPath)
    await handle.close()
  } catch (e) {
    const code = (e as NodeJS.ErrnoException | undefined)?.code
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { ok: false, reason: '目录不存在或已被移除' }
    }
    return { ok: false, reason: '目录无法读取（权限不足或设备未就绪）' }
  }
  return { ok: true }
}

export function registerIPCHandlers(onRendererReady?: () => void): void {
  pendingDirectoryGrants.clear()
  // 渲染层监听注册完成后主动报到：比 did-finish-load 更可靠，
  // 避免冷启动文件关联在 React useEffect 挂载前投递而被丢弃
  ipcMain.on('app:renderer-ready', () => {
    onRendererReady?.()
    // R10：渲染层报到时补发快捷键注册结果（与拉取式双保险，避免早期广播丢失）
    safeSend(state.mainWindow?.webContents, 'shortcut:register-results', state.shortcutRegisterResults)
  })
  // R10：设置页挂载时主动拉取（不依赖一次性广播时序）
  ipcMain.handle('shortcut:get-register-results', () => state.shortcutRegisterResults)
  // R13：标题栏挂载时拉取真实最大化态（与 window:maximized-change 广播互补）
  ipcMain.handle('window:get-maximized', () => {
    const main = state.mainWindow
    return !!main && !main.isDestroyed() && main.isMaximized()
  })
  // 窗口控制
  ipcMain.on('window:minimize', () => state.mainWindow?.minimize())
  ipcMain.on('window:maximize', () => {
    if (state.mainWindow) {
      if (state.mainWindow.isMaximized()) state.mainWindow.unmaximize()
      else state.mainWindow.maximize()
    }
  })
  // 关闭主窗口 = 隐藏到后台（不销毁渲染进程），音频服务随渲染进程继续播放。
  // 完整退出请走托盘「退出」或系统关机；隐藏后托盘图标常驻，单击托盘或「显示主窗口」可恢复。
  ipcMain.on('window:close', () => state.mainWindow?.hide())

  // 应用信息：版本号单一真源。主进程 app.getVersion() 读 electron-builder 打包时
  // 写入 package.json 的 version（本地运行 = 当前 package.json）；渲染层「关于」区
  // 等展示点统一经此通道获取，避免把版本号硬编码进 UI（发新版会漏改）。
  ipcMain.handle('app:get-info', () => ({
    version: getBuildVersion(),
    // 自定义品牌名优先（安装后设置里可改），未自定义回落打包名
    name: getEffectiveAppName(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    runtimeVersion: (() => { try { return app.getVersion() } catch { return '' } })(),
  }))

  // 手动检查更新：仅用户点击时查询 GitHub 最新正式版，只读比较版本；
  // 不下载、不安装、不做后台轮询。网络异常在 checkForUpdate 内归一为 error 结果。
  ipcMain.handle('app:check-update', () => checkForUpdate(getBuildVersion()))

  /**
   * 静默检查一次（仅由渲染层「更新提醒」开启时经 preload.checkSilentUpdate 触发；
   * 关闭时不调用、不联网）：
   * 自动更新启用时走更新源检查（结果经状态推送，AutoUpdateBanner 消费），
   * 未启用时 GitHub 只读查询一次，仅「发现新版本」才推送给渲染层（UpdateReminderBanner
   * 顶栏横幅消费，不下载不安装；手动「检查更新」仍走 app:check-update）。
   * 防重复：同一版本/状态不重复推送（updateNotice / 自动更新状态机各自的去重逻辑）。
   */
  ipcMain.handle('app:check-update-silent', async () => {
    const autoState = getAutoUpdateState()
    if (autoState.status !== 'disabled') {
      // 自动更新启用：重入保护（checking/downloading/downloaded）由状态机保证
      return checkForAutoUpdate()
    }
    const result = await checkForUpdate(getBuildVersion())
    if (result.status === 'update-available') {
      safeSend(state.mainWindow?.webContents, 'app:update-check-result', result)
    }
    return result
  })

  // ===== 自动更新（默认关闭：启用条件见 auto-update.ts）=====
  // 未启用时均为无副作用空操作：状态查询返回 disabled，检查/下载/安装不改任何状态
  ipcMain.handle('app:update-status', () => getAutoUpdateState())
  ipcMain.handle('app:update-check', () => checkForAutoUpdate())
  ipcMain.handle('app:update-download', () => downloadAutoUpdate())
  ipcMain.handle('app:update-install', () => installAutoUpdate())

  // ===== 品牌自定义（安装后）：名称 / 图标 / 快捷方式 =====
  ipcMain.handle('branding:get', () => getBranding())
  ipcMain.handle('branding:set', (_event, patch: {
    appName?: string | null
    iconPath?: string | null
    iconDataUrl?: string | null
    presetId?: string | null
  }) => setBranding(patch ?? {}))
  ipcMain.handle('branding:reset', () => resetBranding())
  ipcMain.handle('branding:reset-name', () => resetBrandingName())
  ipcMain.handle('branding:reset-icon', () => resetBrandingIcon())
  // 手动重建入口：删除旧名快捷方式并补写当前品牌名/图标的新入口（桌面 / 开始菜单 / 任务栏固定）
  ipcMain.handle('branding:rebuild-shortcuts', () => rebuildShortcuts())

  // 发行信息手动获取：仅用户点击「获取发行信息」时调用，不随扫描 / 启动自动联网
  ipcMain.handle('song:fetch-release-metadata', async (_event, query: {
    url?: unknown
    title?: unknown
    artist?: unknown
    album?: unknown
    duration?: unknown
  }) => {
    const suggestion = await fetchReleaseMetadata({
      url: typeof query?.url === 'string' ? query.url : undefined,
      title: typeof query?.title === 'string' ? query.title : '',
      artist: typeof query?.artist === 'string' ? query.artist : '',
      album: typeof query?.album === 'string' ? query.album : undefined,
      duration: typeof query?.duration === 'number' && Number.isFinite(query.duration) ? query.duration : undefined,
    }, { appVersion: getBuildVersion() })
    // 预览走 data URL：渲染层 CSP img-src 不放行远程 https，且未确认前不落盘
    if (suggestion.coverUrl) {
      suggestion.coverPreview = await fetchCoverPreviewDataUrl(suggestion.coverUrl, {
        userAgent: `QingyanMusicPlayer/${getBuildVersion()} ( https://github.com/Cyanflame123Git123Hub/qingyan-music-player )`,
      }) ?? undefined
    }
    return suggestion
  })

  // 封面落盘：仅允许 Cover Art Archive 白名单 URL，下载到 covers 目录后复用已有关联流程
  ipcMain.handle('cover:download-from-url', (_event, url: unknown, songId: unknown) =>
    typeof url === 'string' && typeof songId === 'string'
      ? downloadCoverArt(url, songId, { userAgent: `QingyanMusicPlayer/${getBuildVersion()} ( https://github.com/Cyanflame123Git123Hub/qingyan-music-player )` })
      : null)

  // 建议歌词落盘：写歌曲同目录 .lrc，已有文件跳过不覆盖
  ipcMain.handle('lyric:save-fetched', (_event, songPath: unknown, text: unknown) =>
    typeof songPath === 'string' && typeof text === 'string'
      ? saveFetchedLyric(songPath, text)
      : null)

  // ===== 外链跳转（发行平台链接等）：仅放行 http/https，经 shell.openExternal 用系统浏览器打开 =====
  ipcMain.handle('shell:open-external', (_event, url: unknown) => {
    if (typeof url !== 'string') return false
    let parsed: URL
    try { parsed = new URL(url) } catch { return false }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    void shell.openExternal(parsed.toString()).catch((e) => warn('[Main] shell.openExternal failed:', e))
    return true
  })
  // ===== 设为默认音频播放器：仅 Windows 打开系统默认应用设置，不接受渲染层传参 =====
  ipcMain.handle('shell:open-default-apps', () => {
    if (process.platform !== 'win32') return false
    void shell.openExternal('ms-settings:defaultapps').catch((e) => warn('[Main] shell.openExternal failed:', e))
    return true
  })
  // 在系统文件管理器中打开授权曲库文件夹（音乐库设置「打开目录」）：
  // 与 show-item-in-folder 同口径只放行授权目录内、确实存在的目录
  ipcMain.handle('shell:open-folder', async (_event, dirPath: unknown) => {
    if (typeof dirPath !== 'string' || !dirPath) return false
    if (!isPathInAllowedRoot(dirPath)) return false
    try {
      const stat = await fsPromises.stat(dirPath)
      if (!stat.isDirectory()) return false
    } catch {
      return false
    }
    // shell.openPath 成功返回空字符串，失败返回错误描述
    const failure = await shell.openPath(dirPath)
    return failure === ''
  })
  // 启动上下文：渲染层首帧询问是否由外部文件唤起（是则跳过欢迎页）
  ipcMain.handle('app:launch-context', () => ({ externalFiles: isExternalLaunch() }))
  // 在系统文件管理器中定位文件（歌曲右键菜单「打开文件所在位置」）：
  // 仅放行授权曲库目录内的文件，避免渲染层借它探测任意路径是否存在
  ipcMain.handle('shell:show-item-in-folder', (_event, filePath: unknown) => {
    if (typeof filePath !== 'string' || !filePath) return false
    if (!isPathInAllowedRoot(filePath) || !existsSync(filePath)) return false
    shell.showItemInFolder(filePath)
    return true
  })
  // 启动偏好：主进程为真相源（冷启动首帧可读），设置页经此同步
  ipcMain.handle('launch-prefs:get', () => getLaunchPrefs())
  ipcMain.handle('launch-prefs:set', (event, patch: unknown) => {
    if (!isTrustedMainFrameSender(event)) return getLaunchPrefs()
    const applied = setLaunchPrefs(patch)
    applyMiniAlwaysOnTop()
    return applied
  })
  // 三态布局统一切换（主窗与迷你窗共用）：主进程编排窗口显隐并广播 layout:state
  ipcMain.handle('layout:set-mode', (event, mode: unknown): LayoutMode | null => {
    if (!isTrustedAppFrameSender(event) || !isLayoutMode(mode)) return null
    setWindowLayoutMode(mode)
    return mode
  })
  // 迷你窗口控制
  ipcMain.on('mini-window:toggle', () => toggleMiniWindow())
  ipcMain.on('mini-window:ensure-visible', (event) => {
    if (!isTrustedMainFrameSender(event)) return
    ensureMiniWindowVisible()
  })
  ipcMain.on('mini-window:close', () => hideMiniWindow())
  // 权威查询：渲染层启动/失步时主动问询迷你窗口真实可见状态（幂等纠正的入口）
  ipcMain.handle('mini-window:query-visible', () => {
    return !!state.miniWindow && !state.miniWindow.isDestroyed() && state.miniWindow.isVisible()
  })
  // 展开/收起迷你窗口（窗口随内容高度变化，避免展开态被裁剪）
  ipcMain.on('mini-window:set-expanded', (_event, expanded: boolean) => resizeMiniWindow(!!expanded))
  // 获取迷你窗口当前位置
  ipcMain.handle('mini-window:get-position', () => {
    if (!state.miniWindow) return { x: 0, y: 0 }
    const [x, y] = state.miniWindow.getPosition()
    return { x: Math.round(x), y: Math.round(y) }
  })

  // ===== 桌面背景窗口（透明、无边框、非置顶；作为壁纸层渲染频谱动画）=====
  // 启用/关闭：主进程为窗口可见状态真相源，渲染层通过 set-enabled 切换
  ipcMain.on('desktop-background:set-enabled', (_event, enabled: boolean) => {
    if (enabled) showDesktopBackgroundWindow()
    else hideDesktopBackgroundWindow()
  })
  // 查询权威状态（渲染层启动/失步时主动纠正镜像）
  ipcMain.handle('desktop-background:query-enabled', () => {
    return state.desktopBackground.enabled
  })
  // 保存迷你窗口位置偏好（debounce，避免高频磁盘写入）
  let _savePosTimer: ReturnType<typeof setTimeout> | null = null
  let _pendingPos: { x: number; y: number } | null = null
  ipcMain.handle('mini-window:save-position', async (_event, pos: { x: number; y: number }) => {
    // 归一化 y：窗口高度随展开态变化（150/96），而重启时按收起态高度重建，
    // 若直接存展开态顶边会导致底边下移 54px。统一换算为「收起态等价顶边」再持久化。
    const bounds = state.miniWindow?.getBounds()
    _pendingPos = bounds
      ? { x: pos.x, y: Math.round(bounds.y + bounds.height - MINI_WIN_HEIGHT_COLLAPSED) }
      : pos
    // 合并连续调用，50ms 内只写一次
    if (_savePosTimer) clearTimeout(_savePosTimer)
    _savePosTimer = setTimeout(async () => {
      _savePosTimer = null
      if (!_pendingPos) return
      try {
        // P3-4：使用顶部静态 import 的 app/fsPromises/join，避免动态 await import
        const prefFile = join(app.getPath('userData'), 'mini-pos.json')
        await fsPromises.writeFile(prefFile, JSON.stringify(_pendingPos), 'utf-8')
        _pendingPos = null
      } catch { /* ignore */ }
    }, 50)
    return true
  })

  // 文件系统（安全路径校验）
  ipcMain.handle('fs:open-directory', async (event, defaultPath?: string) => {
    if (!isTrustedMainFrameSender(event)) return null
    const result = await dialog.showOpenDialog(state.mainWindow!, {
      properties: ['openDirectory'],
      defaultPath,
    })
    if (result.canceled || !result.filePaths[0]) return null
    // C3：仅返回目录路径，不自动持久化授权；但由主进程登记一次性授权令牌，
    // 绑定当前主窗口（sender）与系统对话框返回的路径，供用户确认后消费。
    // 这样 Renderer 无法凭空授权任意路径，只能确认刚由系统对话框选中的目录。
    const senderId = event.sender!.id
    const now = Date.now()
    for (const [id, grant] of pendingDirectoryGrants) {
      if (grant.expiresAt <= now) pendingDirectoryGrants.delete(id)
    }
    pendingDirectoryGrants.set(senderId, {
      path: result.filePaths[0],
      expiresAt: now + DIRECTORY_GRANT_TTL_MS,
    })
    return result.filePaths[0]
  })

  // 拖入目录（用户从系统文件管理器拖到「音乐文件夹」区）：与系统对话框同权的 C3 预检 + 令牌签发。
  // 路径由 preload webUtils.getPathForFile 提取，但渲染层传来的字符串仍按不可信输入处理：
  // checkDirScannable 拦截非文件夹 / 系统目录 / 整个磁盘 / 不存在 / 不可读；通过后登记一次性
  // 授权令牌，仍需用户点击「确认授权」消费（fs:authorize-directory）——拖入本身不授权。
  ipcMain.handle('fs:prepare-dropped-directory', async (event, dirPath: unknown) => {
    if (!isTrustedMainFrameSender(event)) return { ok: false, reason: '不允许的操作' }
    if (typeof dirPath !== 'string' || !dirPath) return { ok: false, reason: '未识别到拖入的文件夹' }
    const check = await checkDirScannable(dirPath)
    if (!check.ok) return { ok: false, reason: check.reason ?? '该文件夹不能添加为音乐库' }
    const senderId = event.sender!.id
    const now = Date.now()
    for (const [id, grant] of pendingDirectoryGrants) {
      if (grant.expiresAt <= now) pendingDirectoryGrants.delete(id)
    }
    pendingDirectoryGrants.set(senderId, {
      path: dirPath,
      expiresAt: now + DIRECTORY_GRANT_TTL_MS,
    })
    return { ok: true }
  })

  // 拖入音频文件（拖到「音乐文件夹」区但拖的是文件）：只做**会话级**授权，不写白名单。
  // 与系统「打开文件」对话框（fs:open-files）完全同权：用户意图是「导入这个文件」，
  // 不应把其所在目录（可能是桌面 / 下载目录）永久写进 allowed-roots.json。
  // 拖入路径由 preload getPathForFile 提取，仍按不可信输入逐项校验：
  // 仅接受绝对路径 + 音频扩展名白名单 + 真实存在的普通文件，通过后才对其所在目录做
  // authorizeDirForSession（读标签 / 封面 / 播放的白名单校验依赖它）。
  ipcMain.handle('fs:prepare-dropped-audio-files', async (event, paths: unknown) => {
    const empty = { ok: [] as string[], rejected: [] as Array<{ path: string; reason: string }> }
    if (!isTrustedMainFrameSender(event)) return empty
    if (!Array.isArray(paths)) return empty
    const ok: string[] = []
    const rejected: Array<{ path: string; reason: string }> = []
    for (const raw of paths.slice(0, 500)) {
      if (typeof raw !== 'string' || !raw || !isAbsolute(raw)) {
        rejected.push({ path: String(raw), reason: '路径无效' })
        continue
      }
      if (!isAudioFile(raw)) {
        rejected.push({ path: raw, reason: '不是支持的音频格式' })
        continue
      }
      try {
        const st = await fsPromises.stat(raw)
        if (!st.isFile()) {
          rejected.push({ path: raw, reason: '不是文件' })
          continue
        }
      } catch {
        rejected.push({ path: raw, reason: '文件不存在或不可读' })
        continue
      }
      authorizeDirForSession(dirname(raw))
      ok.push(raw)
    }
    return { ok, rejected }
  })

  // C3：用户确认后消费一次性授权令牌（持久化授权路径必须与系统对话框返回值一致）
  ipcMain.handle('fs:authorize-directory', async (event, dirPath: string) => {
    if (!dirPath || typeof dirPath !== 'string') return false
    if (!isTrustedMainFrameSender(event)) return false
    const senderId = event.sender!.id
    const grant = pendingDirectoryGrants.get(senderId)
    // 一次性：无论匹配成功与否都消费掉当前令牌，避免试探重放
    pendingDirectoryGrants.delete(senderId)
    if (!grant || grant.expiresAt <= Date.now()) return false
    if (normalizeGrantPath(grant.path) !== normalizeGrantPath(dirPath)) return false
    // 不能扫描的目录不允许进入音乐库（系统目录 / 整个磁盘 / 不存在 / 不可读）
    if (!(await checkDirScannable(grant.path)).ok) return false
    // 以主进程保存的对话框路径为准（不信任 Renderer 传入的字符串）
    authorizeDir(grant.path)
    // 新增持久授权目录：增量纳入 chokidar 监控（不整库重建，新根等扫描结束再 watch）
    refreshFsWatcher()
    return true
  })

  // 渲染进程未捕获错误 / 未处理 Promise 拒绝上报：生产环境没有 DevTools，
  // 落盘是按天日志（main-YYYY-MM-DD.log）的唯一来源。只接受有限长度的字符串，
  // 避免渲染进程用超大载荷把日志撑爆。
  ipcMain.on('app:report-renderer-error', (_event, message: unknown) => {
    if (typeof message !== 'string' || !message) return
    err(`[Renderer] ${message.slice(0, 4000)}`)
  })

  // 添加文件夹前的可扫描性预检：让 UI 直接给出「为什么不能加」的原因
  // （系统目录 / 整个磁盘 / 不存在 / 不可读），而不是选完才在授权阶段失败
  ipcMain.handle('fs:validate-music-root', async (event, dirPath: unknown) => {
    if (!isTrustedMainFrameSender(event)) return { ok: false, reason: '不允许的操作' }
    if (typeof dirPath !== 'string' || !dirPath) return { ok: false, reason: '未选择文件夹' }
    return checkDirScannable(dirPath)
  })

  // chokidar 监控由主进程入口在首帧后空闲调度启动（scheduleFsWatcherStart），
  // 避免 IPC 注册阶段同步递归遍历授权目录拖慢启动；用户主动添加目录时
  // refreshFsWatcher 仍可立即启动监控。

  // 启动数据一致性定时巡检（D6）：注册 inspect:result 处理器 + 30min 周期触发
  startInspection()

  // ===== 数据治理：实时采集参数下发 =====
  // 渲染侧设置面板保存后调用。主进程对载荷再次夹紧（信任边界），
  // 仅在影响 watcher 构建的字段变化时重建 chokidar，避免滑条拖动导致频繁重启。
  ipcMain.handle('data:configure-realtime', (_event, patch: unknown) => {
    const before = getRealtimeConfig()
    const applied = setRealtimeConfig(patch)
    const needsRestart =
      before.enabled !== applied.enabled ||
      before.stabilityThresholdMs !== applied.stabilityThresholdMs ||
      before.pollIntervalMs !== applied.pollIntervalMs
    if (needsRestart) restartFsWatcher()
    return applied
  })

  ipcMain.handle('fs:open-files', async (event, defaultPath?: string, filtersRaw?: Record<string, string[]>) => {
    if (!isTrustedMainFrameSender(event)) return []
    // 扩展名归一化：Electron 对话框 filters.extensions 要求「不带前导点」（内部拼成 *.ext）。
    // 渲染层历史上对封面选择器传过 '.jpg' 这类带点形式，Windows 下会拼成畸形过滤串 *..jpg，
    // 导致「图片」过滤器匹配不到任何文件——「封面能显示但不能上传」的根因。统一在此剥点，
    // 使所有调用方（歌词 lrc/txt、封面图片等）从此免疫带点写法；并去重、去空、仅保留非空项。
    const normalizeExtensions = (extensions: unknown): string[] => {
      const arr = Array.isArray(extensions) ? extensions : []
      const seen = new Set<string>()
      const out: string[] = []
      for (const raw of arr) {
        const ext = String(raw).trim().replace(/^\./, '')
        if (ext.length === 0 || seen.has(ext.toLowerCase())) continue
        seen.add(ext.toLowerCase())
        out.push(ext)
      }
      return out
    }
    const filters = filtersRaw
      ? Object.entries(filtersRaw).map(([name, extensions]) => ({ name, extensions: normalizeExtensions(extensions) }))
      : undefined
    const result = await dialog.showOpenDialog(state.mainWindow!, {
      properties: ['openFile', 'multiSelections'],
      defaultPath,
      filters,
    })
    if (result.canceled) return []
    // 仅本次会话授权其所在目录：本通道目前只用于「选一张封面图片」，
    // 若持久化，用户的下载目录/桌面就会被永久写进白名单（之后重启仍可被读取任意文件）。
    // 而源图在选定后即被复制进 covers 目录，下次启动无需再读原目录。
    for (const p of result.filePaths) authorizeDirForSession(dirname(p))
    return result.filePaths
  })

  // 读取歌词文件（限制路径在已知音乐库目录内）
  ipcMain.handle('lyric:read', async (_event, filePath: string) => {
    if (!filePath || typeof filePath !== 'string') return null
    if (!isPathInAllowedRoot(filePath)) return null
    try {
      // 使用异步读取：readFileSync 会阻塞主进程事件循环（歌词位于网络盘/慢盘时尤其明显）。
      // M2：读原始字节后做编码嗅探（UTF-8 BOM / UTF-16LE/BE / GBK），非 UTF-8 歌词不再乱码
      const buf = await fsPromises.readFile(filePath)
      return decodeLyricBuffer(buf)
    } catch {
      return null
    }
  })

  // 写入歌词文件（编辑保存 / 手动关联后落盘）。
  // 与 lyric:read 同口径：路径必须位于已授权根目录内（防越权写任意文件），
  // 且文本大小受上限保护（歌词是纯文本，正常几十 KB，超 512KB 视为异常载荷直接拒绝）。
  // 返回 true 表示写盘成功；越权 / 非法载荷 / 写失败均返回 false（渲染侧据此提示）。
  const LYRIC_WRITE_MAX_BYTES = 512 * 1024
  ipcMain.handle('lyric:write', async (_event, filePath: string, text: string) => {
    if (!filePath || typeof filePath !== 'string' || !isPathInAllowedRoot(filePath)) return false
    if (typeof text !== 'string') return false
    // 归一化换行为 CRLF（Windows 歌词编辑器 / 外部工具兼容性），并按 UTF-8 字节计大小
    const normalized = text.replace(/\r?\n/g, '\r\n')
    if (Buffer.byteLength(normalized, 'utf-8') > LYRIC_WRITE_MAX_BYTES) return false
    try {
      await fsPromises.writeFile(filePath, normalized, 'utf-8')
      return true
    } catch (e) {
      err(`[Main] lyric:write failed (${filePath}): ${String(e)}`)
      return false
    }
  })

  // 扫描文件夹中的音频文件（遍历实现在 scanAudio.ts，可单测 / 压力测试）
  // 取消扫描：渲染层点「取消」时置位当前窗口的取消信号，遍历在下一个检查点收尾。
  // 信号按 webContents.id 隔离：迷你窗口 / 桌面背景窗口无法取消主窗口的扫描。
  const scanCancelSignals = new Map<number, ScanCancelSignal>()
  ipcMain.on('fs:cancel-scan', (event) => {
    if (!isTrustedMainFrameSender(event)) return
    const signal = scanCancelSignals.get(event.sender.id)
    if (signal) signal.cancelled = true
  })

  ipcMain.handle('fs:scan-audio-files', async (event, folderPath: string) => {
    const empty: ScanAudioResult = {
      files: [], cues: [], dirs: 0, failedDirs: 0, skippedDirs: 0, skippedFiles: 0,
      errors: [], errorsTruncated: false, complete: true, cancelled: false, durationMs: 0,
    }
    if (!folderPath || typeof folderPath !== 'string') return empty
    // S-01: 扫描根目录必须在允许的目录内，防止越权扫描
    if (!isPathInAllowedRoot(folderPath)) return empty
    // 历史遗留的系统目录 / 整个磁盘：策略不允许，直接返回空（不遍历）
    if (!checkMusicRootPath(folderPath).ok) return empty
    const signal: ScanCancelSignal = { cancelled: false }
    scanCancelSignals.set(event.sender.id, signal)
    try {
      const result = await scanAudioFiles(folderPath, {
        // 深层 / 多级目录遍历阶段的可见性：只在结束时返回路径列表会让界面长时间无反馈，
        // 遍历内部节流 200ms 把「已访问目录数 / 已发现音频数 / 当前目录」推给发起扫描的窗口
        onProgress: (payload) => safeSend(event.sender, 'fs:scan-audio-progress', payload),
        signal,
      })
      // 该目录已完成首轮入库：把等待纳入监控的新授权根挂上（避免与扫描重复遍历大目录）
      notifyScanFinished(folderPath)
      // 返回遍历统计（跳过目录 / 忽略的非音频文件 / 是否取消），供 UI 完整展示扫描结果
      return result
    } finally {
      scanCancelSignals.delete(event.sender.id)
    }
  })

  // 批量检查音频文件是否存在（供渲染进程清理"已改名/已删除目录"的残留条目、A3 变更检测）。
  // 渲染进程把候选路径批量传入，主进程逐条 fs.stat 后返回
  // Map<原路径, { exists, missing, error?, mtimeMs, size }>（A3：mtimeMs/size 作为文件指纹）。
  // 路径必须全部位于已授权根目录内（与 scan-audio-files 同口径），防止越权探测文件系统。
  // 关键语义：仅 ENOENT/ENOTDIR 记为 missing=true（可安全清理）；权限、I/O、网络盘断连、
  // 越权等无法判定情况记为 missing=false + error，调用方必须保留条目，禁止当作已删除。
  // 并发：逐条串行 stat 在数万文件的库上要 3s+（实测 5000 个文件串行 310ms / 并发 16 约 85ms），
  // 该阶段恰好在扫描期，串行会显著拉长「扫描中」的等待。
  ipcMain.handle('fs:stat-files', async (_event, paths: string[]) => {
    const result = new Map<string, FileStatEntry>()
    if (!Array.isArray(paths) || paths.length === 0) return result
    const STAT_CONCURRENCY = 16
    let head = 0
    const worker = async (): Promise<void> => {
      while (head < paths.length) {
        const p = paths[head++]
        if (typeof p !== 'string' || !(await isPathInAllowedRootAsync(p))) {
          result.set(p, { exists: false, mtimeMs: 0, size: 0, missing: false, error: 'unauthorized' })
          continue
        }
        try {
          let st: Awaited<ReturnType<typeof fsPromises.stat>>
          let realPath = p
          try {
            st = await fsPromises.stat(p)
          } catch (e) {
            const code = (e as NodeJS.ErrnoException | undefined)?.code
            if (code !== 'ENOENT' && code !== 'ENOTDIR') throw e
            // 大小写不敏感回退：推断候选（cover.jpg / Song.lrc）在大小写敏感文件系统上
            // 可能与磁盘真实大小写不同，按目录条目匹配后回传真实路径供后续读取使用
            const actual = findActualCasePath(p)
            if (!actual || actual === p) throw e
            st = await fsPromises.stat(actual)
            realPath = actual
          }
          result.set(p, { exists: true, mtimeMs: st.mtimeMs, size: st.size, missing: false, realPath })
        } catch (e) {
          const code = (e as NodeJS.ErrnoException | undefined)?.code
          if (code === 'ENOENT' || code === 'ENOTDIR') {
            result.set(p, { exists: false, mtimeMs: 0, size: 0, missing: true, error: 'not_found' })
          } else {
            warn(`[Main] fs:stat-files 无法判定（保留条目）${p}: ${code || String(e)}`)
            result.set(p, { exists: false, mtimeMs: 0, size: 0, missing: false, error: 'stat_failed' })
          }
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(STAT_CONCURRENCY, paths.length) }, worker))
    return result
  })

  // 音频头部读取上限：ID3v2 标签可能因内嵌封面远超 16KB，统一放宽到 2MB，
  // 与「歌曲详情全量标签分析」（fs:read-audio-tag-regions）共用同一上限。
  const AUDIO_TAG_HEAD_MAX = 2 * 1024 * 1024

  /**
   * 若头部以 ID3v2 开头，返回标签体字节数（syncsafe）；否则返回 0。
   * 仅用于决定 header 读取要扩展多少，不做校验以外的解释。
   */
  const probeId3v2TagSize = (head: Buffer): number => {
    if (head.length < 10) return 0
    if (head[0] !== 0x49 || head[1] !== 0x44 || head[2] !== 0x33) return 0 // "ID3"
    if (head[3] < 2 || head[3] > 4) return 0
    return ((head[6] & 0x7f) << 21) | ((head[7] & 0x7f) << 14) |
      ((head[8] & 0x7f) << 7) | (head[9] & 0x7f)
  }

  /** 头部 10 字节探测：裸 fLaC 或 ID3v2 前缀（v2.2-2.4）都可能是 FLAC */
  const isFlacOrId3Probe = (probe: Buffer): boolean =>
    probe.toString('latin1', 0, 4) === 'fLaC' ||
    (probe.length >= 10 && probe[0] === 0x49 && probe[1] === 0x44 &&
      probe[2] === 0x33 && probe[3] >= 2 && probe[3] <= 4)

  /**
   * FLAC 按 metadata block 头逐块 seek，仅拼装 STREAMINFO / VORBIS_COMMENT（及可选 ID3v2 前缀），
   * 跳过 PADDING / SEEKTABLE / PICTURE 等大块，使排在 16KB 之后或超大 PICTURE 之后的
   * Vorbis 注释仍能被扫描入库；输出保持合法的 "fLaC" + 块序列，复用渲染侧同一解析器。
   */
  const readFlacMetadataHeader = async (
    fd: import('fs').promises.FileHandle,
    fileSize: number,
    probe: Buffer,
  ): Promise<Buffer | null> => {
    const readAt = async (pos: number, len: number): Promise<Buffer> => {
      if (len <= 0 || pos < 0 || pos >= fileSize) return Buffer.alloc(0)
      const safeLen = Math.min(len, fileSize - pos)
      const buf = Buffer.alloc(safeLen)
      const { bytesRead } = await fd.read(buf, 0, safeLen, pos)
      return bytesRead === safeLen ? buf : buf.subarray(0, bytesRead)
    }
    let flacStart = 0
    if (probe.toString('latin1', 0, 4) !== 'fLaC') {
      const id3Size = probeId3v2TagSize(probe)
      const candidate = 10 + id3Size
      // id3Size=0 表示空 ID3v2 标签（10 字节头），其后仍可能是合法 fLaC
      if (candidate < 10 || candidate + 4 > fileSize) return null
      if ((await readAt(candidate, 4)).toString('latin1', 0, 4) !== 'fLaC') return null
      flacStart = candidate
    }
    const parts: Buffer[] = []
    let used = 0
    if (flacStart > 0) {
      const prefix = await readAt(0, Math.min(flacStart, AUDIO_TAG_HEAD_MAX))
      parts.push(prefix)
      used += prefix.length
    }
    if (used + 4 > AUDIO_TAG_HEAD_MAX) return Buffer.concat(parts)
    parts.push(Buffer.from('fLaC', 'latin1'))
    used += 4
    let pos = flacStart + 4
    while (pos + 4 <= fileSize && used + 4 <= AUDIO_TAG_HEAD_MAX) {
      const hdr = await readAt(pos, 4)
      if (hdr.length < 4) break
      const type = hdr[0] & 0x7f
      const last = (hdr[0] & 0x80) !== 0
      const length = (hdr[1] * 0x10000) + (hdr[2] * 0x100) + hdr[3]
      const bodyPos = pos + 4
      if (bodyPos + length > fileSize) break // 截断块，不吞半截数据
      if (type === FLAC_BLOCK_STREAMINFO || type === FLAC_BLOCK_VORBIS_COMMENT) {
        if (used + 4 + length > AUDIO_TAG_HEAD_MAX) break
        const body = await readAt(bodyPos, length)
        if (body.length < length) break
        parts.push(hdr, body)
        used += 4 + body.length
      }
      pos = bodyPos + length
      if (last) break
    }
    return Buffer.concat(parts)
  }

  // 读取音频文件头部字节（ID3v2 / FLAC Vorbis 标签解析用）
  // FLAC 走按块 seek 路径，不受 16KB 请求量与前置大块影响；
  // 其余格式基础读取 N 字节（默认 4KB），但若文件以 ID3v2 开头且标签体更大，
  // 自动扩展到「10 + tagSize」（上限 AUDIO_TAG_HEAD_MAX），避免带封面的 MP3
  // 因标签超过 16KB 被整包截断而丢失标题/歌手/专辑。
  // 路径白名单校验防止越权读取
  ipcMain.handle('fs:read-audio-header', async (_event, filePath: string, bytes: number) => {
    if (!filePath || typeof filePath !== 'string') return null
    if (!isPathInAllowedRoot(filePath)) return null
    const requested = Math.min(Math.max(bytes || 4096, 1024), AUDIO_TAG_HEAD_MAX)
    let fd: import('fs').promises.FileHandle | null = null
    try {
      fd = await fsPromises.open(filePath, 'r')
      const st = await fd.stat()
      if (st.size <= 0) return null
      let readSize = Math.min(requested, st.size)
      // 先读 10 字节探测 ID3v2 标签规模，再决定最终读取长度（至多两次 read）
      const probe = Buffer.alloc(Math.min(10, readSize))
      await fd.read(probe, 0, probe.length, 0)
      // FLAC（含空/非空 ID3v2 前缀）：按块头 seek 提取完整 VORBIS_COMMENT
      if (isFlacOrId3Probe(probe)) {
        const flacBuf = await readFlacMetadataHeader(fd, st.size, probe)
        if (flacBuf) {
          return flacBuf.buffer.slice(flacBuf.byteOffset, flacBuf.byteOffset + flacBuf.byteLength)
        }
      }
      const tagSize = probeId3v2TagSize(probe)
      if (tagSize > 0) {
        readSize = Math.min(Math.max(readSize, 10 + tagSize), AUDIO_TAG_HEAD_MAX, st.size)
      }
      const buf = Buffer.alloc(readSize)
      const { bytesRead } = await fd.read(buf, 0, readSize, 0)
      // 返回 ArrayBuffer（可经 structured clone 序列化），渲染侧再包装为 Uint8Array。
      // 用 byteOffset 切片：小 Buffer 可能来自 Node 的共享内存池，不能从 0 开始切。
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + bytesRead)
    } catch {
      return null
    } finally {
      // 无论成功失败都要关闭文件描述符，避免句柄泄漏
      if (fd) await fd.close()
    }
  })

  // 读取音频文件尾部字节（ID3v1 / APEv2 / 尾部 ID3v2 标签解析用）
  // APE / AIFF / DSF / Matroska 的标签通常在文件尾部，只读头部拿不到
  ipcMain.handle('fs:read-audio-tail', async (_event, filePath: string, bytes: number) => {
    if (!filePath || typeof filePath !== 'string') return null
    if (!isPathInAllowedRoot(filePath)) return null
    const size = Math.min(Math.max(bytes || 2048, 128), 128 * 1024)
    let fd: import('fs').promises.FileHandle | null = null
    try {
      const st = await fsPromises.stat(filePath)
      const length = Math.min(st.size, size)
      if (length <= 0) return null
      fd = await fsPromises.open(filePath, 'r')
      const buf = Buffer.alloc(length)
      // 从 st.size - length 读起：尾部大小固定，与文件总大小无关
      const { bytesRead } = await fd.read(buf, 0, length, st.size - length)
      return buf.buffer.slice(0, bytesRead)
    } catch {
      return null
    } finally {
      if (fd) await fd.close()
    }
  })

  // 歌曲详情「全量标签分析」：分段读取头部 2MB + 尾部 128KB（非整文件加载），
  // 覆盖大 ID3v2 标签、尾部 ID3v1 / APEv2 与 moov 后置的 M4A，同时附带文件 stat。
  // FLAC 头部改按块 seek 拼装（同 fs:read-audio-header 口径）：VORBIS_COMMENT 排在
  // 2MB 之外（大 PADDING / PICTURE 之后）时，裸读头部会拿不到标签，与扫描入库不一致。
  // 路径白名单校验与 read-audio-header 同口径。
  const AUDIO_TAG_TAIL_MAX = 128 * 1024
  ipcMain.handle('fs:read-audio-tag-regions', async (_event, filePath: string) => {
    if (!filePath || typeof filePath !== 'string') return null
    if (!isPathInAllowedRoot(filePath)) return null
    let fd: import('fs').promises.FileHandle | null = null
    try {
      const st = await fsPromises.stat(filePath)
      fd = await fsPromises.open(filePath, 'r')
      let headBuf: Buffer | null = null
      const probe = Buffer.alloc(Math.min(10, st.size))
      if (probe.length > 0) await fd.read(probe, 0, probe.length, 0)
      if (isFlacOrId3Probe(probe)) {
        headBuf = await readFlacMetadataHeader(fd, st.size, probe)
      }
      if (!headBuf) {
        const headSize = Math.min(st.size, AUDIO_TAG_HEAD_MAX)
        headBuf = Buffer.alloc(headSize)
        if (headSize > 0) await fd.read(headBuf, 0, headSize, 0)
      }
      const tailSize = Math.min(Math.max(st.size - headBuf.length, 0), AUDIO_TAG_TAIL_MAX)
      const tailBuf = Buffer.alloc(tailSize)
      if (tailSize > 0) await fd.read(tailBuf, 0, tailSize, st.size - tailSize)
      return {
        head: headBuf.buffer.slice(headBuf.byteOffset, headBuf.byteOffset + headBuf.byteLength),
        tail: tailBuf.buffer.slice(tailBuf.byteOffset, tailBuf.byteOffset + tailBuf.byteLength),
        size: st.size,
        mtimeMs: st.mtimeMs,
      }
    } catch {
      return null
    } finally {
      if (fd) await fd.close()
    }
  })

  // 用随包 mpv 批量探测时长：兜底 <audio> 与纯头部估算都拿不到时长的格式
  // （WMA / APE / DSF / DFF / MKA / ALAC 等 Chromium 无法解码的容器）。
  // 只接受已授权根目录内的路径，并限制单批数量（探测会为每个文件起一个短命 mpv 进程）。
  const MPV_DURATION_PROBE_MAX = 500
  // 时长缓存（path + mtime 键控，持久化到 userData）：命中不再 spawn mpv，
  // CUE 展开共用同一条缓存链路，二次扫描 / 重启后零开销
  let mpvDurationCache: MpvDurationCache | null = null
  const getMpvDurationCache = (): MpvDurationCache => {
    if (!mpvDurationCache) {
      mpvDurationCache = new MpvDurationCache(join(app.getPath('userData'), 'mpv-duration-cache.json'))
    }
    return mpvDurationCache
  }
  const probeDurationsCached = (paths: string[]): Promise<Record<string, number>> =>
    probeDurationsWithMpv(paths, { cache: getMpvDurationCache() })
  ipcMain.handle('audio:probe-mpv-durations', async (_event, paths: string[]) => {
    if (!Array.isArray(paths) || paths.length === 0) return {}
    const allowed = paths
      .filter((p): p is string => typeof p === 'string' && p !== '' && isPathInAllowedRoot(p))
      .slice(0, MPV_DURATION_PROBE_MAX)
    if (allowed.length === 0) return {}
    try {
      return await probeDurationsCached(allowed)
    } catch (e) {
      warn(`[Main] audio:probe-mpv-durations 失败：${String(e)}`)
      return {}
    }
  })

  // 展开 CUE 分轨索引：主进程读 .cue → 解析曲目 → 解析引用的音频文件并用 mpv 补齐末轨时长。
  // 路径须在已授权根目录内；单张失败返回 ok=false 的条目，不影响其他 CUE。
  const CUE_EXPAND_MAX = 200
  ipcMain.handle('cue:expand-cues', async (_event, cuePaths: string[]): Promise<CueExpansion[]> => {
    if (!Array.isArray(cuePaths) || cuePaths.length === 0) return []
    const allowed = cuePaths
      .filter((p): p is string => typeof p === 'string' && p !== '' && isPathInAllowedRoot(p))
      .slice(0, CUE_EXPAND_MAX)
    if (allowed.length === 0) return []
    try {
      // 末轨时长探测走同一条 mpv 缓存：CUE 展开与曲库补时长互不重复 spawn
      return await expandCueFiles(allowed, { probeDurations: probeDurationsCached })
    } catch (e) {
      warn(`[Main] cue:expand-cues 失败：${String(e)}`)
      return []
    }
  })

  // 用随包 mpv 导出音频片段（48kHz 立体声 16bit PCM WAV）：歌词短视频原声用。
  // 覆盖 Chromium 解不了的 WMA / APE / DSD / DFF / MKA 等格式，且只解码所需片段，
  // 不再整文件读入渲染进程内存。路径须在已授权目录内；失败返回 null（调用方降级）。
  ipcMain.handle(
    'audio:extract-segment',
    async (_event, filePath: string, startSec: number, durationSec: number) => {
      if (!filePath || typeof filePath !== 'string') return null
      if (!isPathInAllowedRoot(filePath)) return null
      if (typeof startSec !== 'number' || typeof durationSec !== 'number') return null
      try {
        return await extractAudioSegmentWithMpv(filePath, { startSec, durationSec })
      } catch (e) {
        warn(`[Main] audio:extract-segment 失败：${String(e)}`)
        return null
      }
    },
  )

  // 读取音频文件全部字节（供渲染侧构造 Blob objectURL，使 <audio> 同源加载，
  // 解除 createMediaElementSource 的跨源 tainted → 修复「无声 + 无频谱」双症状）。
  // 路径必须位于已授权根目录内（与 scan/stat 同口径），防止越权读取任意文件。
  // 返回 ArrayBuffer（可经 structured clone 序列化），读取失败/越权返回 null。
  // 大文件保护：超过上限（默认 512MB）返回 null，渲染侧回退 local-media:// 流式加载，
  // 避免「Buffer + 渲染进程 ArrayBuffer + Blob 拷贝」三份内存叠加造成内存峰值过高。
  const READ_AUDIO_FILE_MAX_BYTES = 512 * 1024 * 1024
  ipcMain.handle('fs:read-audio-file', async (_event, filePath: string) => {
    if (!filePath || typeof filePath !== 'string') return null
    if (!isPathInAllowedRoot(filePath)) return null
    try {
      const st = await fsPromises.stat(filePath)
      if (st.size > READ_AUDIO_FILE_MAX_BYTES) {
        warn(`[Main] fs:read-audio-file skipped (${Math.round(st.size / 1024 / 1024)}MB > 512MB limit), caller should fall back to local-media://`)
        return null
      }
      const buf = await fsPromises.readFile(filePath)
      // 复制出独立 ArrayBuffer（buf.buffer 可能是更大池化内存的子视图）
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
    } catch {
      return null
    }
  })

  // 托盘图标状态更新（播放/暂停切换）
  // 防御：便携版（7zip SFX 惰性解压）在切换时图标文件可能尚未解压到位，
  // setImage 加载缺失图像文件会抛异常；若无兜底则冒泡成主进程崩溃。
  // 故 try/catch 兜底：加载失败仅 warn 不崩，下次切换/就绪时会再次尝试。
  ipcMain.on('tray:set-playing', (_event, isPlaying: boolean) => {
    // 记录最近播放态：品牌图标设置/清除时 applyBranding 据此选择回落图标；
    // 迷你播放器「后台播放才主动显示」也依赖它，故必须在托盘守卫之前更新
    const trayPlayingChanged = state.trayIsPlaying !== isPlaying
    state.trayIsPlaying = isPlaying
    syncMiniWithPlayback()
    // R15：仅播放态翻转时重建菜单（「播放/暂停」项 label 随播放态切换）；
    // 订阅 store 任意变化都会发本 IPC，未翻转时重建是当前菜单的冗余开销
    if (trayPlayingChanged) rebuildTrayMenu(isPlaying)
    // 双重守卫：trayInstance 为 null（托盘创建失败）或已 destroy（will-quit 竞态期
    // 渲染层仍在发广播）时静默跳过，避免对已销毁 Tray 调 setImage 产生噪音
    const tray = state.trayInstance
    if (!tray || (typeof tray.isDestroyed === 'function' && tray.isDestroyed())) return
    // 自定义品牌图标全程生效（播放/暂停一致）：此前播放态无条件切专用播放图标，
    // 会把用户自定义图标覆盖回默认，即「通知栏图标自定义未生效」的根因之一。
    // 未自定义时保持原有播放/空闲双图标切换语义。
    // getCustomTrayIcon() 每次同步读盘 branding.json + 存在性检查，
    // 高频切换场景下与原实现（getBranding）IO 量一致
    const icon = getCustomTrayIcon()
      ?? (isPlaying && state.trayPlayingIconPath
        ? state.trayPlayingIconPath
        : getTrayIconPath('icon-32x32.png'))
    try {
      tray.setImage(icon)
    } catch (e2) {
      warn('[Main] tray setImage failed (icon not ready?):', (e2 as Error).message)
    }
  })

  // ===== 歌曲元数据封面处理 =====
  ipcMain.handle('song:save-cover', async (_event, options: { songId: string; filePath: string }) => {
    if (!options?.songId || !options?.filePath) return null
    // 源图片必须位于已授权目录内，防止越权读取任意文件
    if (!isPathInAllowedRoot(options.filePath)) return null
    try {
      // P3-4：使用顶部静态 import 的 app/join/extname/relative/basename，避免动态 await import
      // 校验全部前置：非法输入（格式/穿越/大小）在任何磁盘副作用之前返回 null
      const ext = extname(options.filePath).toLowerCase()
      if (!COVER_IMAGE_EXTS.includes(ext)) return null
      const coversDir = join(app.getPath('userData'), 'covers')
      const dest = join(coversDir, `${options.songId}${ext}`)
      // S-07: songId 由渲染进程提供，可能含 "../" 造成路径穿越并写出到 covers 目录之外，
      // 故用相对路径做一次包含性校验，确保最终写入位置始终位于 covers 目录内。
      const relToCovers = relative(coversDir, dest)
      if (relToCovers === '' || relToCovers.startsWith('..') || isAbsolute(relToCovers)) return null
      // 大小闸门：stat 失败（不存在/无权限）或非普通文件按拒绝处理
      const st = await fsPromises.stat(options.filePath)
      if (!st.isFile() || st.size > COVER_MAX_BYTES) return null
      await fsPromises.mkdir(coversDir, { recursive: true })
      await fsPromises.copyFile(options.filePath, dest)
      // 换格式后清理同 songId 的旧封面（先写新成功、再删旧，避免中途失败两头空）
      const destBase = basename(dest)
      const stale = (await fsPromises.readdir(coversDir)).filter((f) => {
        const dot = f.lastIndexOf('.')
        return dot > 0 && f.slice(0, dot) === options.songId && f !== destBase
      })
      for (const f of stale) await fsPromises.rm(join(coversDir, f), { force: true })
      // 多图关联登记：新封面登记为该歌曲主封面（旧格式副本已删，索引同步剔除失效项）
      const assocIndex = await loadAssocIndex()
      const existingNames = new Set(await fsPromises.readdir(coversDir))
      pruneMissingFiles(assocIndex, existingNames)
      addToSong(assocIndex, options.songId, [destBase], existingNames)
      setPrimary(assocIndex, options.songId, destBase)
      saveAssocIndex(assocIndex)
      return dest
    } catch {
      return null
    }
  })

  // 内嵌封面提取：读取音频文件中的内嵌封面（ID3v2 APIC / FLAC PICTURE / MP4 covr /
  // APEv2 Cover Art / WMA WM/Picture），落盘到 userData/covers/embedded/{songId}.{ext} 并返回绝对路径。
  // 图片字节全程留在主进程，跨 IPC 只传路径；无封面 / 失败返回 null。
  ipcMain.handle('cover:extract-embedded', async (_event, options: { songId: string; filePath: string }) => {
    if (!options?.songId || !options?.filePath) return null
    if (typeof options.songId !== 'string' || typeof options.filePath !== 'string') return null
    // songId 仅允许 [A-Za-z0-9_-]（与 song:save-attachment 同口径），防路径穿越
    if (!/^[A-Za-z0-9_-]+$/.test(options.songId)) return null
    if (!isPathInAllowedRoot(options.filePath)) return null
    const coversDir = join(app.getPath('userData'), 'covers')
    return extractEmbeddedCoverToCache(options.filePath, options.songId, coversDir)
  })

  // 歌曲附件（版权证书 / 签约合同）：复制到 userData/attachments/{songId}/{fileName}；
  // 不写封面关联索引（附件独立于封面生命周期）。返回绝对路径；校验失败返回 null。
  ipcMain.handle('song:save-attachment', (_event, options: SaveAttachmentOptions) =>
    saveSongAttachmentImpl(options))

  // C-1：侵权取证附件（截图 / PDF）：复制到 userData/attachments/{songId}/infringement/，
  // 与证书 / 合同目录平级（attachment:cascade-remove 删歌时整体回收）。校验失败返回 null。
  ipcMain.handle('song:save-infringement-attachment', (_event, options: SaveAttachmentOptions) =>
    saveSongAttachmentImpl(options, 'infringement'))

  // 重命名封面文件（covers 目录内的副本）：封面图库「修改文件名」用。
  // 仅允许在 covers 目录内、且保持 COVER_IMAGE_EXTS 合法扩展名地改名；
  // 文件名做非法字符清洗（Windows 保留字符 + 限长），越权 / 非 covers 内 / 非普通文件均返回 null。
  ipcMain.handle('cover:rename', async (_event, options: { songId: string; currentCover: string; newBaseName: string }) => {
    if (!options?.songId || !options?.currentCover || !options?.newBaseName) return null
    const src = options.currentCover
    if (!isPathInAllowedRoot(src)) return null
    const ext = extname(src).toLowerCase()
    if (!COVER_IMAGE_EXTS.includes(ext)) return null
    // 新文件名：清洗 Windows 保留字符与路径分隔符，截断长度，去首尾空白
    const newBase = options.newBaseName
      .replace(/[/\\:*?"<>|]/g, '')
      .trim()
      .slice(0, 120)
    if (newBase === '') return null
    try {
      const coversDir = join(app.getPath('userData'), 'covers')
      // 源与目标都必须落在 covers 目录内，防止越权改名
      const relSrc = relative(coversDir, src)
      if (relSrc === '' || relSrc.startsWith('..') || isAbsolute(relSrc)) return null
      const dest = join(coversDir, `${newBase}${ext}`)
      const relDest = relative(coversDir, dest)
      if (relDest === '' || relDest.startsWith('..') || isAbsolute(relDest)) return null
      if (src === dest) return src
      const st = await fsPromises.stat(src)
      if (!st.isFile()) return null
      await fsPromises.rename(src, dest)
      return dest
    } catch {
      return null
    }
  })

  // ===== 封面图库（查看/管理 covers 目录全部封面）=====

  /**
   * 封面关联索引（多图一对多）：读写 covers/associations.json。
   * 写操作经串行队列防并发交错；读取即用（缺失/损坏回落空索引）。
   * 渲染层可传 legacy（songId → 旧单封面基名）做首访种子合并。
   */
  const assocPath = join(app.getPath('userData'), 'covers', 'associations.json')
  let assocWriteQueue: Promise<void> = Promise.resolve()

  function loadAssocIndex(): Promise<CoverAssociationsIndex> {
    return (async () => {
      try {
        // 先等在途写入落盘：否则可能读到旧索引，随后又被这份旧索引覆盖回去。
        await assocWriteQueue.catch(() => {})
        // 异步读：readFileSync 会阻塞主进程事件循环（索引在慢盘/网络盘上尤其明显）
        const parsed: unknown = JSON.parse(await fsPromises.readFile(assocPath, 'utf-8'))
        return isIndexShape(parsed) ? parsed : emptyIndex()
      } catch {
        return emptyIndex()
      }
    })()
  }

  function saveAssocIndex(index: CoverAssociationsIndex): void {
    assocWriteQueue = assocWriteQueue
      .then(() => fsPromises.writeFile(assocPath, JSON.stringify(index, null, 2), 'utf-8'))
      .catch((e) => warn('[Main] save cover associations failed:', (e as Error).message))
  }

  /** 读取关联索引；legacy 种子合并：song.cover 指向 covers 内文件但索引缺条目时补录 */
  ipcMain.handle('cover:get-associations', async (_event, legacy?: Record<string, string>) => {
    const index = await loadAssocIndex()
    if (legacy && typeof legacy === 'object') {
      const names = new Set(await fsPromises.readdir(join(app.getPath('userData'), 'covers')).catch(() => []))
      let changed = false
      for (const [songId, base] of Object.entries(legacy)) {
        if (!base || index.songs[songId]) continue
        if (!names.has(base)) continue
        index.songs[songId] = { order: [base], primary: base }
        changed = true
      }
      if (changed) saveAssocIndex(index)
    }
    return index.songs
  })

  /**
   * 列举 covers 目录内全部封面文件（含关联歌曲引用信息 associatedSongs，
   * 供冲突检测展示与图库按关联歌曲搜索）。
   */
  ipcMain.handle('cover:list', async () => {
    try {
      const coversDir = join(app.getPath('userData'), 'covers')
      if (!existsSync(coversDir)) return []
      const files = await fsPromises.readdir(coversDir)
      const index = await loadAssocIndex()
      const out: Array<{ path: string; name: string; ext: string; size: number; mtime: number; associatedSongs: string[] }> = []
      for (const name of files) {
        const ext = extname(name).toLowerCase()
        if (!COVER_IMAGE_EXTS.includes(ext)) continue
        try {
          const st = await fsPromises.stat(join(coversDir, name))
          if (!st.isFile()) continue
          out.push({
            path: join(coversDir, name), name, ext, size: st.size, mtime: st.mtimeMs,
            associatedSongs: findReferencingSongs(index, name),
          })
        } catch {
          // 单个文件 stat 失败跳过，不影响整体列表
        }
      }
      return out.sort((a, b) => b.mtime - a.mtime)
    } catch (e) {
      warn('[Main] cover:list failed:', (e as Error).message)
      return []
    }
  })

  /**
   * 按歌曲查询全部关联封面：按展示顺序返回（自动剔除磁盘缺失项并持久化修正）。
   * 一首歌曲关联多张时完整返回，不重不漏。
   */
  ipcMain.handle('cover:list-by-song', async (_event, songId: string) => {
    if (!songId || typeof songId !== 'string') return []
    try {
      const coversDir = join(app.getPath('userData'), 'covers')
      const index = await loadAssocIndex()
      const names = new Set(await fsPromises.readdir(coversDir).catch(() => []))
      const pruned = pruneMissingFiles(index, names)
      if (pruned.pruned.length > 0) saveAssocIndex(pruned.index)
      const out: Array<{ path: string; name: string; ext: string; size: number; mtime: number; associatedSongs: string[] }> = []
      for (const name of resolveSongCovers(pruned.index, songId, names)) {
        const st = await fsPromises.stat(join(coversDir, name)).catch(() => null)
        if (!st?.isFile()) continue
        out.push({
          path: join(coversDir, name), name, ext: extname(name).toLowerCase(),
          size: st.size, mtime: st.mtimeMs,
          associatedSongs: findReferencingSongs(pruned.index, name),
        })
      }
      return out
    } catch (e) {
      warn('[Main] cover:list-by-song failed:', (e as Error).message)
      return []
    }
  })

  /**
   * 批量添加：把源图片复制为歌曲专有副本（{songId}-c{seq}{ext}，避免同名覆盖）
   * 并登记到关联索引（追加到展示顺序尾部）。单批上限 20 张防误选全目录。
   */
  ipcMain.handle('cover:add-to-song', async (_event, options: { songId: string; filePaths: string[] }) => {
    const empty = { added: [], primaryPath: null, sharedWith: [], duplicates: [] }
    if (!options?.songId || !Array.isArray(options.filePaths) || options.filePaths.length === 0) return empty
    if (/[\\/]/.test(options.songId) || options.songId.includes('..')) return empty
    try {
      const coversDir = join(app.getPath('userData'), 'covers')
      await fsPromises.mkdir(coversDir, { recursive: true })
      const index = await loadAssocIndex()
      const existing = new Set(await fsPromises.readdir(coversDir))
      const addedNames: string[] = []
      for (const src of options.filePaths.slice(0, 20)) {
        const ext = extname(src).toLowerCase()
        if (!COVER_IMAGE_EXTS.includes(ext)) continue
        if (!isPathInAllowedRoot(src)) continue
        const st = await fsPromises.stat(src).catch(() => null)
        if (!st?.isFile() || st.size > COVER_MAX_BYTES) continue
        const name = dedicatedFileName(options.songId, ext, existing)
        const dest = join(coversDir, name)
        const rel = relative(coversDir, dest)
        if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) continue
        await fsPromises.copyFile(src, dest)
        existing.add(name)
        addedNames.push(name)
      }
      const result = addToSong(index, options.songId, addedNames, existing)
      saveAssocIndex(result.index)
      const primaryName = result.index.songs[options.songId]?.primary
      return {
        added: result.added,
        primaryPath: primaryName ? join(coversDir, primaryName) : null,
        sharedWith: result.sharedWith,
        duplicates: result.duplicates,
      }
    } catch (e) {
      warn('[Main] cover:add-to-song failed:', (e as Error).message)
      return empty
    }
  })

  /**
   * 图库 → 歌曲：把 covers 目录内已存在的封面关联到歌曲（不复制文件，共享引用）。
   * 供「歌曲编辑 → 从图库选择」使用，与 cover:add-to-song（上传新图复制副本）互补。
   */
  ipcMain.handle('cover:link-to-song', async (_event, options: { songId: string; files: string[] }) => {
    const empty = { added: [], primaryPath: null, sharedWith: [], duplicates: [], missing: [] }
    if (!options?.songId || !Array.isArray(options.files) || options.files.length === 0) return empty
    if (/[\\/]/.test(options.songId) || options.songId.includes('..')) return empty
    try {
      const coversDir = join(app.getPath('userData'), 'covers')
      await fsPromises.mkdir(coversDir, { recursive: true })
      const existing = new Set(await fsPromises.readdir(coversDir))
      const index = await loadAssocIndex()
      const result = linkExistingToSong(index, options.songId, options.files.slice(0, 50), existing)
      saveAssocIndex(result.index)
      const primaryName = result.index.songs[options.songId]?.primary
      return {
        added: result.added,
        primaryPath: primaryName ? join(coversDir, primaryName) : null,
        sharedWith: result.sharedWith,
        duplicates: result.duplicates,
        missing: result.missing,
      }
    } catch (e) {
      warn('[Main] cover:link-to-song failed:', (e as Error).message)
      return empty
    }
  })

  /** 设默认主封面：更新索引并返回主封面绝对路径（渲染层同步 song.cover） */
  ipcMain.handle('cover:set-primary', async (_event, options: { songId: string; file: string }) => {
    if (!options?.songId || !options?.file) return null
    if (/[\\/]/.test(options.songId) || options.songId.includes('..')) return null
    const index = await loadAssocIndex()
    const r = setPrimary(index, options.songId, options.file)
    if (!r.ok) return null
    saveAssocIndex(r.index)
    return join(app.getPath('userData'), 'covers', options.file)
  })

  /** 重排歌曲封面展示顺序（传入数组为准，遗漏的已关联文件补尾部） */
  ipcMain.handle('cover:reorder', async (_event, options: { songId: string; files: string[] }) => {
    if (!options?.songId || !Array.isArray(options.files)) return false
    if (/[\\/]/.test(options.songId) || options.songId.includes('..')) return false
    const index = await loadAssocIndex()
    const r = reorderSong(index, options.songId, options.files)
    if (r.ok) saveAssocIndex(r.index)
    return r.ok
  })

  /** 从歌曲移除一张封面关联（文件保留在图库；物理删除走 cover:delete） */
  ipcMain.handle('cover:remove-from-song', async (_event, options: { songId: string; file: string }) => {
    if (!options?.songId || !options?.file) return false
    const index = await loadAssocIndex()
    const r = removeFromSong(index, options.songId, options.file)
    if (r.removed) saveAssocIndex(r.index)
    return r.removed
  })

  /** 歌曲删除级联：移除关联 + 回收零引用的专有副本（磁盘删除） */
  ipcMain.handle('cover:cascade-remove', async (_event, songIds: unknown) => {
    if (!Array.isArray(songIds) || songIds.length === 0) return { orphanedFiles: [] }
    const ids = songIds.filter((s): s is string => typeof s === 'string' && s.length > 0)
    const coversDir = join(app.getPath('userData'), 'covers')
    const index = await loadAssocIndex()
    const r = cascadeRemoveSongs(index, ids)
    if (ids.length > 0) saveAssocIndex(r.index)
    for (const name of r.orphanedFiles) {
      await fsPromises.rm(join(coversDir, name), { force: true }).catch(() => {})
    }
    // 同步回收内嵌封面缓存（covers/embedded/{songId}.*，派生缓存不参与关联索引）
    await removeEmbeddedCoverCache(ids, coversDir).catch(() => {})
    return { orphanedFiles: r.orphanedFiles }
  })

  /**
   * 删除歌曲附件目录（userData/attachments/{songId}/，整体移除）。
   * 歌曲删除时 fire-and-forget 调用：附件随歌曲生命周期回收，目录不存在时静默忽略。
   */
  ipcMain.handle('attachment:cascade-remove', async (_event, songIds: unknown) => {
    if (!Array.isArray(songIds) || songIds.length === 0) return { removed: 0 }
    const attachmentsRoot = join(app.getPath('userData'), 'attachments')
    let removed = 0
    for (const raw of songIds) {
      if (typeof raw !== 'string' || raw.length === 0) continue
      // 与 save-attachment 同口径：songId 必须满足 [A-Za-z0-9_-]+；
      // 不满足则跳过（防 "../" 穿越，也避免清洗后误删另一个合法歌曲目录）
      if (!/^[A-Za-z0-9_-]+$/.test(raw)) continue
      const dir = join(attachmentsRoot, raw)
      // relative 包含校验：确保删除目标始终位于 attachmentsRoot 内
      const rel = relative(attachmentsRoot, dir)
      if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) continue
      const st = await fsPromises.stat(dir).catch(() => null)
      if (!st?.isDirectory()) continue
      await fsPromises.rm(dir, { recursive: true, force: true }).catch(() => {})
      removed++
    }
    return { removed }
  })

  /**
   * 打开单个歌曲附件（用系统默认程序查看证书 / 合同 / 取证截图；仅 attachments 目录内白名单文件）。
   * shell.openPath 成功返回空串，失败返回错误描述；任何校验失败返回 false。
   */
  ipcMain.handle('attachment:open', async (_event, filePath: unknown) => {
    const target = await resolveAttachmentFile(filePath)
    if (!target) return false
    try {
      return (await shell.openPath(target)) === ''
    } catch {
      return false
    }
  })

  /**
   * 删除单个附件文件（移除取证记录时回收其附件，避免磁盘残留孤儿文件）。
   * 仅允许 attachments 目录内白名单普通文件；文件不存在 / 越权返回 false。
   */
  ipcMain.handle('attachment:remove-file', async (_event, filePath: unknown) => {
    const target = await resolveAttachmentFile(filePath)
    if (!target) return false
    try {
      await fsPromises.unlink(target)
      return true
    } catch {
      return false
    }
  })

  /**
   * 删除 covers 目录内的一张封面（物理删除），并同步清理所有歌曲对该文件的关联。
   */
  ipcMain.handle('cover:delete', async (_event, coverPath: string) => {
    if (!coverPath || typeof coverPath !== 'string') return false
    if (!isPathInAllowedRoot(coverPath)) return false
    if (!COVER_IMAGE_EXTS.includes(extname(coverPath).toLowerCase())) return false
    try {
      const coversDir = join(app.getPath('userData'), 'covers')
      const rel = relative(coversDir, coverPath)
      if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return false
      const st = await fsPromises.stat(coverPath)
      if (!st.isFile()) return false
      await fsPromises.rm(coverPath, { force: true })
      // 级联清理索引：移除全部歌曲对该文件的关联引用
      const index = await loadAssocIndex()
      const name = basename(coverPath)
      const referencing = findReferencingSongs(index, name)
      for (const sid of referencing) removeFromSong(index, sid, name)
      if (referencing.length > 0) saveAssocIndex(index)
      return true
    } catch (e) {
      warn('[Main] cover:delete failed:', (e as Error).message)
      return false
    }
  })

  /**
   * 手动关联（单张）：把 covers 目录内（或已授权目录）的一张封面应用为目标歌曲
   * 的封面——复制为歌曲专有副本并登记关联、设为主封面。
   * 返回 { path: 专有副本绝对路径, primaryPath: 主封面绝对路径, sharedWith: 冲突提示 }。
   */
  ipcMain.handle('cover:associate', async (_event, options: { coverPath: string; targetSongId: string }) => {
    if (!options?.coverPath || !options?.targetSongId) return null
    if (!isPathInAllowedRoot(options.coverPath)) return null
    const ext = extname(options.coverPath).toLowerCase()
    if (!COVER_IMAGE_EXTS.includes(ext)) return null
    if (/[\\/]/.test(options.targetSongId) || options.targetSongId.includes('..')) return null
    try {
      const coversDir = join(app.getPath('userData'), 'covers')
      await fsPromises.mkdir(coversDir, { recursive: true })
      const st = await fsPromises.stat(options.coverPath)
      if (!st.isFile() || st.size > COVER_MAX_BYTES) return null
      const index = await loadAssocIndex()
      const existing = new Set(await fsPromises.readdir(coversDir))
      const name = dedicatedFileName(options.targetSongId, ext, existing)
      const dest = join(coversDir, name)
      const relDest = relative(coversDir, dest)
      if (relDest === '' || relDest.startsWith('..') || isAbsolute(relDest)) return null
      await fsPromises.copyFile(options.coverPath, dest)
      existing.add(name)
      const result = addToSong(index, options.targetSongId, [name], existing)
      setPrimary(index, options.targetSongId, name)
      saveAssocIndex(index)
      return {
        path: dest,
        primaryPath: join(coversDir, result.index.songs[options.targetSongId].primary),
        sharedWith: result.sharedWith,
      }
    } catch (e) {
      warn('[Main] cover:associate failed:', (e as Error).message)
      return null
    }
  })

  /**
   * 图库直传：把用户选择的图片复制进 covers 目录（文件名基名保留原名并清洗），
   * 供「自动关联同名歌曲」按基名 ↔ 歌曲标题匹配。返回落盘后的绝对路径。
   */
  ipcMain.handle('cover:upload', async (_event, options: { filePath: string }) => {
    if (!options?.filePath) return null
    if (!isPathInAllowedRoot(options.filePath)) return null
    const ext = extname(options.filePath).toLowerCase()
    if (!COVER_IMAGE_EXTS.includes(ext)) return null
    try {
      const st = await fsPromises.stat(options.filePath)
      if (!st.isFile() || st.size > COVER_MAX_BYTES) return null
      const coversDir = join(app.getPath('userData'), 'covers')
      await fsPromises.mkdir(coversDir, { recursive: true })
      // 基名清洗：去掉 Windows 非法字符与路径分隔符，限长（覆盖重名：同基名同扩展名覆盖）
      const base = basename(options.filePath, ext).replace(/[/\\:*?"<>|]/g, '').trim().slice(0, 120)
      if (base === '') return null
      const dest = join(coversDir, `${base}${ext}`)
      const relDest = relative(coversDir, dest)
      if (relDest === '' || relDest.startsWith('..') || isAbsolute(relDest)) return null
      await fsPromises.copyFile(options.filePath, dest)
      return dest
    } catch (e) {
      warn('[Main] cover:upload failed:', (e as Error).message)
      return null
    }
  })

  // ===== 曲库快照导出（D7）=====
  // 渲染进程把当前内存库数据传入，主进程弹保存对话框并落盘为 JSON。
  // 用途：交给 scripts/verify-library-integrity.cjs 做离线数据完整性审计。
  // 注意：此处是「写用户选定路径」，不涉及读取校验，故不走 isPathInAllowedRoot。
  ipcMain.handle('library:export-snapshot', async (_event, data: { songs?: unknown; artists?: unknown; albums?: unknown }) => {
    if (!data || typeof data !== 'object') return null
    const songs = Array.isArray(data.songs) ? data.songs : []
    const artists = Array.isArray(data.artists) ? data.artists : []
    const albums = Array.isArray(data.albums) ? data.albums : []
    // P3-4：使用顶部静态 import 的 app，避免动态 await import
    const today = new Date().toISOString().slice(0, 10)
    const result = await dialog.showSaveDialog(state.mainWindow!, {
      title: '导出曲库快照',
      defaultPath: `library-snapshot-${today}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    })
    if (result.canceled || !result.filePath) return null
    const snapshot = {
      generatedAt: new Date().toISOString(),
      appVersion: app.getVersion(),
      songs,
      artists,
      albums,
    }
    try {
      await fsPromises.writeFile(result.filePath, JSON.stringify(snapshot, null, 2), 'utf-8')
      return result.filePath
    } catch (e) {
      err(`[Main] library:export-snapshot 写入失败: ${String(e)}`)
      return null
    }
  })

  // ===== 歌词金句分享卡片导出（T25）=====
  // 渲染层把金句卡片画到离屏 canvas 后转成 PNG dataURL，主进程弹保存对话框落盘。
  // dataURL 格式校验（必须 image/png，防把任意 base64 写盘）；大小上限 20MB（卡片实际远小于此）。
  const CARD_MAX_BYTES = 20 * 1024 * 1024
  ipcMain.handle('card:save', async (_event, dataUrl: unknown, meta?: { label?: string }) => {
    const formats = [
      { prefix: 'data:image/png;base64,', ext: 'png', name: 'PNG 图片' },
      { prefix: 'data:image/gif;base64,', ext: 'gif', name: 'GIF 动图' },
      { prefix: 'data:image/webm;base64,', ext: 'webm', name: 'WebM 动图' },
    ]
    const matched = typeof dataUrl === 'string' ? formats.find((f) => dataUrl.startsWith(f.prefix)) : undefined
    if (!matched || typeof dataUrl !== 'string') return null
    const b64 = dataUrl.slice(matched.prefix.length)
    if (b64.length > CARD_MAX_BYTES) return null
    const buf = Buffer.from(b64, 'base64')
    const today = new Date().toISOString().slice(0, 10)
    const sizeTag = meta?.label ? `-${meta.label.replace(/:/g, 'x').replace(/[^\w-]/g, '')}` : ''
    const result = await dialog.showSaveDialog(state.mainWindow!, {
      title: '保存歌词分享卡片',
      defaultPath: `lyric-card-${today}${sizeTag}.${matched.ext}`,
      filters: [{ name: matched.name, extensions: [matched.ext] }],
    })
    if (result.canceled || !result.filePath) return null
    try {
      await fsPromises.writeFile(result.filePath, buf)
      return result.filePath
    } catch (e) {
      err(`[Main] card:save 写入失败: ${String(e)}`)
      return null
    }
  })

  // ===== 统一数据备份 =====
  // 渲染层 DataBackup.buildBackup 产出全量备份（曲库/歌单/设置/UI/音频/队列/日记），
  // 主进程负责落盘：导出走保存对话框（用户选位置），自动备份写 userData/backups/ 保留最近 10 份。
  const BACKUP_MAX_KEEP = 10

  /** 列举 userData/backups 下自动备份文件（按 mtime 降序），供渲染层查最近备份时间 */
  ipcMain.handle('backup:list-auto', async () => {
    try {
      const dir = join(app.getPath('userData'), 'backups')
      const files = await fsPromises.readdir(dir, { withFileTypes: true })
      const entries: Array<{ filePath: string; mtimeMs: number }> = []
      for (const f of files) {
        if (!f.isFile() || !f.name.endsWith('.json')) continue
        const full = join(dir, f.name)
        const st = await fsPromises.stat(full).catch(() => null)
        if (st) entries.push({ filePath: full, mtimeMs: st.mtimeMs })
      }
      entries.sort((a, b) => b.mtimeMs - a.mtimeMs)
      return entries
    } catch {
      return [] // 目录不存在（从未自动备份）
    }
  })

  ipcMain.handle('backup:write-auto', async (_event, data: unknown) => {
    // 载荷校验：只接受完整备份（format 魔数 + songs 数组），防止误写其它 JSON
    const payload = data as { format?: unknown; songs?: unknown } | null
    if (!payload || typeof payload !== 'object' || payload.format !== 'qy-backup' || !Array.isArray(payload.songs)) {
      return { ok: false, error: 'invalid backup payload' }
    }
    try {
      const dir = join(app.getPath('userData'), 'backups')
      await fsPromises.mkdir(dir, { recursive: true })
      const ts = new Date().toISOString().replace(/[:.]/g, '-')
      const filePath = join(dir, `qy-backup-${ts}.json`)
      await fsPromises.writeFile(filePath, JSON.stringify(data), 'utf-8')
      // 保留最近 BACKUP_MAX_KEEP 份，超出按 mtime 删除最旧
      const kept = await fsPromises.readdir(dir, { withFileTypes: true })
        .then((files) => Promise.all(files.filter((f) => f.isFile() && f.name.endsWith('.json')).map(async (f) => {
          const full = join(dir, f.name)
          const st = await fsPromises.stat(full).catch(() => null)
          return st ? { full, mtimeMs: st.mtimeMs } : null
        })))
        .then((list) => list.filter((x): x is { full: string; mtimeMs: number } => x !== null))
      kept.sort((a, b) => b.mtimeMs - a.mtimeMs)
      for (const old of kept.slice(BACKUP_MAX_KEEP)) {
        await fsPromises.unlink(old.full).catch(() => {})
      }
      return { ok: true, filePath }
    } catch (e) {
      err(`[Main] backup:write-auto 失败: ${String(e)}`)
      return { ok: false, error: String(e) }
    }
  })

  // 导出备份到用户选定位置（保存对话框，与 D7 快照同口径：写用户路径不涉白名单）
  ipcMain.handle('backup:export', async (_event, data: unknown) => {
    if (!data || typeof data !== 'object') return null
    const today = new Date().toISOString().slice(0, 10)
    const result = await dialog.showSaveDialog(state.mainWindow!, {
      title: '导出数据备份',
      defaultPath: `qingyan-backup-${today}.json`,
      filters: [{ name: 'JSON 备份', extensions: ['json'] }],
    })
    if (result.canceled || !result.filePath) return null
    try {
      await fsPromises.writeFile(result.filePath, JSON.stringify(data, null, 2), 'utf-8')
      return result.filePath
    } catch (e) {
      err(`[Main] backup:export 写入失败: ${String(e)}`)
      return null
    }
  })
  // ===== 插件配置 / 数据导出 =====
  // 渲染层 buildPluginDataPackage 产出 JSON 包（仅配置与沙盒存储，无可执行代码），
  // 主进程弹保存对话框落盘；校验魔数与 plugins 数组，避免误写其它 JSON。
  ipcMain.handle('plugin:export-data', async (_event, data: unknown) => {
    const payload = data as { format?: unknown; plugins?: unknown } | null
    if (
      !payload ||
      typeof payload !== 'object' ||
      payload.format !== 'qy-plugin-data' ||
      !Array.isArray(payload.plugins)
    ) {
      return null
    }
    const today = new Date().toISOString().slice(0, 10)
    const result = await dialog.showSaveDialog(state.mainWindow!, {
      title: '导出插件数据',
      defaultPath: `qingyan-plugin-data-${today}.json`,
      filters: [{ name: 'JSON 插件数据', extensions: ['json'] }],
    })
    if (result.canceled || !result.filePath) return null
    try {
      await fsPromises.writeFile(result.filePath, JSON.stringify(data, null, 2), 'utf-8')
      return result.filePath
    } catch (e) {
      err(`[Main] plugin:export-data 写入失败: ${String(e)}`)
      return null
    }
  })

  // ===== 主进程广播处理器 =====
  // S-02: 通道白名单 + P1-3 发送端来源校验（双防线）
  // 白名单：通道名仅允许已知广播频道，防止渲染进程借此向任意通道发数据
  // 来源校验：仅接受来自已知窗口（主 / 迷你 / 桌面背景）webContents 的广播，
  // 一旦渲染层被注入恶意脚本，其伪造的广播也会因 sender 不在白名单而被拒绝
  // 注意：preload 侧使用 ipcRenderer.send，此处必须用 ipcMain.on 接收（handle 无法接收 send）
  const ALLOWED_BROADCAST_CHANNELS = new Set(['audio-state:update', 'audio-state:error', 'desktop-background:visible'])
  const knownSenderIds = (): Set<number> => {
    const ids = new Set<number>()
    for (const win of [state.mainWindow, state.miniWindow, state.desktopBackgroundWindow]) {
      if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
        ids.add(win.webContents.id)
      }
    }
    return ids
  }
  ipcMain.on('main:broadcast', (event, channel: string, data?: unknown) => {
    // P1-3：发送端身份校验（纵深防御）——非已知窗口的 webContents 一律拒绝
    if (!knownSenderIds().has(event.sender.id)) {
      warn(`[Main] main:broadcast rejected unknown sender: webContents.id=${event.sender.id}`)
      return
    }
    if (typeof channel !== 'string' || !ALLOWED_BROADCAST_CHANNELS.has(channel)) {
      warn(`[Main] main:broadcast rejected unknown channel: ${channel}`)
      return
    }
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send(channel, data)
    }
  })

  // ===== 迷你窗口播放控制转发 =====
  // 迷你窗口是纯镜像窗口，本身不持有 AudioService：其播放控制必须转发给主窗口执行。
  // 与 main:broadcast 同理，这里对动作做白名单校验，避免渲染进程借此触发任意通道。
  // request-state：迷你窗口刚创建 / 重新显示时主动拉取一次快照，
  // 否则镜像会停留在持久化的「上次播放」状态（无曲在播却显示旧曲目）。
  const ALLOWED_AUDIO_CONTROLS = new Set(['play-pause', 'prev', 'next', 'seek', 'volume', 'mute', 'request-state', 'cycle-play-mode'])
  ipcMain.on('mini:control', (_event, action: string, value?: number) => {
    if (typeof action !== 'string' || !ALLOWED_AUDIO_CONTROLS.has(action)) {
      warn(`[Main] mini:control rejected unknown action: ${action}`)
      return
    }
    // seek/volume 需要有限数值，其余动作忽略 value
    const payload = Number.isFinite(value) ? value : undefined
    state.mainWindow?.webContents.send('audio-control', action, payload)
  })

  // ===== 迷你播放器封面点击 → 平滑展开至主窗口播放器 =====
  //
  // 编排时序（总时长 ≈ 250ms，点击无感知延迟）：
  // 1. 立即上屏并聚焦主窗口（音频本就在主窗口播放，显隐/聚焦不中断播放、不重置状态）
  // 2. 主窗口导航到播放页并展开底部播放栏（完整功能控件），内容淡入
  // 3. 迷你卡片同步执行 GPU 合成退场过渡（向主窗口方向位移 + 缩小 + 淡出）——
  //    用 CSS transform 而非 setBounds 步进，避免 OS 级窗口动画的撕裂与卡顿
  // 4. 过渡结束后隐藏迷你窗口，并广播可见状态同步侧边栏镜像
  const MINI_EXPAND_EXIT_MS = 220
  const MINI_EXPAND_VECTOR_CLAMP = 600
  ipcMain.on('mini:expand', () => {
    const mini = state.miniWindow
    const main = state.mainWindow
    if (!mini || mini.isDestroyed() || !main || main.isDestroyed()) return
    if (!mini.isVisible()) return

    // 位移向量：迷你卡片中心 → 主窗口底部播放栏区域（跨显示器/任意布局均成立），
    // 超远距离按 600px 钳制，避免卡片在多显示器场景横跨整个桌面
    const [mx, my] = mini.getPosition()
    const [mw, mh] = mini.getSize()
    const mb = main.getBounds()
    const dx = Math.max(-MINI_EXPAND_VECTOR_CLAMP, Math.min(MINI_EXPAND_VECTOR_CLAMP, mb.x + mb.width / 2 - (mx + mw / 2)))
    const dy = Math.max(-MINI_EXPAND_VECTOR_CLAMP, Math.min(MINI_EXPAND_VECTOR_CLAMP, mb.y + mb.height - (my + mh)))

    // 主窗口上屏（最小化先还原）并聚焦
    if (main.isMinimized()) main.restore()
    if (!main.isVisible()) main.show()
    main.focus()

    // 主窗口：导航到播放页 + 展开底部播放栏 + 内容淡入
    safeSend(main.webContents, 'app:navigate', { view: 'player', source: 'mini-expand' })

    // 迷你窗口：卡片退场过渡（渲染层 CSS transform 消费该向量）
    safeSend(mini.webContents, 'mini:expanding', { dx, dy, ms: MINI_EXPAND_EXIT_MS })

    // 过渡结束后隐藏迷你窗口并同步侧边栏镜像
    setTimeout(() => {
      if (state.miniWindow && !state.miniWindow.isDestroyed() && state.miniWindow.isVisible()) {
        state.miniWindow.hide()
        broadcastMiniWindowState()
      }
    }, MINI_EXPAND_EXIT_MS + 30)
  })

  // ===== 清除旧缓存（设置 → 数据维护）=====
  // 只清「可再生、非用户数据」：Chromium 磁盘缓存（Cache / Code Cache / blob）、
  // 崩溃转储（crashDumps）、轮转旧日志（logs/*.log.old，当前日志保留）。
  // 封面 / 曲库 / 设置 / 备份 / 授权白名单一律不动。返回被清除项与释放字节数供渲染层反馈。
  ipcMain.handle('cache:clear', async () => {
    try {
      // Chromium 磁盘缓存（失败不阻断后续项清理；session API 不报字节数，用标志表达“已清”）
      let chromiumCacheCleared = false
      try {
        await session.defaultSession.clearCache()
        chromiumCacheCleared = true
      } catch (e) {
        warn(`[Main] cache:clear session.clearCache 失败: ${String(e)}`)
      }
      const result = await clearRegenerableCacheFiles({
        crashDumpsDir: app.getPath('crashDumps'),
        logsDir: join(app.getPath('userData'), 'logs'),
      })
      return {
        ok: true,
        chromiumCacheCleared,
        removedItems: result.removedItems,
        totalRemovedBytes: result.totalRemovedBytes,
      }
    } catch (e) {
      err(`[Main] cache:clear 失败: ${String(e)}`)
      return { ok: false, error: String(e) }
    }
  })

  // ===== E1 · mpv 播放引擎通道 =====
  // 仅主窗口主 frame 可驱动播放核心；迷你窗/桌面背景窗只读广播（mpv:state / mpv:spectrum）。
  // 路径白名单由 MpvController.load 强制校验，与 fs:read-audio-file 同一条授权边界。
  const mpvGuard = (event: Parameters<Parameters<typeof ipcMain.handle>[1]>[0]): boolean =>
    isTrustedMainFrameSender(event)
  ipcMain.handle('mpv:get-state', (event) => {
    if (!mpvGuard(event)) return null
    return getMpvManager().getState()
  })
  ipcMain.handle('mpv:load', async (event, filePath: unknown) => {
    if (!mpvGuard(event) || typeof filePath !== 'string' || !filePath) return false
    return getMpvManager().load(filePath)
  })
  ipcMain.handle('mpv:play', async (event) => {
    if (!mpvGuard(event)) return false
    return getMpvManager().play()
  })
  ipcMain.handle('mpv:pause', async (event) => {
    if (!mpvGuard(event)) return
    await getMpvManager().pause()
  })
  ipcMain.handle('mpv:seek', async (event, time: unknown) => {
    if (!mpvGuard(event) || !Number.isFinite(time)) return null
    return getMpvManager().seek(time as number)
  })
  ipcMain.handle('mpv:set-volume', async (event, volume: unknown) => {
    if (!mpvGuard(event) || !Number.isFinite(volume)) return null
    return getMpvManager().setVolume(volume as number)
  })
  ipcMain.handle('mpv:toggle-mute', async (event) => {
    if (!mpvGuard(event)) return null
    return getMpvManager().toggleMute()
  })
  // 跨淡出音量包络：渲染层按时间轴驱动淡入淡出，主进程只缩放期望音量写 mpv
  ipcMain.handle('mpv:set-fade-volume', async (event, factor: unknown) => {
    if (!mpvGuard(event) || !Number.isFinite(factor)) return
    await getMpvManager().setFadeVolume(factor as number)
  })
  ipcMain.handle('mpv:set-eq', async (event, graph: unknown) => {
    if (!mpvGuard(event)) return
    if (graph !== null && typeof graph !== 'string') return
    await getMpvManager().setEq(graph)
  })
  ipcMain.handle('mpv:get-audio-params', async (event) => {
    if (!mpvGuard(event)) return null
    return getMpvManager().getAudioParams()
  })
  ipcMain.handle('mpv:get-audio-devices', (event) => {
    if (!mpvGuard(event)) return []
    return getMpvManager().getAudioDevices()
  })
  ipcMain.handle('mpv:set-spectrum-enabled', (event, enabled: unknown) => {
    if (!mpvGuard(event)) return null
    getMpvManager().setSpectrumEnabled(!!enabled)
    return getMpvManager().getState()
  })
  ipcMain.handle('mpv:set-audio-output', async (event, options: unknown) => {
    if (!mpvGuard(event) || !options || typeof options !== 'object') return null
    await getMpvManager().setAudioOutput(options as MpvAudioOutputOptions)
    // R1：运行中主动切换输出设备后同步指纹基线，避免下次休眠恢复误判设备变化
    syncPowerDeviceFingerprint()
    return getMpvManager().getState()
  })
}
