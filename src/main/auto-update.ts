/**
 * 自动更新控制器（electron-updater 生命周期封装）
 *
 * 默认关闭：仅当以下条件**全部**满足才启用并真正接线
 *   1) 非开发态且已打包（`app.isPackaged`）
 *   2) 运行时环境变量 `MUSIC_PLAYER_ENABLE_AUTO_UPDATE === '1'`
 *   3) `MUSIC_PLAYER_UPDATE_FEED_URL` 为 https 更新源（见 update-config.ts）
 * 任一不满足时状态恒为 `disabled`（携带原因），渲染层据此保持原手动「检查更新」链路。
 *
 * 启用后：
 * - 监听 update-available / update-not-available / download-progress / update-downloaded / error，
 *   聚合为单一 `AutoUpdateState` 推给渲染层（主进程 → 渲染层单向推送）
 * - 下载与安装由渲染层显式触发（`autoDownload = false`，不静默下载）
 * - 安装包签名校验是否生效由 update-config.ts 判定并写日志（缺 publisherName 不阻断但告警）
 *
 * 注意：不在此模块直接依赖 electron API（驱动以接口注入），便于在 vitest 中单测状态机。
 */

import * as electronUpdater from '@electron/updater'
import type { AutoUpdateState } from '../renderer/types/api'
import { resolveUpdateSecurity } from './update-config'

/** 自动更新激活判定结果（纯逻辑，可单测） */
export type AutoUpdateActivation =
  | { active: true; feedUrl: string; warnings: string[] }
  | { active: false; reason: string; warnings: string[] }

export interface AutoUpdateActivationInput {
  /** 开发态（vite dev / 未打包运行） */
  isDev: boolean
  /** Electron app.isPackaged */
  isPackaged: boolean
  /** 运行时环境变量开关：MUSIC_PLAYER_ENABLE_AUTO_UPDATE === '1' */
  envEnabled: boolean
  /** 更新源（MUSIC_PLAYER_UPDATE_FEED_URL），必须 https */
  feedUrl?: string | null
  /** 打包产物 resources/app-update.yml 内容（用于判定 publisherName 是否存在） */
  updateConfigYaml?: string | null
}

/**
 * 判定自动更新是否激活。
 * 门 1（开发态 / 未打包）→ 门 2（环境变量开关，默认关）→ 门 3（https 更新源 + 签名告警）。
 */
export function resolveAutoUpdateActivation(input: AutoUpdateActivationInput): AutoUpdateActivation {
  if (input.isDev || !input.isPackaged) {
    return { active: false, reason: '开发环境或未打包构建不启用自动更新', warnings: [] }
  }
  if (!input.envEnabled) {
    return {
      active: false,
      reason: '自动更新未开启（需设置 MUSIC_PLAYER_ENABLE_AUTO_UPDATE=1）',
      warnings: [],
    }
  }
  const decision = resolveUpdateSecurity({
    feedUrl: input.feedUrl,
    updateConfigYaml: input.updateConfigYaml,
  })
  if (!decision.enabled || !decision.feedUrl) {
    return { active: false, reason: decision.reason ?? '更新源不可用', warnings: decision.warnings }
  }
  return { active: true, feedUrl: decision.feedUrl, warnings: decision.warnings }
}

/** 下载进度事件载荷（electron-updater download-progress 子集） */
export interface AutoUpdateProgressInfo {
  percent?: number
  transferred?: number
  total?: number
}

/** electron-updater autoUpdater 的最小依赖面（生产传真实实例，测试传替身） */
export interface AutoUpdateDriver {
  setFeedURL(options: { provider: string; url: string }): void
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  on(event: string, listener: (payload: unknown) => void): unknown
  checkForUpdates(): Promise<unknown>
  downloadUpdate(): Promise<unknown>
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void
}

export interface AutoUpdateInitOptions extends AutoUpdateActivationInput {
  currentVersion: string
}

export interface AutoUpdateController {
  /** 初始化（可重复调用：重新判定激活状态并重置状态机） */
  init(options: AutoUpdateInitOptions): { state: AutoUpdateState; warnings: string[] }
  /** 设置状态变化通知（主进程用它推送到渲染层）；传 null 取消 */
  setNotifier(notifier: ((state: AutoUpdateState) => void) | null): void
  getState(): AutoUpdateState
  /** 触发检查（检查 / 下载进行中 / 已下载待安装时重入为空操作，避免冲掉已下载的安装包） */
  check(): Promise<AutoUpdateState>
  /** 下载已发现的新版本（仅 available 状态有效） */
  download(): Promise<AutoUpdateState>
  /** 重启并安装已下载版本（仅 downloaded 状态有效；失败时保持 downloaded 并写入 error，可重试） */
  install(): boolean
}

function errorMessage(e: unknown): string {
  if (e instanceof Error && e.message) return e.message
  const text = String(e ?? '').trim()
  return text === '' ? '未知错误' : text
}

