/**
 * Electron 级 E2E 测试基座
 *
 * 与 playwright.config.ts（浏览器渲染层）完全独立：本基座用 @playwright/test 的 `_electron`
 * 启动真实 Electron 主进程，断言面是「窗口 / IPC / 状态广播」而非页面像素，
 * 因此不依赖真实音频设备出声（本地与 CI 均无稳定声卡）。
 *
 * 页面加载方式：主进程未打包时 isDev() 恒为 true（见 src/main/runtime.ts），getHTMLPath 走
 * dev 分支并以 VITE_DEV_SERVER_URL 作为页面根地址。这里把它指向 dist 根目录的 file:// URL，
 * 于是主/迷你窗口直接以 file:// 加载构建产物（与生产一致）：
 * 既不起 dev server（vite dev 会自动拉起 Electron，与单实例锁冲突）。
 *
 * 生产代码仅有一处 E2E 门控（src/main/index.ts 顶部）：环境变量 QYMP_E2E_USER_DATA_DIR
 * 存在时把 userData 重定向到本目录（见下），未设置时零行为影响。
 */
import { _electron as electron, test as base } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync } from 'fs'
import { dirname, join, resolve } from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import {
  MINI_WIN_WIDTH as SHARED_MINI_WIN_WIDTH,
  MINI_WIN_HEIGHT_COLLAPSED as SHARED_MINI_WIN_HEIGHT_COLLAPSED,
  MINI_WIN_HEIGHT_EXPANDED as SHARED_MINI_WIN_HEIGHT_EXPANDED,
} from '../../../../src/shared/miniGeometry'

/** 仓库根目录（tests/e2e/electron/fixtures → 上溯四层） */
export const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')

/** 主窗口 / 迷你窗口的 URL 标识：从多窗口（含 DevTools 窗口）中区分目标窗口 */
export const MAIN_PAGE_MARKER = 'index.html'
export const MINI_PAGE_MARKER = 'mini.html'

/** 迷你窗口几何（单一真源 src/shared/miniGeometry.ts；electron-free 模块可在 node 侧导入） */
export const MINI_WIN_WIDTH = SHARED_MINI_WIN_WIDTH
export const MINI_WIN_HEIGHT_COLLAPSED = SHARED_MINI_WIN_HEIGHT_COLLAPSED
export const MINI_WIN_HEIGHT_EXPANDED = SHARED_MINI_WIN_HEIGHT_EXPANDED

/** 单条音频状态广播的强类型快照（主/迷你窗口共用同一广播结构） */
export interface AudioStateSnapshot {
  currentTime: number
  duration: number
  isPlaying: boolean
  volume: number
  isMuted: boolean
  song: { id: string; title: string } | null
}

declare global {
  interface Window {
    /** E2E：迷你窗口收到的音频状态广播 */
    __e2eAudioStates?: AudioStateSnapshot[]
    /** E2E：主窗口收到的迷你窗口播放控制 */
    __e2eControls?: Array<{ action: string; value?: number }>
  }
}

/** 主进程中某个窗口的只读快照 */
export interface WindowInfo {
  url: string
  title: string
  bounds: { x: number; y: number; width: number; height: number }
  visible: boolean
  alwaysOnTop: boolean
}

/** 越界移动后主进程回读到的位置与所属显示器工作区 */
export interface ClampProbe {
  x: number
  y: number
  width: number
  height: number
  workArea: { x: number; y: number; width: number; height: number }
}

/**
 * 构造子进程环境变量。
 *
 * Playwright 的 `_electron.launch` 传入 env 时是**整体替换**子进程环境
 * （playwright-core：`options.env ? envArrayToObject(options.env) : process.env`），
 * 因此必须自行复制 process.env，否则会丢掉 PATH 等系统变量。
 */
function buildLaunchEnv(userDataDir: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value
  }
  // 指向 dist 根目录：主进程会拼出 file://<dist>/src/renderer/<file>
  env.VITE_DEV_SERVER_URL = pathToFileURL(join(PROJECT_ROOT, 'dist')).href
  // 某些宿主 / CI 环境会设置 ELECTRON_RUN_AS_NODE=1；此时 electron.exe 以纯 Node
  // 运行，会把 Playwright 注入的 --remote-debugging-port 当成非法参数而启动失败。
  // E2E 必须运行真正的 Electron 主进程，这里显式移除该变量。
  delete env.ELECTRON_RUN_AS_NODE
  // Electron 层 userData 重定向：主进程 ready 前 setPath('userData')，使 DevToolsActivePort、
  // GPU ShaderCache、mini-pos.json 等全部写入收敛到本目录（与 --user-data-dir 双通道隔离）
  env.QYMP_E2E_USER_DATA_DIR = userDataDir
  // 无音频设备宿主：mpv 强制空音频输出，保证播放态稳定持续至曲目结束
  env.QYMP_E2E_AO_NULL = '1'
  return env
}

