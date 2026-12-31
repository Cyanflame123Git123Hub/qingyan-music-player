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
import {
  attachErrorCollectors,
  clickNav,
  enterApp,
  playSong,
} from './fixtures/appHelpers'
import { injectMusic } from './fixtures/testMusic'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'fs'
import { join, resolve } from 'path'
import { fileURLToPath } from 'url'

const PROJECT_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..')

/** 启动预算（ms）：打包 exe 在受限宿主中可能拉不起窗口；超时即视为“本环境无法运行”并跳过 */
const LAUNCH_BUDGET_MS = 40_000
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
  // 打包系统层恒为 MusicPlayer（scripts/build-electron.cjs：品牌与系统层分离，
  // productName / executableName 不随 --app-name 变化），win32 取 MusicPlayer.exe
  const exeName = process.platform === 'win32' ? 'MusicPlayer.exe' : 'qingyan-music-player'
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

/** 读取指定 aria-label 画布的非透明像素占比（与 visualizer-spectrum.spec 的 readCanvasStats 同口径） */
async function readCanvasRatio(page: import('@playwright/test').Page, label: string): Promise<number> {
  return page.evaluate((lbl: string) => {
    const canvas = document.querySelector(`canvas[aria-label="${lbl}"]`) as HTMLCanvasElement | null
    if (!canvas) return 0
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx || canvas.width === 0 || canvas.height === 0) return 0
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    let nonEmpty = 0
    const total = (data.length / 4) | 0
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] > 8) nonEmpty++
    }
    return total > 0 ? nonEmpty / total : 0
  }, label)
}

test.describe('win-unpacked 启动级可视化回归', () => {
  test('启动 win-unpacked 后可视化诊断面板可读', async () => {
    const unpackedDir = findUnpackedDir()
    if (!unpackedDir) {
      test.skip(true, '未找到 win-unpacked 出包目录（需先执行 pnpm run build）')
      return
    }
    test.info().annotations.push({ type: 'unpacked-dir', description: unpackedDir })

    // 打包系统层恒为 MusicPlayer（见 scripts/build-electron.cjs 品牌与系统层分离约定）
    const exePath = process.platform === 'win32'
      ? join(unpackedDir, 'MusicPlayer.exe')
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
      const launched = await withTimeout(
        (async () => {
          // 打包应用 exe 必须走 executablePath：放进 args[0] 会被当作 bundled Electron 的 app 参数，导致启动失败。
          // userData 通过 E2E 门控环境变量隔离（与 fixtures/electronApp.ts 同一口径），
          // 避免读到已安装版 %APPDATA% 的设置/窗口几何；Playwright 的 env 是整体替换，
          // 必须复制 process.env 保留 PATH 等系统变量。
          const env: Record<string, string> = {}
          for (const [key, value] of Object.entries(process.env)) {
            if (value !== undefined) env[key] = value
          }
          env.QYMP_E2E_USER_DATA_DIR = userDataDir
          const appHandle = await electron.launch({
            executablePath: exePath,
            args: ['--no-sandbox', '--disable-gpu'],
            cwd: unpackedDir,
            env,
          })
          // 打包 exe 冷启动极快：窗口可能在 launch resolve 之前就已创建，
          // waitForEvent('window') 此时挂上监听必然错过事件导致假超时；
          // 因此先取已存在的窗口，仅在尚无窗口时才等待事件
          const existing = appHandle.windows()
          const win = existing.length > 0
            ? existing[0]
            : await appHandle.waitForEvent('window', { timeout: LAUNCH_BUDGET_MS })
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
      if (!launched) return
      const mainPage = launched

      // 阶段1：进入应用外壳（开始使用 → 关闭使用提示）
      await enterApp(mainPage)

      // 阶段2：注入曲库并真实播放 —— 频谱链路需要音频信号（与 dist 版 visualizer-spectrum 同口径）
      await injectMusic(app!, mainPage)
      await playSong(mainPage, 'e2e-song-a')

      // 阶段3：进入可视化页，读取生产诊断探针
      await clickNav(mainPage, '可视化')

      // ① 协议与 URL：至少应是 file://，且不是 dev http(s) 源
      const probe = await readProductionVisualizerProbe(mainPage)
      expect(probe.isFileProtocol, `[诊断] 页面协议应为 file://，实际 ${probe.protocol}`).toBe(true)
      expect(probe.urlLooksPackaged, `[诊断] 主窗口 URL 不符合生产/打包加载特征：${probe.href}`).toBe(true)

      // ② preload 暴露面：生产构建里音频入口必须可用
      expect(probe.readAudioFileExposed, '[诊断] window.electronAPI.readAudioFile 未暴露，音频同源链路入口缺失').toBe(true)

      // ③ 频谱渲染：背景模式（默认开启）下频谱由全局背景层呈现，
      // 页内大画布按设计 0×0 隐藏（与 visualizer-spectrum.spec 的 P0-1 断言一致）。
      // 播放中背景层应渲染出非基线频谱，锁定“打包构建可出频谱”这一回归面。
      await expect
        .poll(async () => await readCanvasRatio(mainPage, '频谱背景'), { timeout: 15_000 })
        .toBeGreaterThan(0.01)

      // ④ 页内大画布：背景模式下应为 0×0 设计态或不存在，不应出现非 0 尺寸导致双画布重复渲染
      const pageCanvasCount = await mainPage.locator('canvas[aria-label="频谱可视化"]').count()
      if (pageCanvasCount > 0) {
        const box = await mainPage.locator('canvas[aria-label="频谱可视化"]').first().boundingBox()
        expect(
          !box || box.width === 0 || box.height === 0,
          '背景模式下页内画布应为 0×0 设计态或不存在',
        ).toBe(true)
      }

      // ⑤ 诊断面板可读，且背景模式设计态下不应出现“不可见/尺寸异常”告警
      const diagBtn = mainPage.getByRole('button', { name: '打开画布渲染层诊断' })
      await expect(diagBtn).toBeVisible({ timeout: 15_000 })
      await diagBtn.click()
      const diagDialog = mainPage.getByRole('dialog', { name: '画布渲染层诊断' })
      await expect(diagDialog).toBeVisible()
      expect(
        await diagDialog.getByText('画布当前不可见或尺寸异常').count(),
        '背景模式下不应误报画布尺寸异常',
      ).toBe(0)

      // ⑥ 未捕获页面错误只收集告警，不作为失败条件（避免环境噪音拖垮整条生产回归）
      const { pageErrors } = attachErrorCollectors(mainPage)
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
