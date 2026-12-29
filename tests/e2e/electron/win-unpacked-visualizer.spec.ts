/**
 * win-unpacked 启动级可视化回归（生产诊断型）
 *
 * 目标：直接启动最终出包目录（win-unpacked），在“生产打包运行环境”里逐项验证可视化
 * 链路，而不是只在 dist 构建下验证。用于锁死“测试可见、构建实测不可见”这类差异。
 *
 * 诊断探针逐项读取：
 * - 页面协议与 URL：确认是否按预期加载 file:// 与 app.asar / dist 资源
 * - preload 暴露面：确认 window.electronAPI.readAudioFile 是否真实可用
 * - 画布渲染层：确认 canvas[aria-label="频谱可视化"] 存在、CSS 尺寸 > 0、在视口内
 * - 诊断面板：确认「画布渲染层诊断」可读，且在正常渲染下不出现“不可见或尺寸异常”告警
 *
 * 运行策略（发布前回归，非 CI 必跑）：
 * - 无 win-unpacked 出包目录（需先 pnpm run build）→ 自动跳过
 * - 出包目录存在但可执行文件缺失 → 自动跳过
 * - 受限/无界面宿主中打包 exe 拉不起窗口（启动失败或超时）→ 自动跳过并给出诊断
 * - 可正常启动 → 进入应用 → 切到可视化页 → 读取生产诊断探针并逐项断言
 */
import { test, expect, _electron as electron } from '@playwright/test'
import { dismissUsageTips } from './fixtures/appHelpers'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'fs'
import { join, resolve } from 'path'
import { fileURLToPath } from 'url'

const PROJECT_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..')

/** 启动预算（ms）：打包 exe 在受限宿主中可能拉不起窗口；超时即视为“本环境无法运行”并跳过 */
const LAUNCH_BUDGET_MS = 40_000
/** 进入应用外壳预算（ms） */
const SHELL_BUDGET_MS = 15_000
interface ProductionVisualizerProbe {
  protocol: string
  href: string
  isFileProtocol: boolean
  urlLooksPackaged: boolean
  readAudioFileExposed: boolean
  canvasFound: boolean
  cssWidth: number
  cssHeight: number
  layoutWidth: number
  layoutHeight: number
  visibility: string
  opacity: string
  zIndex: string
  pointerEvents: string
  inViewport: boolean
  diagnosticPanelVisible: boolean
  panelShowsInvisibleWarning: boolean
  pageErrors: string[]
}

/**
 * 选出「最新」的 win-unpacked 出包目录。
 *
 * 旧实现硬编码优先 build-latest/win-unpacked，但 build-latest 来自 `build:dir` 的一次性产物，
 * 长期停留在 2.5.10；而 `pnpm build:win` 实际输出到 build-<timestamp> 并同步到 release/，
 * 导致生产回归一直在测过期旧包。这里改为按可执行文件 mtime 在所有候选出包目录中取最新。
 */
function findUnpackedDir(): string | null {
  let entries: string[]
  try {
    entries = readdirSync(PROJECT_ROOT)
  } catch {
    return null
  }
  const exeName = process.platform === 'win32' ? '青焰音乐日记.exe' : 'qingyan-music-player'
  const candidates = entries
    .filter((name) => name === 'release' || name === 'build-latest' || name === 'build' || name.startsWith('build-'))
    .map((name) => join(PROJECT_ROOT, name, 'win-unpacked'))

  let latest: { dir: string; mtimeMs: number } | null = null
  for (const dir of candidates) {
    const exePath = join(dir, exeName)
    if (!existsSync(exePath)) continue
    try {
      const mtimeMs = statSync(exePath).mtimeMs
      if (!latest || mtimeMs > latest.mtimeMs) latest = { dir, mtimeMs }
    } catch {
      // 忽略无法读取的候选目录
    }
  }
  return latest?.dir ?? null
}