/** E2E 专用用户数据根目录（Chromium --user-data-dir），与真实用户配置完全隔离 */
export const E2E_USER_DATA_DIR = join(PROJECT_ROOT, '.e2e-userdata')

/**
 * 每次启动分配一个独立的 user-data 子目录。
 *
 * 全部用例曾共用同一个 --user-data-dir：前一个 Electron 实例的进程 / 磁盘缓存句柄尚未完全释放时，
 * 下一个实例会因单实例锁（ProcessSingleton 按 user-data-dir 路径加锁）或缓存锁争用而「启动即退出」，
 * 表现为 waitForWindow 超时，并会级联污染后续用例（实测整批首跑失败、重跑才通过）。
 * 按启动序号分配独立目录可从根上消除该争用，同时仍把数据限制在 .e2e-userdata/ 内。
 */
let launchSeq = 0

function createIsolatedUserDataDir(): string {
  // 用 mkdtemp 生成带随机后缀的唯一目录：仅靠 pid+seq 在跨进程/跨运行间可能撞上
  // 上次运行残留的同名目录（Windows 会复用 PID），导致 localStorage / IndexedDB
  // 串入陈旧状态（队列指向旧歌、旧设置等）污染用例。
  launchSeq++
  mkdirSync(E2E_USER_DATA_DIR, { recursive: true })
  return mkdtempSync(join(E2E_USER_DATA_DIR, `run-${process.pid}-${launchSeq}-`))
}

/**
 * 启动真实 Electron 应用（入口取 package.json 的 main：dist/electron/index.cjs）。
 *
 * extraArgs 用于模拟「文件关联冷启动」（把外部文件路径追加到命令行），
 * 或模拟 second-instance（传入与已有实例相同的 --user-data-dir）。
 */
export async function launchElectronApp(extraArgs: readonly string[] = []): Promise<ElectronApplication> {
  const userDataDir = createIsolatedUserDataDir()
  const app = await electron.launch({
    // 双通道用户数据隔离：
    // 1) --user-data-dir 隔离 Chromium 浏览器 profile（cookies / cache / 会话锁）
    // 2) QYMP_E2E_USER_DATA_DIR 让主进程 ready 前 setPath('userData')，隔离 DevToolsActivePort、
    //    GPU ShaderCache、mini-pos.json 等 Electron 层写入，同时避免受限运行环境（沙箱）
    //    拦截 %APPDATA% 写入导致主进程无法启动
    args: [
      '.',
      `--user-data-dir=${userDataDir}`,
      // 受限宿主 / 无 GPU 的 CI 环境：Electron 默认沙箱与 GPU 初始化可能直接崩溃
      // （Windows 上表现为 0x80000003）。E2E 只断言窗口与 IPC，不需要 GPU。
      '--no-sandbox',
      '--disable-gpu',
      ...extraArgs,
    ],
    cwd: PROJECT_ROOT,
    env: buildLaunchEnv(userDataDir),
  })
  // 关闭后回收本次运行的独立目录：延迟清理以避开 Windows 文件句柄释放延迟；清理失败静默忽略
  app.on('close', () => {
    const timer = setTimeout(() => {
      try {
        rmSync(userDataDir, { recursive: true, force: true })
      } catch {
        /* 清理失败不影响测试结果 */
      }
    }, 500)
    timer.unref?.()
  })
  return app
}

/**
 * 以指定 userData 启动一个关联实例（模拟 second-instance / 文件关联热启动）。
 * 与已有实例共享 userData 时，新实例会经单实例锁把命令行转交已有实例后自行退出。
 */