export function createAutoUpdateController(driver: AutoUpdateDriver): AutoUpdateController {
  let state: AutoUpdateState = { status: 'disabled', currentVersion: '' }
  let active = false
  let listenersAttached = false
  let notifier: ((state: AutoUpdateState) => void) | null = null

  const setState = (patch: Partial<AutoUpdateState>): void => {
    state = { ...state, ...patch }
    notifier?.(state)
  }

  // 读取最新状态（避免 TS 对流控制收窄的误判：setState 内已重赋值但编译器不追踪闭包写入）
  const readState = (): AutoUpdateState => state

  const attachListeners = (): void => {
    if (listenersAttached) return
    listenersAttached = true
    driver.on('update-available', (payload) => {
      if (!active) return
      const version = (payload as { version?: string } | null)?.version
      setState({
        status: 'available',
        version: version ?? state.version,
        error: undefined,
        percent: undefined,
        transferred: undefined,
        total: undefined,
      })
    })
    driver.on('update-not-available', () => {
      if (!active) return
      setState({ status: 'not-available', error: undefined })
    })
    driver.on('download-progress', (payload) => {
      if (!active) return
      const p = (payload ?? {}) as AutoUpdateProgressInfo
      setState({
        status: 'downloading',
        percent:
          typeof p.percent === 'number'
            ? Math.max(0, Math.min(100, p.percent))
            : state.percent,
        transferred: typeof p.transferred === 'number' ? p.transferred : state.transferred,
        total: typeof p.total === 'number' ? p.total : state.total,
      })
    })
    driver.on('update-downloaded', (payload) => {
      if (!active) return
      const version = (payload as { version?: string } | null)?.version
      setState({ status: 'downloaded', version: version ?? state.version, percent: 100, error: undefined })
    })
    driver.on('error', (e) => {
      if (!active) return
      setState({ status: 'error', error: errorMessage(e) })
    })
  }

  const init = (options: AutoUpdateInitOptions): { state: AutoUpdateState; warnings: string[] } => {
    const activation = resolveAutoUpdateActivation(options)
    if (!activation.active) {
      active = false
      state = {
        status: 'disabled',
        currentVersion: options.currentVersion,
        disabledReason: activation.reason,
      }
      notifier?.(state)
      return { state, warnings: activation.warnings }
    }
    active = true
    driver.setFeedURL({ provider: 'generic', url: activation.feedUrl })
    driver.autoDownload = false
    driver.autoInstallOnAppQuit = true
    attachListeners()
    state = { status: 'idle', currentVersion: options.currentVersion }
    notifier?.(state)
    return { state, warnings: activation.warnings }
  }

  const check = async (): Promise<AutoUpdateState> => {
    if (!active) return state
    // 防重：检查中 / 下载中不重复触发（避免并发请求更新源）；已下载待安装时也不重查，保住安装包就绪态
    if (state.status === 'checking' || state.status === 'downloading' || state.status === 'downloaded') {
      return state
    }
    setState({ status: 'checking', error: undefined })
    try {
      await driver.checkForUpdates()
    } catch (e) {
      setState({ status: 'error', error: errorMessage(e) })
      return state
    }
    // 防御：个别 provider 未触发任何事件时收尾为 not-available，避免永远停在 checking
    if (readState().status === 'checking') setState({ status: 'not-available' })
    return state
  }

  const download = async (): Promise<AutoUpdateState> => {
    if (!active) return state
    if (state.status !== 'available') return state
    setState({
      status: 'downloading',
      percent: 0,
      transferred: 0,
      total: undefined,
      error: undefined,
    })
    try {
      await driver.downloadUpdate()
    } catch (e) {
      setState({ status: 'error', error: errorMessage(e) })
    }
    return state
  }

  const install = (): boolean => {
    if (!active || state.status !== 'downloaded') return false
    try {
      // 非静默 + 安装完成后自动重启，会话状态由 NSIS 安装器接管
      driver.quitAndInstall(false, true)
      return true
    } catch (e) {
      // 安装失败时安装包仍在：保持 downloaded 状态并记录原因，用户可再次点击「重启并安装」
      setState({ error: errorMessage(e) })
      return false
    }
  }

  return {
    init,
    setNotifier: (next) => {
      notifier = next
    },
    getState: () => state,
    check,
    download,
    install,
  }
}

// ============================================================================
// 单例（主进程 IPC 与启动钩子共用）
// ============================================================================

let singleton: AutoUpdateController | null = null

/** 访问属性时才实例化 electron-updater 的 autoUpdater（懒加载，导入期不触碰 electron） */
function realDriver(): AutoUpdateDriver {
  return electronUpdater.autoUpdater as unknown as AutoUpdateDriver
}

function getController(): AutoUpdateController {
  if (!singleton) singleton = createAutoUpdateController(realDriver())
  return singleton
}

/** 未初始化时的兜底状态：判定为 disabled，不触碰 electron-updater */
function uninitializedState(): AutoUpdateState {
  return { status: 'disabled', currentVersion: '', disabledReason: '自动更新尚未初始化' }
}

export function setAutoUpdateNotifier(notifier: ((state: AutoUpdateState) => void) | null): void {
  getController().setNotifier(notifier)
}

export function initAutoUpdate(options: AutoUpdateInitOptions): {
  state: AutoUpdateState
  warnings: string[]
} {
  return getController().init(options)
}

/** 查询当前状态：尚未初始化（如 IPC 测试 / 首帧前）时返回 disabled，不实例化 updater */
export function getAutoUpdateState(): AutoUpdateState {
  return singleton ? singleton.getState() : uninitializedState()
}

export function checkForAutoUpdate(): Promise<AutoUpdateState> {
  return singleton ? singleton.check() : Promise.resolve(uninitializedState())
}

export function downloadAutoUpdate(): Promise<AutoUpdateState> {
  return singleton ? singleton.download() : Promise.resolve(uninitializedState())
}

export function installAutoUpdate(): boolean {
  return singleton ? singleton.install() : false
}
