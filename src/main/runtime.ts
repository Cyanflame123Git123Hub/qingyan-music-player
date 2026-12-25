/**
 * 主进程运行时工具
 *
 * 提供构建产物目录、环境判断、页面地址拼接、图标路径与安全日志。
 */

import { app } from 'electron'
import { pathToFileURL } from 'url'
import { join } from 'path'
import { mkdir as fsMkdir, stat as fsStat, rename as fsRename, appendFile as fsAppendFile } from 'fs/promises'

/**
 * 安全的 webContents.send 守卫。
 *
 * Electron 中 BrowserWindow 销毁后其 webContents 进入 destroyed 态，此时调用
 * send 会抛出 "Object has been destroyed"。主进程有多处向渲染侧广播的调用点
 * （托盘菜单、全局快捷键、fs 变更、巡检、文件关联），若调用瞬间窗口恰好已销毁
 * （快速关窗 / 切换工作区 / 迷你窗口竞态），同步异常在旧实现下会直接崩掉主进程。
 * 本守卫在发送前检查 isDestroyed，窗口已销毁时静默丢弃（事件已无接收方），
 * 作为全局异常兜底之外的第一道防线。webContents 引用为可选，传 null 时直接返回。
 */
export function safeSend(
  webContents: { isDestroyed?: () => boolean; send: (channel: string, ...args: unknown[]) => void } | null | undefined,
  channel: string,
  ...args: unknown[]
): void {
  if (!webContents) return
  if (typeof webContents.isDestroyed === 'function' && webContents.isDestroyed()) return
  try {
    webContents.send(channel, ...args)
  } catch {
    // 竞态兜底：即便 isDestroyed 检查通过，发送途中窗口仍可能销毁，不崩主进程
  }
}

/**
 * 构建内嵌的应用版本（单一真源，构建期冻结）。
 *
 * vite.config 的 define 把 package.json 的 version 编译期替换进主进程 bundle，
 * 使「构建产物携带版本号」成为事实；verify-version.cjs 据此校验 dist 内嵌值
 * 与 package.json 一致（漂移 = 产物过期）。
 * 非构建上下文（vite dev / 单测 / 直接 node 运行）__APP_VERSION__ 未定义，
 * 回退到运行时 app.getVersion()（读 electron-builder 打包后的 package.json）。
 */
export function getBuildVersion(): string {
  const injected = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : ''
  if (injected) return injected
  try {
    return app.getVersion()
  } catch {
    return injected || 'unknown'
  }
}

/* 声明 vite define 注入的全局版本常量（构建期由 package.json version 冻结）。
   vite dev / 单测 / 直接运行环境下该全局未定义，typeof 守卫安全回退。 */
declare global {
  var __APP_VERSION__: string
}

/**
 * 主进程构建产物目录的绝对路径（dist/electron）。
 *
 * 不使用 __dirname：Electron 加载 asar 内 CJS 时不注入 CJS 模块作用域的
 * __dirname（Electron 用自定义模块系统加载 asar 内文件），导致 __dirname
 * 回退为 '.'，HTML/preload 路径解析到 CWD 而非 app.asar 内。
 *
 * 用 app.getAppPath()（生产=resources/app.asar，dev=项目根）拼接绝对路径：
 *   prod: E:/.../resources/app.asar/dist/electron
 *   dev:  E:/.../dist/electron
 * Electron 能透明解析 asar 路径中的文件读取，join 出的绝对路径同样可用。
 */
function resolveMainDir(): string {
  return join(app.getAppPath(), 'dist', 'electron')
}

/** 主进程构建产物目录（dist/electron 绝对路径），用于拼接 preload 与资源路径 */
export const MAIN_DIR = resolveMainDir()

export function isDev(): boolean {
  return process.env.NODE_ENV === 'development' || !app.isPackaged
}

/**
 * 渲染页面入口在源码中的目录
 *
 * dev 模式下 Vite 以项目根为 root，页面实际由 /src/renderer/<file> 提供；
 * 生产环境 vite rollupOptions.input 用绝对路径键 `src/renderer/index.html` 作输入，
 * Vite 保留目录结构，HTML 落在 dist/src/renderer/。
 */
const DEV_RENDERER_DIR = 'src/renderer'