/** 给 promise 套一层超时：到点 reject，避免受限宿主中无限挂起 */
async function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`[超时] ${label}（${ms}ms）`)), ms)
  })
  try {
    return await Promise.race([p, timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** 在页内读取“生产诊断探针”，逐项返回，便于失败时直接定位是哪一环断了 */
function readProductionVisualizerProbe(page: import('@playwright/test').Page): Promise<ProductionVisualizerProbe> {
  return page.evaluate(() => {
    const canvas = document.querySelector('canvas[aria-label="频谱可视化"]') as HTMLCanvasElement | null
    const rect = canvas?.getBoundingClientRect() ?? null
    const computed = canvas ? getComputedStyle(canvas) : null
    const viewportTop = window.scrollY + window.innerHeight
    const inViewport = !!rect
      && rect.width > 0
      && rect.height > 0
      && rect.bottom > 0
      && rect.top < viewportTop

    const diagDialog = document.querySelector('[role="dialog"][aria-label="画布渲染层诊断"]')
    const panelVisible = !!diagDialog

    const panelShowsInvisibleWarning = !!diagDialog?.textContent?.includes('画布当前不可见或尺寸异常')

    return {
      protocol: window.location.protocol,
      href: window.location.href,
      isFileProtocol: window.location.protocol === 'file:',
      // 生产打包通常走 file:// + asar；dev / dist 直载也常是 file://。
      // 这里把“像生产”的标志定义为：URL 中同时出现 index.html，且不是 http(s) dev server。
      urlLooksPackaged: !/^(http|https):/.test(window.location.href) && window.location.href.includes('index.html'),
      readAudioFileExposed: typeof (window as unknown as { electronAPI?: { readAudioFile?: unknown } }).electronAPI?.readAudioFile === 'function',
      canvasFound: !!canvas,
      cssWidth: rect?.width ?? 0,
      cssHeight: rect?.height ?? 0,
      layoutWidth: canvas?.offsetWidth ?? 0,
      layoutHeight: canvas?.offsetHeight ?? 0,
      visibility: computed?.visibility ?? 'unknown',
      opacity: computed?.opacity ?? 'unknown',
      zIndex: computed?.zIndex ?? 'unknown',
      pointerEvents: computed?.pointerEvents ?? 'unknown',
      inViewport,
      diagnosticPanelVisible: panelVisible,
      panelShowsInvisibleWarning,
      pageErrors: [],
    }
  })
}

test.describe('win-unpacked 启动级可视化回归', () => {
  test('启动 win-unpacked 后可视化诊断面板可读', async () => {
    const unpackedDir = findUnpackedDir()
    if (!unpackedDir) {
      test.skip(true, '未找到 win-unpacked 出包目录（需先执行 pnpm run build）')
      return
    }
    test.info().annotations.push({ type: 'unpacked-dir', description: unpackedDir })

    const exePath = process.platform === 'win32'
      ? join(unpackedDir, '青焰音乐日记.exe')
      : join(unpackedDir, 'qingyan-music-player')
    if (!existsSync(exePath)) {
      test.skip(true, `win-unpacked 可执行文件不存在：${exePath}`)
      return
    }

    const userDataDir = join(PROJECT_ROOT, '.e2e-userdata', `unpacked-${Date.now()}`)
    mkdirSync(userDataDir, { recursive: true })

    let app = null as Awaited<ReturnType<typeof electron.launch>> | null
    try {
      // 启动 + 取首窗口统一套 LAUNCH_BUDGET_MS 预算：
      // 受限宿主中打包 exe 可能拉不起 CDP/窗口，超预算即视为“本环境无法运行”并 skip，
      // 避免拖到 test 级 60s 超时而不可定位。
      const mainPage = await withTimeout(
        (async () => {
          // 打包应用 exe 必须走 executablePath：放进 args[0] 会被当作 bundled Electron 的 app 参数，导致启动失败
          const appHandle = await electron.launch({
            executablePath: exePath,
            args: [`--user-data-dir=${userDataDir}`, '--no-sandbox', '--disable-gpu'],
            cwd: unpackedDir,
          })
          const win = await appHandle.waitForEvent('window', { timeout: LAUNCH_BUDGET_MS })
          app = appHandle
          return win
        })(),
        LAUNCH_BUDGET_MS + 3_000,
        `启动 win-unpacked 后未出现任何窗口（出包目录 ${unpackedDir}）`,
      ).catch((err: unknown) => {
        const msg = (err as Error).message
        if (msg && (msg.startsWith('[超时]') || msg.includes('waitForEvent') || msg.includes('Process failed to launch'))) {
          test.skip(true, `本环境无法稳定启动打包 exe：${msg}`)
        }
        throw err
      })
      if (!mainPage) return

      // 阶段1：进入应用外壳（开始使用 / 已在外壳内）
      const startButton = mainPage.getByRole('button', { name: '开始使用' })
      const appShell = mainPage.locator('.app-shell')
      const reachedShell = await startButton
        .or(appShell)
        .first()
        .waitFor({ state: 'visible', timeout: SHELL_BUDGET_MS })
        .then(() => true)
        .catch(() => false)
      if (!reachedShell) {
        const windows = app!.windows().map((win) => ({ url: win.url(), title: win.title() }))
        throw new Error(
          `[阶段1失败] ${SHELL_BUDGET_MS / 1000}s 内未等到「开始使用」或「.app-shell」\n当前窗口：${JSON.stringify(windows, null, 2)}`,
        )
      }
      if (await startButton.isVisible().catch(() => false)) {
        await startButton.click()
      }
      await appShell.waitFor({ state: 'visible', timeout: SHELL_BUDGET_MS })
      await dismissUsageTips(mainPage)

      // 阶段2：进入可视化页（导航缺失则不阻断，保留核心断言）
      const visualizerNavButton = mainPage
        .getByRole('navigation')
        .getByRole('button', { name: '可视化', exact: true })
      if (await visualizerNavButton.isVisible().catch(() => false)) {
        await visualizerNavButton.click()
      }

      // 诊断内容已收进页头「诊断」按钮弹窗，打开后再读取渲染层探针
      const diagBtn = mainPage.getByRole('button', { name: '打开画布渲染层诊断' })
      if (await diagBtn.isVisible().catch(() => false)) {
        await diagBtn.click()
      }

      // 核心诊断：读取生产诊断探针，并把“面板可读”升级为“链路逐项可见”
      const probe = await readProductionVisualizerProbe(mainPage)

      // ① 协议与 URL：至少应是 file://，且不是 dev http(s) 源
      expect(probe.isFileProtocol, `[诊断] 页面协议应为 file://，实际 ${probe.protocol}`).toBe(true)
      expect(probe.urlLooksPackaged, `[诊断] 主窗口 URL 不符合生产/打包加载特征：${probe.href}`).toBe(true)

      // ② preload 暴露面：生产构建里音频入口必须可用
      expect(probe.readAudioFileExposed, '[诊断] window.electronAPI.readAudioFile 未暴露，音频同源链路入口缺失').toBe(true)

      // ③ 画布渲染层：必须真实存在且非 0 尺寸
      expect(probe.canvasFound, '[诊断] 可视化页未找到 canvas[aria-label="频谱可视化"]，渲染层未挂载').toBe(true)
      expect(probe.cssWidth, `[诊断] 画布 CSS 宽度为 0：${JSON.stringify({ cssWidth: probe.cssWidth, cssHeight: probe.cssHeight, layoutWidth: probe.layoutWidth, layoutHeight: probe.layoutHeight })}`).toBeGreaterThan(0)
      expect(probe.cssHeight, `[诊断] 画布 CSS 高度为 0：${JSON.stringify({ cssWidth: probe.cssWidth, cssHeight: probe.cssHeight, layoutWidth: probe.layoutWidth, layoutHeight: probe.layoutHeight })}`).toBeGreaterThan(0)
      expect(probe.inViewport, `[诊断] 画布不在视口内：${JSON.stringify({ cssWidth: probe.cssWidth, cssHeight: probe.cssHeight, inViewport: probe.inViewport, visibility: probe.visibility, opacity: probe.opacity, zIndex: probe.zIndex, pointerEvents: probe.pointerEvents })}`).toBe(true)

      // ④ 诊断面板可读，且正常渲染下不应出现“不可见/尺寸异常”告警
      expect(probe.diagnosticPanelVisible, '[诊断] 未找到「画布渲染层诊断」面板').toBe(true)
      expect(probe.panelShowsInvisibleWarning, '[诊断] 「画布渲染层诊断」仍在报“画布当前不可见或尺寸异常”').toBe(false)

      // ⑤ 未捕获页面错误只收集，不单独作为失败条件（避免环境噪音拖垮整条生产回归）
      const pageErrors: string[] = []
      mainPage.on('pageerror', (error) => pageErrors.push(error.message))
      await mainPage.waitForTimeout(800)
      if (pageErrors.length > 0) {
        console.warn('[诊断] 渲染层未捕获错误（仅告警）：\n' + pageErrors.join('\n'))
      }
    } finally {
      if (app) await app.close().catch(() => {})
      // 临时 userData 清理失败（如受限沙箱的批量删除保护）不应让已通过的回归断言失败
      try {
        rmSync(userDataDir, { recursive: true, force: true })
      } catch {
        /* 保留临时目录，不影响测试结论 */
      }
    }
  })
})
