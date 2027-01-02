/**
 * 预加载脚本 - 安全地暴露主进程 API 给渲染进程
 */

import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { ElectronAPI, AutoUpdateState, LaunchPrefs, MpvApi, MpvAudioDevice, MpvSpectrumFrame, MpvStatePayload, ReleaseMetadataSuggestion, SaveFetchedLyricResult, UpdateCheckResult } from '../renderer/types/api'
import type { Song, PlayMode, ValidationResult, LibrarySnapshotInput } from '../renderer/types/base'
import type { LayoutMode } from '../shared/layoutMode'
import type { RealtimeWatcherConfig } from '../renderer/types/governance'
import type { DataBackup } from '../renderer/types/backup'
import type { PluginDataPackage } from '../renderer/types/pluginData'

// ============================================================================
// 暴露给渲染进程的 API
// ============================================================================

/** 订阅主进程广播并返回取消订阅函数（通道固定，不暴露任意频道监听） */
function onMpvChannel<T>(channel: string, callback: (payload: T) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, payload: T) => callback(payload)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const mpvApi: MpvApi = {
  getState: () => ipcRenderer.invoke('mpv:get-state') as Promise<MpvStatePayload | null>,
  load: (filePath) => ipcRenderer.invoke('mpv:load', filePath) as Promise<boolean>,
  play: () => ipcRenderer.invoke('mpv:play') as Promise<boolean>,
  pause: () => ipcRenderer.invoke('mpv:pause') as Promise<void>,
  seek: (time) => ipcRenderer.invoke('mpv:seek', time) as Promise<number | null>,
  setVolume: (volume) => ipcRenderer.invoke('mpv:set-volume', volume) as Promise<number | null>,
  toggleMute: () => ipcRenderer.invoke('mpv:toggle-mute') as Promise<boolean | null>,
  /** 跨淡出音量包络（0~1，缩放期望音量写 mpv；不回写影子状态音量） */
  setFadeVolume: (factor: number) => ipcRenderer.invoke('mpv:set-fade-volume', factor) as Promise<void>,
  setEq: (graph) => ipcRenderer.invoke('mpv:set-eq', graph) as Promise<void>,
  getAudioParams: () => ipcRenderer.invoke('mpv:get-audio-params') as Promise<Record<string, unknown> | null>,
  listAudioDevices: () => ipcRenderer.invoke('mpv:get-audio-devices') as Promise<MpvAudioDevice[]>,
  setSpectrumEnabled: (enabled) =>
    ipcRenderer.invoke('mpv:set-spectrum-enabled', enabled) as Promise<MpvStatePayload | null>,
  setAudioOutput: (options) =>
    ipcRenderer.invoke('mpv:set-audio-output', options) as Promise<MpvStatePayload | null>,
  onState: (callback) => onMpvChannel('mpv:state', callback),
  onEnded: (callback) => onMpvChannel('mpv:ended', callback),
  onError: (callback) => onMpvChannel('mpv:error', callback),
  onSpectrumFrame: (callback) => onMpvChannel<MpvSpectrumFrame>('mpv:spectrum', callback),
  onLoadFailed: (callback) => onMpvChannel<{ path: string; reason: string }>('mpv:load-failed', callback),
}