export function getHTMLPath(filename: string): string {
  if (isDev()) {
    // 优先使用 vite-plugin-electron 注入的开发服务器地址（端口可能非 5173），
    // 去掉尾部斜杠避免拼出双斜杠；两者都没有时回退默认端口
    const devServer = (process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173').replace(/\/+$/, '')
    return `${devServer}/${DEV_RENDERER_DIR}/${filename}`
  }
  // 生产环境：HTML 在 dist/src/renderer/（vite 保留输入目录结构），
  // MAIN_DIR = app.getAppPath()/dist/electron，上级目录 dist/ 下含 src/renderer/
  // Windows 路径含反斜杠/中文，必须经 pathToFileURL 百分号编码
  return pathToFileURL(join(MAIN_DIR, '../src/renderer', filename)).href
}

/**
 * 安全日志：
 * - log：生产环境静默（调试信息，避免泄露内部细节）；
 * - warn：开发环境 console.warn；生产环境落盘为 `[WARN]`（例如「无法判定、保留条目」
 *   这类扫描/清理告警是排查数据异常的关键线索，不能只有 console）；
 * - err：开发环境 console.error；生产环境 console.error + 落盘为 `[ERROR]`。
 */
// eslint-disable-next-line no-console -- 仅开发环境生效，生产环境静默（见上方说明）
export const log = isDev() ? console.log : (() => {}) as (...args: unknown[]) => void

const MAX_LOG_SIZE = 5 * 1024 * 1024

/** 统一把任意日志参数转成可读字符串（Error 取栈，对象 JSON 化） */
function formatLogArgs(args: unknown[]): string {
  return args
    .map((a) => (a instanceof Error ? a.stack || a.message : typeof a === 'string' ? a : JSON.stringify(a)))
    .join(' ')
}

export const warn = isDev()
  ? console.warn
  : (...args: unknown[]): void => {
      appendMainLog(`[WARN] ${formatLogArgs(args)}`)
    }

/** 生产环境 error 级日志：保留 console.error + 异步落文件（按天轮转，超限旧文件加 .old） */
export const err = isDev()
  ? console.error
  : (...args: unknown[]): void => {
      const msg = formatLogArgs(args)
      console.error(msg)
      appendMainLog(`[ERROR] ${msg}`)
    }

/**
 * 启动计时专用日志：生产环境也落盘（[STARTUP] 行），不随 log 一起静默。
 * 用于量化「启动卡几秒」落在模块加载 / whenReady / 窗口创建 / 首帧哪一段。
 */
export function startupLog(...args: unknown[]): void {
  const msg = formatLogArgs(args)
  if (isDev()) {
    // eslint-disable-next-line no-console -- 开发期同步打印启动分段，便于实时观察
    console.log(msg)
  }
  void appendMainLog(`[STARTUP] ${msg}`)
}

async function appendMainLog(msg: string): Promise<void> {
  try {
    const day = new Date().toISOString().slice(0, 10)
    const logDir = join(app.getPath('userData'), 'logs')
    await fsMkdir(logDir, { recursive: true })
    const file = join(logDir, `main-${day}.log`)
    let st: import('fs').Stats | null = null
    try {
      st = await fsStat(file)
    } catch {
      st = null
    }
    if (st && st.size > MAX_LOG_SIZE) {
      // 超限轮转：旧文件改名 .old（不阻塞，失败静默）
      await fsRename(file, file + '.old').catch(() => {})
    }
    await fsAppendFile(file, new Date().toISOString() + ' ' + msg + '\n')
  } catch {
    // 取证通道非关键路径，落盘失败静默
  }
}

/**
 * 获取应用图标路径（用于任务栏 setIcon）
 * dev: dist/electron/../../assets/build/icon.ico
 * prod: resources/app.asar.unpacked/assets/build/icon.ico（asarUnpack）
 */
export function getTaskbarIconPath(): string {
  const resourcesPath = process.resourcesPath || app.getAppPath()
  return isDev()
    ? join(MAIN_DIR, '../../assets/build/icon.ico')
    : join(resourcesPath, 'app.asar.unpacked', 'assets', 'build', 'icon.ico')
}

/**
 * 获取托盘图标路径
 * dev: dist/electron/../../assets/tray/*.png
 * prod: resources/app.asar.unpacked/assets/tray/*.png（asarUnpack）
 */
export function getTrayIconPath(fileName: string): string {
  const resourcesPath = process.resourcesPath || app.getAppPath()
  return isDev()
    ? join(MAIN_DIR, '../../assets/tray', fileName)
    : join(resourcesPath, 'app.asar.unpacked', 'assets', 'tray', fileName)
}