export async function launchLinkedInstance(
  userDataDir: string,
  extraArgs: readonly string[]
): Promise<ElectronApplication> {
  return electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`, '--no-sandbox', '--disable-gpu', ...extraArgs],
    cwd: PROJECT_ROOT,
    env: buildLaunchEnv(userDataDir),
  })
}

/** 按页面标识等待窗口出现（主窗口/迷你窗口/DevTools 共存时按 URL 精确匹配） */
export async function waitForWindow(
  app: ElectronApplication,
  marker: string,
  timeout = 30_000
): Promise<Page> {
  const existing = app.windows().find((win) => win.url().includes(marker))
  const page = existing ?? (await app.waitForEvent('window', { predicate: (win) => win.url().includes(marker), timeout }))
  await page.waitForLoadState('domcontentloaded')
  return page
}

/**
 * 关闭所有窗口的 DevTools。
 *
 * 未打包运行 → isDev() 为真 → 主进程会在创建主/迷你窗口时自动 openDevTools()，
 * DevTools 会作为额外窗口出现在 electronApp.windows() 中并拖慢启动，
 * 故基座在拿到目标窗口后统一关闭。
 */
export function closeDevTools(app: ElectronApplication): Promise<void> {
  return app.evaluate(({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) {
      try {
        win.webContents.closeDevTools()
      } catch {
        // webContents 可能已销毁（目标快速关闭时的竞态），忽略
      }
    }
  }).catch(() => {
    // target closed：Electron 进程在 evaluate 到达前已销毁，非代码缺陷
  })
}

/** 读取主进程中匹配标识的窗口快照（不存在返回 null） */
export function readWindowInfo(
  app: ElectronApplication,
  marker: string
): Promise<WindowInfo | null> {
  return app.evaluate(({ BrowserWindow }, pageMarker: string) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes(pageMarker))
    if (!win) return null
    const [x, y] = win.getPosition()
    const [width, height] = win.getSize()
    return {
      url: win.webContents.getURL(),
      title: win.getTitle(),
      bounds: { x, y, width, height },
      visible: win.isVisible(),
      alwaysOnTop: win.isAlwaysOnTop(),
    }
  }, marker)
}

/**
 * 把窗口移动到越界坐标，等移动事件落地后回读位置与工作区。
 *
 * 用于验证 src/main/windows.ts 的拖拽边界夹紧：setPosition 到屏幕外后，
 * 主进程的 move 监听会把窗口夹回「就近显示器工作区」内。
 */
export async function moveWindowAndReadClamp(
  app: ElectronApplication,
  marker: string,
  position: { x: number; y: number }
): Promise<ClampProbe | null> {
  return app.evaluate(
    async ({ BrowserWindow, screen }, arg: { marker: string; position: { x: number; y: number } }) => {
      const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes(arg.marker))
      if (!win) return null
      win.setPosition(arg.position.x, arg.position.y)
      // move 事件是异步派发的（主进程监听在事件回调里再 setPosition 夹紧），需等其落地
      await new Promise((done) => setTimeout(done, 400))
      const [x, y] = win.getPosition()
      const [width, height] = win.getSize()
      const workArea = screen.getDisplayNearestPoint({
        x: x + Math.round(width / 2),
        y: y + Math.round(height / 2),
      }).workArea
      return { x, y, width, height, workArea }
    },
    { marker, position }
  )
}

export type ElectronFixtures = {
  electronApp: ElectronApplication
  mainPage: Page
  miniPage: Page
}

/**
 * 启动 Electron 并在确认主窗口可用后返回。
 *
 * Windows 下连续拉起 Electron 偶发进程在 debugger attach 后立即以 exitCode=1 退出
 * （用户数据目录尚未写入任何文件；同类失败此前表现为 waitForWindow 30s/60s 超时）。
 * 这里对「启动失败 / 主窗口未出现」做最多 3 次重试，每次使用全新隔离 userData，
 * 避免偶发环境故障级联污染整个 E2E 套件（如 serial describe 后续用例 did not run）。
 */
async function launchReadyApp(): Promise<ElectronApplication> {
  let lastError: unknown
  for (let attempt = 0; attempt < 3; attempt++) {
    let app: ElectronApplication | null = null
    try {
      app = await launchElectronApp()
      await waitForWindow(app, MAIN_PAGE_MARKER, 20_000)
      await closeDevTools(app)
      return app
    } catch (error) {
      lastError = error
      if (app) await app.close().catch(() => {})
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
  }
  throw lastError
}

export const test = base.extend<ElectronFixtures>({
  electronApp: async ({}, use) => {
    const app = await launchReadyApp()
    await use(app)
    await app.close()
  },

  mainPage: async ({ electronApp }, use) => {
    const page = await waitForWindow(electronApp, MAIN_PAGE_MARKER, 10_000)
    await use(page)
  },

  // 迷你窗口由主进程创建：经主窗口 preload 触发 mini-window:toggle，
  // 再等窗口出现与 preload 就绪（fixtures 惰性求值，未请求本 fixture 的用例不会创建迷你窗口）
  miniPage: async ({ electronApp, mainPage }, use) => {
    await mainPage.evaluate(() => window.electronAPI.toggleMiniWindow())
    const page = await waitForWindow(electronApp, MINI_PAGE_MARKER)
    await page.waitForFunction(() => Boolean(window.electronAPI))
    await closeDevTools(electronApp)
    await use(page)
  },
})

export { expect } from '@playwright/test'