contextBridge.exposeInMainWorld('electronAPI', {
  // ===== 窗口控制 =====
  minimizeWindow: () => ipcRenderer.send('window:minimize'),
  maximizeWindow: () => ipcRenderer.send('window:maximize'),
  closeWindow: () => ipcRenderer.send('window:close'), // 关闭主窗口 = 隐藏到后台（不销毁渲染进程），音频服务继续播放
  /** 应用信息（版本号单一真源：主进程 getBuildVersion() 构建期冻结版本，回退 app.getVersion()） */
  getAppInfo: () =>
    ipcRenderer.invoke('app:get-info') as Promise<{
      version: string
      name: string
      electron: string
      chrome: string
      node: string
      platform: string
      arch: string
      /** 运行时读到的版本（打包后 package.json）：与 version 对照可发现漂移 */
      runtimeVersion: string
    }>,
  /** 手动检查更新（主进程请求 GitHub Releases API；只读检测，不下载不安装） */
  checkForUpdates: () => ipcRenderer.invoke('app:check-update') as Promise<UpdateCheckResult>,
  /** 触发一次静默更新检查（由渲染层「更新提醒」开启时调用；结果经 onSilentUpdateCheck 推送）：
   * 自动更新未启用且「发现新版本」时主进程推送结果，供顶栏横幅展示；不下载不安装。 */
  checkSilentUpdate: () => ipcRenderer.invoke('app:check-update-silent').then(() => undefined) as Promise<void>,
  /** 订阅静默更新检查结果推送（仅「发现新版本」才推送）；返回取消订阅函数 */
  onSilentUpdateCheck: (callback: (result: UpdateCheckResult) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, result: UpdateCheckResult) => callback(result)
    ipcRenderer.on('app:update-check-result', handler)
    return () => ipcRenderer.removeListener('app:update-check-result', handler)
  },
  /** 自动更新：查询当前状态（未启用返回 disabled） */
  getAutoUpdateState: () => ipcRenderer.invoke('app:update-status') as Promise<AutoUpdateState>,
  /** 自动更新：触发一次检查（结果经状态推送 / 返回值回传） */
  checkAutoUpdate: () => ipcRenderer.invoke('app:update-check') as Promise<AutoUpdateState>,
  /** 自动更新：下载已发现的新版本（仅 available 状态有效） */
  downloadAutoUpdate: () => ipcRenderer.invoke('app:update-download') as Promise<AutoUpdateState>,
  /** 自动更新：重启并安装已下载版本（仅 downloaded 状态生效） */
  installAutoUpdate: () => ipcRenderer.invoke('app:update-install') as Promise<boolean>,
  /** 自动更新：订阅状态变化推送，返回取消订阅函数 */
  onAutoUpdateStatus: (callback: (state: AutoUpdateState) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: AutoUpdateState) => callback(state)
    ipcRenderer.on('app:update-status', handler)
    return () => ipcRenderer.removeListener('app:update-status', handler)
  },
  toggleMiniWindow: () => ipcRenderer.send('mini-window:toggle'),
  closeMiniWindow: () => ipcRenderer.send('mini-window:close'),
  /** 权威查询：迷你窗口真实可见状态（主进程为真相源，用于启动/失步时纠正渲染层镜像） */
  queryMiniWindowVisible: () =>
    ipcRenderer.invoke('mini-window:query-visible') as Promise<boolean>,
  /** 订阅主进程广播的迷你窗口可见状态变化（幂等纠正，无副作用） */
  onMiniWindowVisible: (callback: (visible: boolean) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, visible: boolean) => callback(!!visible)
    ipcRenderer.on('mini-window:visible', handler)
    return () => ipcRenderer.removeListener('mini-window:visible', handler)
  },
  /** 三态布局切换（完整 / 极简 / 迷你）：主进程统一编排窗口显隐 */
  setLayoutMode: (mode: LayoutMode) =>
    ipcRenderer.invoke('layout:set-mode', mode) as Promise<LayoutMode | null>,
  /** 订阅主进程广播的三态布局状态 */
  onLayoutState: (callback: (mode: LayoutMode) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, mode: unknown) => {
      if (mode === 'full' || mode === 'simple' || mode === 'mini') callback(mode)
    }
    ipcRenderer.on('layout:state', handler)
    return () => ipcRenderer.removeListener('layout:state', handler)
  },
  /** 通知主进程按展开/收起切换迷你窗口高度 */
  setMiniWindowExpanded: (expanded: boolean) =>
    ipcRenderer.send('mini-window:set-expanded', expanded),
  getMiniWindowPosition: () =>
    ipcRenderer.invoke('mini-window:get-position'),
  saveMiniWindowPosition: (pos: { x: number; y: number }) =>
    ipcRenderer.invoke('mini-window:save-position', pos),
  /** 桌面背景窗口：启用/关闭（主进程真相源为窗口可见状态） */
  setDesktopBackgroundEnabled: (enabled: boolean) => ipcRenderer.send('desktop-background:set-enabled', !!enabled),
  /** 权威查询：桌面背景窗口真实启用状态（主进程为真相源） */
  queryDesktopBackgroundEnabled: () =>
    ipcRenderer.invoke('desktop-background:query-enabled') as Promise<boolean>,
  /** 订阅扫描遍历进度（深层 / 多级目录遍历期间的心跳：目录数 / 已发现音频数 / 当前目录） */
  onScanTraversalProgress: (callback: (payload: { files: number; dirs: number; currentDir: string }) => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: { files: number; dirs: number; currentDir: string },
    ) => callback(payload)
    ipcRenderer.on('fs:scan-audio-progress', handler)
    return () => ipcRenderer.removeListener('fs:scan-audio-progress', handler)
  },
  /** 订阅主进程广播的桌面背景窗口状态（幂等纠正，无副作用） */
  onDesktopBackgroundVisible: (callback: (visible: boolean) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, visible: boolean) => callback(!!visible)
    ipcRenderer.on('desktop-background:visible', handler)
    return () => ipcRenderer.removeListener('desktop-background:visible', handler)
  },
  /** 桌面背景订阅：主界面是否在前台（true 时挂起壁纸层绘制，避免与主界面争抢 GPU） */
  onDesktopMainActive: (callback: (active: boolean) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, active: boolean) => callback(!!active)
    ipcRenderer.on('desktop-background:main-active', handler)
    return () => ipcRenderer.removeListener('desktop-background:main-active', handler)
  },
  /** 向迷你窗口发送音频状态更新（广播到所有窗口） */
  sendToMiniWindow: (channel: string, data: unknown) =>
    ipcRenderer.send('main:broadcast', channel, data),
  /** 监听来自主窗口或主进程的音频状态广播 */
  onAudioStateUpdate: (callback: (data: { currentTime: number; duration: number; isPlaying: boolean; volume: number; isMuted: boolean; song: Song | null; playMode?: PlayMode }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: { currentTime: number; duration: number; isPlaying: boolean; volume: number; isMuted: boolean; song: Song | null; playMode?: PlayMode }) => callback(data)
    ipcRenderer.on('audio-state:update', handler)
    return () => ipcRenderer.removeListener('audio-state:update', handler)
  },
  /** 监听音频加载失败提示（迷你窗口库外未授权文件的可行动回退提示） */
  onAudioStateError: (callback: (data: { reason: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: { reason: string }) => callback(data)
    ipcRenderer.on('audio-state:error', handler)
    return () => ipcRenderer.removeListener('audio-state:error', handler)
  },
  /** 迷你窗口 → 主窗口：转发播放控制（主进程校验动作白名单后转投主窗口执行） */
  sendAudioControl: (action: string, value?: number) =>
    ipcRenderer.send('mini:control', action, value),
  /** 迷你窗口封面点击 → 请求主进程编排「展开至主窗口播放器」过渡 */
  expandToMain: () => ipcRenderer.send('mini:expand'),
  /** 主窗口订阅：迷你播放器展开触发的导航指令（view = 目标视图） */
  onAppNavigate: (callback: (payload: { view: string; source?: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: { view: string; source?: string }) => callback(payload)
    ipcRenderer.on('app:navigate', handler)
    return () => ipcRenderer.removeListener('app:navigate', handler)
  },
  /** 迷你窗口订阅：卡片退场过渡参数（向主窗口方向位移 + 缩放 + 淡出） */
  onMiniExpanding: (callback: (payload: { dx: number; dy: number; ms: number }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: { dx: number; dy: number; ms: number }) => callback(payload)
    ipcRenderer.on('mini:expanding', handler)
    return () => ipcRenderer.removeListener('mini:expanding', handler)
  },
  /** 迷你窗口订阅：右键菜单「打开播放器主界面」（复用封面点击的展开过渡） */
  onMiniMenuExpand: (callback: () => void) => {
    const handler = () => callback()
    ipcRenderer.on('mini:menu-expand', handler)
    return () => ipcRenderer.removeListener('mini:menu-expand', handler)
  },
  /** E1 · mpv 播放引擎 */
  mpv: mpvApi,
  /** 主窗口监听来自迷你窗口的播放控制 */
  onAudioControl: (callback: (action: string, value?: number) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, action: string, value?: number) => callback(action, value)
    ipcRenderer.on('audio-control', handler)
    return () => ipcRenderer.removeListener('audio-control', handler)
  },

  // ===== 文件系统 =====
  openDirectory: (defaultPath?: string) =>
    ipcRenderer.invoke('fs:open-directory', defaultPath),
  /** 拖放的 File 对象 → 磁盘绝对路径（Electron ≥32 已移除 File.path，webUtils 是唯一合法提取通道；渲染层自造的 File 返回空串） */
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  /** 拖入目录预检 + 一次性授权令牌签发（与系统对话框同权，仍需用户确认后消费） */
  prepareDroppedDirectory: (dirPath: string) =>
    ipcRenderer.invoke('fs:prepare-dropped-directory', dirPath),
  /** 拖入音频文件校验 + 会话级授权所在目录（不写持久白名单），返回通过 / 拒绝清单 */
  prepareDroppedAudioFiles: (paths: string[]) =>
    ipcRenderer.invoke('fs:prepare-dropped-audio-files', paths),
  /** C3：显式授权目录（持久化），由渲染进程在用户确认后调用 */
  authorizeDirectory: (dirPath: string) =>
    ipcRenderer.invoke('fs:authorize-directory', dirPath),
  /** 渲染进程未捕获错误上报（落盘到 main-YYYY-MM-DD.log，生产环境唯一取证通道） */
  reportRendererError: (message: string) =>
    ipcRenderer.send('app:report-renderer-error', message),
  /** 添加文件夹前的可扫描性预检：系统目录 / 整个磁盘 / 不存在 / 不可读会被拒绝 */
  validateMusicRoot: (dirPath: string) =>
    ipcRenderer.invoke('fs:validate-music-root', dirPath),
  openFiles: (defaultPath?: string, filters?: Record<string, string[]>) =>
    ipcRenderer.invoke('fs:open-files', defaultPath, filters),
  scanAudioFiles: (folderPath: string) =>
    ipcRenderer.invoke('fs:scan-audio-files', folderPath),
  /** 取消当前窗口正在进行的目录扫描（遍历在下一个检查点收尾） */
  cancelScan: () => ipcRenderer.send('fs:cancel-scan'),
  /** 批量检查音频文件是否存在（清理已改名/已删除目录的残留条目） */
  statFiles: (paths: string[]) =>
    ipcRenderer.invoke('fs:stat-files', paths),
  readAudioHeader: (filePath: string, bytes?: number) =>
    ipcRenderer.invoke('fs:read-audio-header', filePath, bytes),
  /** 读取音频文件尾部字节（ID3v1 / APEv2 / 尾部 ID3v2：APE / AIFF / DSF 标签多在尾部） */
  readAudioTail: (filePath: string, bytes?: number) =>
    ipcRenderer.invoke('fs:read-audio-tail', filePath, bytes),
  /** 歌曲详情全量标签分析：读取头部 2MB + 尾部 128KB + 文件 stat */
  readAudioTagRegions: (filePath: string) =>
    ipcRenderer.invoke('fs:read-audio-tag-regions', filePath),
  /** 用随包 mpv 批量探测时长（WMA / APE / DSF / DFF / MKA 等 Chromium 无法解码的格式兜底） */
  probeMpvDurations: (paths: string[]) =>
    ipcRenderer.invoke('audio:probe-mpv-durations', paths),
  /**
   * 展开 CUE 分轨索引：返回每张 CUE 的虚拟曲目（音频绝对路径 + 起止秒 + 元数据）。
   * 单张解析失败返回 ok=false 条目；越权路径被过滤。
   */
  expandCues: (cuePaths: string[]) =>
    ipcRenderer.invoke('cue:expand-cues', cuePaths),
  /**
   * 用随包 mpv 导出音频片段（48kHz 立体声 16bit PCM WAV 的 ArrayBuffer，从 startSec 起 durationSec 秒）。
   * 歌词短视频原声用；越权 / mpv 缺失 / 解码失败返回 null。
   */
  extractAudioTrack: (filePath: string, startSec: number, durationSec: number) =>
    ipcRenderer.invoke('audio:extract-segment', filePath, startSec, durationSec),
  /** 读取音频文件全部字节（ArrayBuffer，供渲染侧构造 Blob objectURL 同源播放，修复 Web Audio tainted） */
  readAudioFile: (filePath: string) =>
    ipcRenderer.invoke('fs:read-audio-file', filePath),

  /**
   * 监听文件系统变更事件（chokidar 监控广播）。
   * 主进程在已授权目录发生音频文件新增/删除/变更时，按可配置去抖窗口聚合后广播，
   * 载荷携带 detectedAt/emittedAt 供渲染侧校验 100ms 端到端时限。
   * 返回清理函数，调用后停止监听。
   */
  onFsChanged: (
    callback: (payload: {
      added: string[]
      removed: string[]
      changed: string[]
      detectedAt: number
      emittedAt: number
    }) => void
  ) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: {
        added: string[]
        removed: string[]
        changed: string[]
        detectedAt: number
        emittedAt: number
      },
    ) => callback(payload)
    ipcRenderer.on('fs:changed', handler)
    return () => ipcRenderer.removeListener('fs:changed', handler)
  },

  /** 数据治理：把实时采集参数（去抖 / 稳定阈值 / 单批上限）下发主进程 */
  configureRealtimeSync: (config: RealtimeWatcherConfig) =>
    ipcRenderer.invoke('data:configure-realtime', config),

  // ===== 数据一致性定时巡检（D6）=====
  /** 监听主进程定时巡检请求（每 30min 一次），收到后由渲染侧运行校验 */
  onInspectRun: (callback: () => void) => {
    const handler = () => callback()
    ipcRenderer.on('inspect:run', handler)
    return () => ipcRenderer.removeListener('inspect:run', handler)
  },
  /** 向主进程回传巡检结果（主进程负责日志与超阈值告警） */
  reportInspectResult: (result: ValidationResult) => ipcRenderer.invoke('inspect:result', result),
  /** 监听主进程超阈值告警（孤儿 / 封面失效超过阈值） */
  onInspectAlert: (callback: (result: ValidationResult) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, result: ValidationResult) => callback(result)
    ipcRenderer.on('inspect:alert', handler)
    return () => ipcRenderer.removeListener('inspect:alert', handler)
  },

  // ===== 托盘事件 =====
  // 通道名 → action 在 preload 侧派生：主进程（tray.ts 菜单 / index.ts 全局快捷键）
  // 只发通道名（tray:prev 等）不携带 payload，旧实现从 IPC 第二参数取 action 恒为
  // undefined → handleTrayOrShortcut(undefined) 落空，表现为「通知栏右键 播放/上一首/
  // 下一首 全部无反应」（迷你窗口 audio-control 通道带 payload，故不受此缺陷影响）。
  onTrayAction: (callback: (action: string) => void) => {
    const hPlayPause = () => callback('play-pause')
    const hPrev = () => callback('prev')
    const hNext = () => callback('next')
    ipcRenderer.on('tray:play-pause', hPlayPause)
    ipcRenderer.on('tray:prev', hPrev)
    ipcRenderer.on('tray:next', hNext)
    // 返回清理函数（引用须与 on 时一致，否则 removeListener 不生效）
    return () => {
      ipcRenderer.removeListener('tray:play-pause', hPlayPause)
      ipcRenderer.removeListener('tray:prev', hPrev)
      ipcRenderer.removeListener('tray:next', hNext)
    }
  },
  setTrayPlayingState: (isPlaying: boolean) =>
    ipcRenderer.send('tray:set-playing', isPlaying),

  /** R13：主窗口最大化态拉取（标题栏挂载时同步真实状态） */
  getWindowMaximized: () => ipcRenderer.invoke('window:get-maximized'),

  /** R13：主窗口最大化态广播（maximize/unmaximize 时翻转标题栏图标） */
  onMaximizedChange: (callback: (maximized: boolean) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, maximized: boolean) => callback(maximized)
    ipcRenderer.on('window:maximized-change', handler)
    return () => { ipcRenderer.removeListener('window:maximized-change', handler) }
  },

  /** R10：主进程全局快捷键注册结果拉取（设置页挂载时调用，避免广播时序丢失） */
  getShortcutRegisterResults: () => ipcRenderer.invoke('shortcut:get-register-results'),

  /** R10：主进程全局快捷键注册结果回报（设置页展示「被占用 / 注册失败」） */
  onShortcutRegisterResults: (callback: (results: Array<{ label: string; ok: boolean; primary: string; fallback: string | null }>) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, results: Array<{ label: string; ok: boolean; primary: string; fallback: string | null }>) => callback(results)
    ipcRenderer.on('shortcut:register-results', handler)
    return () => { ipcRenderer.removeListener('shortcut:register-results', handler) }
  },

  // ===== 应用事件 =====
  /** 由操作系统转交的音频文件（双击文件关联、命令行参数），统一以数组形式投递 */
  onOpenFiles: (callback: (paths: string[]) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, paths: string[]) => callback(paths)
    ipcRenderer.on('app:open-files', handler)
    return () => ipcRenderer.removeListener('app:open-files', handler)
  },
  /** 由操作系统转交的 .lrc 歌词文件（双击文件关联），走歌词页分流 */
  onOpenLyricFiles: (callback: (paths: string[]) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, paths: string[]) => callback(paths)
    ipcRenderer.on('app:open-lyric', handler)
    return () => ipcRenderer.removeListener('app:open-lyric', handler)
  },

  // ===== 启动偏好（主进程为真相源） =====
  getLaunchPrefs: () => ipcRenderer.invoke('launch-prefs:get'),
  setLaunchPrefs: (patch: Partial<LaunchPrefs>) => ipcRenderer.invoke('launch-prefs:set', patch),

  /** 渲染层监听注册完成，主进程据此投递冷启动暂存的关联文件 */
  notifyRendererReady: () => ipcRenderer.send('app:renderer-ready'),
  /** 启动上下文：是否由外部文件（文件关联/命令行）唤起，用于跳过欢迎页 */
  getLaunchContext: () => ipcRenderer.invoke('app:launch-context'),

  // ===== 全局快捷键事件 =====
  // 同托盘事件：主进程（index.ts registerShortcuts）只发通道名不带 payload，
  // action 由通道后缀在 preload 侧派生，避免从缺失的 IPC 第二参数取而落空。
  onGlobalShortcut: (callback: (action: string) => void) => {
    const bind = (action: string) => () => callback(action)
    const hPlayPause = bind('play-pause')
    const hPrev = bind('prev')
    const hNext = bind('next')
    const hMute = bind('mute')
    const hVolUp = bind('volume-up')
    const hVolDown = bind('volume-down')
    ipcRenderer.on('global-shortcut:play-pause', hPlayPause)
    ipcRenderer.on('global-shortcut:prev', hPrev)
    ipcRenderer.on('global-shortcut:next', hNext)
    ipcRenderer.on('global-shortcut:mute', hMute)
    ipcRenderer.on('global-shortcut:volume-up', hVolUp)
    ipcRenderer.on('global-shortcut:volume-down', hVolDown)
    return () => {
      ipcRenderer.removeListener('global-shortcut:play-pause', hPlayPause)
      ipcRenderer.removeListener('global-shortcut:prev', hPrev)
      ipcRenderer.removeListener('global-shortcut:next', hNext)
      ipcRenderer.removeListener('global-shortcut:mute', hMute)
      ipcRenderer.removeListener('global-shortcut:volume-up', hVolUp)
      ipcRenderer.removeListener('global-shortcut:volume-down', hVolDown)
    }
  },

  // ===== 歌曲封面保存 =====
  saveSongCover: (songId: string, filePath: string) =>
    ipcRenderer.invoke('song:save-cover', { songId, filePath }),
  /** 提取内嵌封面并落盘缓存（covers/embedded/{songId}.{ext}），返回绝对路径；无封面 / 越权返回 null */
  extractEmbeddedCover: (songId: string, filePath: string) =>
    ipcRenderer.invoke('cover:extract-embedded', { songId, filePath }) as Promise<string | null>,
  /** 重命名封面（covers 副本）：封面图库「修改文件名」用；越权 / 非法扩展名返回 null */
  renameCover: (songId: string, currentCover: string, newBaseName: string) =>
    ipcRenderer.invoke('cover:rename', { songId, currentCover, newBaseName }),
  /** 保存歌曲附件（版权证书 / 签约合同）：图片 + PDF，复制到 userData/attachments/{songId}/，返回绝对路径；越权 / 非白名单 / 超 20MB 返回 null */
  saveSongAttachment: (songId: string, filePath: string, fileName?: string) =>
    ipcRenderer.invoke('song:save-attachment', { songId, filePath, fileName }) as Promise<string | null>,
  /** C-1：保存侵权取证附件（截图 / PDF）：复制到 userData/attachments/{songId}/infringement/，返回绝对路径；越权 / 非白名单 / 超 20MB 返回 null */
  saveInfringementAttachment: (songId: string, filePath: string, fileName?: string) =>
    ipcRenderer.invoke('song:save-infringement-attachment', { songId, filePath, fileName }) as Promise<string | null>,
  /** 歌曲删除级联：回收该歌曲的附件目录（userData/attachments/{songId}/，整体移除）；目录不存在静默忽略 */
  attachmentCascadeRemove: (songIds: string[]) =>
    ipcRenderer.invoke('attachment:cascade-remove', songIds) as Promise<{ removed: number }>,
  /** 打开单个歌曲附件（系统默认程序；仅 attachments 目录内图片/PDF 白名单文件，失败返回 false） */
  openAttachment: (filePath: string) =>
    ipcRenderer.invoke('attachment:open', filePath) as Promise<boolean>,
  /** 删除单个附件文件（移除取证记录时回收其附件；仅 attachments 目录内白名单文件） */
  removeAttachmentFile: (filePath: string) =>
    ipcRenderer.invoke('attachment:remove-file', filePath) as Promise<boolean>,

  // ===== 封面图库 =====
  listCovers: () => ipcRenderer.invoke('cover:list'),
  /** 删除 covers 目录内的一张封面（物理删除并级联清理全部关联引用） */
  deleteCover: (coverPath: string) => ipcRenderer.invoke('cover:delete', coverPath) as Promise<boolean>,
  /** 手动关联：复制为歌曲专有副本并登记关联、设为主封面 */
  associateCover: (coverPath: string, targetSongId: string) =>
    ipcRenderer.invoke('cover:associate', { coverPath, targetSongId }),
  /** 图库直传：把用户选择的图片复制进 covers 目录（基名保留原名），供同名自动关联 */
  uploadCoverToGallery: (filePath: string) =>
    ipcRenderer.invoke('cover:upload', { filePath }) as Promise<string | null>,

  // ===== 封面多图关联（一对多）=====
  /** 读取关联索引（可传 legacy：songId → 旧单封面基名，做首访种子合并） */
  getCoverAssociations: (legacy?: Record<string, string>) =>
    ipcRenderer.invoke('cover:get-associations', legacy),
  /** 按歌曲查询全部关联封面（按展示顺序，剔除磁盘缺失项） */
  listCoversBySong: (songId: string) => ipcRenderer.invoke('cover:list-by-song', songId),
  /** 批量添加：复制源图片为歌曲专有副本并登记关联（单批上限 20） */
  addCoversToSong: (songId: string, filePaths: string[]) =>
    ipcRenderer.invoke('cover:add-to-song', { songId, filePaths }),
  /** 从图库选择：关联 covers 目录内已有封面（不复制文件，共享引用；单批上限 50） */
  linkCoversToSong: (songId: string, files: string[]) =>
    ipcRenderer.invoke('cover:link-to-song', { songId, files }),
  /** 设默认主封面（渲染层同步 song.cover） */
  setPrimaryCover: (songId: string, file: string) =>
    ipcRenderer.invoke('cover:set-primary', { songId, file }),
  /** 重排歌曲封面展示顺序 */
  reorderSongCovers: (songId: string, files: string[]) =>
    ipcRenderer.invoke('cover:reorder', { songId, files }),
  /** 从歌曲移除一张封面关联（文件保留在图库） */
  removeCoverFromSong: (songId: string, file: string) =>
    ipcRenderer.invoke('cover:remove-from-song', { songId, file }),
  /** 歌曲删除级联：移除关联并回收零引用专有副本 */
  coverCascadeRemove: (songIds: string[]) =>
    ipcRenderer.invoke('cover:cascade-remove', songIds),

  // ===== 品牌自定义（安装后）=====
  getBranding: () => ipcRenderer.invoke('branding:get'),
  setBranding: (patch: {
    appName?: string | null
    iconPath?: string | null
    iconDataUrl?: string | null
    presetId?: string | null
  }) => ipcRenderer.invoke('branding:set', patch),
  resetBranding: () => ipcRenderer.invoke('branding:reset'),
  resetBrandingName: () => ipcRenderer.invoke('branding:reset-name'),
  resetBrandingIcon: () => ipcRenderer.invoke('branding:reset-icon'),
  /** 重新删除旧名入口并创建当前品牌名/图标的桌面与开始菜单快捷方式 */
  rebuildBrandingShortcuts: () => ipcRenderer.invoke('branding:rebuild-shortcuts'),

  /**
   * T19 被动刷新：订阅品牌变更广播。主进程在 branding:set / reset / 启动应用品牌后
   * 广播 'branding:changed'（携带当前生效应用名），页面内展示点据此即时跟随。
   * 返回取消订阅函数（对齐 onMiniWindowVisible 幂等纠正范式）。
   */
  onBrandingChanged: (callback: (appName: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, appName: string) => callback(typeof appName === 'string' ? appName : '')
    ipcRenderer.on('branding:changed', handler)
    return () => ipcRenderer.removeListener('branding:changed', handler)
  },

  // ===== 外链跳转（发行平台链接等，经 shell.openExternal 用系统浏览器打开，仅 http/https）=====
  openExternal: (url: string) => ipcRenderer.invoke('shell:open-external', url) as Promise<boolean>,
  /** 打开系统默认应用设置（仅 Windows；用于设为默认音频播放器） */
  openDefaultApps: () => ipcRenderer.invoke('shell:open-default-apps') as Promise<boolean>,

  /** 手动获取发行信息建议值（须经授权窗口确认后才调用） */
  fetchReleaseMetadata: (query: { url?: string; title: string; artist: string; album?: string; duration?: number }) =>
    ipcRenderer.invoke('song:fetch-release-metadata', query) as Promise<ReleaseMetadataSuggestion>,
  /** 从 Cover Art Archive 白名单下载封面到 covers 目录 */
  downloadCoverArt: (url: string, songId: string) =>
    ipcRenderer.invoke('cover:download-from-url', url, songId) as Promise<string | null>,
  /** 保存建议歌词到歌曲同目录 .lrc（已有文件跳过） */
  saveFetchedLyric: (songPath: string, text: string) =>
    ipcRenderer.invoke('lyric:save-fetched', songPath, text) as Promise<SaveFetchedLyricResult | null>,

  /** 在系统文件管理器中定位文件；路径不在授权曲库内或文件不存在时返回 false */
  showItemInFolder: (filePath: string) =>
    ipcRenderer.invoke('shell:show-item-in-folder', filePath) as Promise<boolean>,

  /** 在系统文件管理器中打开曲库文件夹；路径不在授权曲库内或目录不存在时返回 false */
  openFolder: (dirPath: string) =>
    ipcRenderer.invoke('shell:open-folder', dirPath) as Promise<boolean>,

  // ===== 曲库快照导出（D7）=====
  /** 导出曲库快照为 JSON（保存对话框由主进程弹出），返回写入路径或 null */
  exportLibrarySnapshot: (data: LibrarySnapshotInput) =>
    ipcRenderer.invoke('library:export-snapshot', data),

  // ===== 统一数据备份/导入 =====
  /** 导出全量备份到用户选定位置（保存对话框由主进程弹出），返回写入路径或 null */
  exportBackup: (data: DataBackup) =>
    ipcRenderer.invoke('backup:export', data),
  /** 写自动备份到 userData/backups（主进程保留最近 10 份），返回是否成功 */
  writeAutoBackup: (data: DataBackup) =>
    ipcRenderer.invoke('backup:write-auto', data),
  /** 列举自动备份文件（按 mtime 降序），供查最近备份时间 */
  listAutoBackups: () =>
    ipcRenderer.invoke('backup:list-auto'),
  // ===== 插件配置 / 数据导出 =====
  /** 导出插件配置与沙盒数据到用户选定位置（保存对话框由主进程弹出），返回写入路径或 null */
  exportPluginData: (data: PluginDataPackage) =>
    ipcRenderer.invoke('plugin:export-data', data),

  // ===== 清除旧缓存（设置 → 数据维护）=====
  /** 清除可再生的旧缓存（Chromium 磁盘缓存 / 崩溃转储 / 轮转旧日志），返回被清除项与释放字节数 */
  clearOldCache: () =>
    ipcRenderer.invoke('cache:clear') as Promise<
      | { ok: boolean; chromiumCacheCleared?: boolean; removedItems?: Array<{ label: string; bytes: number }>; totalRemovedBytes?: number; error?: string }
      | null
    >,

  // ===== 歌词文件读取/写入 =====
  readLyricFile: (filePath: string) => ipcRenderer.invoke('lyric:read', filePath),
  /** 写入歌词文件（编辑保存 / 手动关联后落盘）。越权/超大载荷/写失败均返回 false。 */
  writeLyricFile: (filePath: string, text: string) =>
    ipcRenderer.invoke('lyric:write', filePath, text) as Promise<boolean>,

  // ===== 歌词金句分享卡片导出（T25）=====
  /** 保存渲染层生成的 PNG/GIF/WebM 卡片（dataURL）到用户选定路径；取消/失败返回 null */
  saveLyricCard: (dataUrl: string, meta?: { label?: string }) =>
    ipcRenderer.invoke('card:save', dataUrl, meta) as Promise<string | null>,
})

// ============================================================================
// 类型声明（供 TypeScript 使用）
// ============================================================================

declare global {
  interface Window {
    electronAPI: ElectronAPI
  }
}
