/**
 * 可视化频谱 prod 构建回归（"dev 正常、构建版看不到效果"根因锁死）
 *
 * 背景：本地音频走 Blob objectURL（同源）喂 Web Audio 图出频谱；构建版若为旧代码
 * （不含可视化优化 / Blob 同源修复）则回退 local-media://（跨源）→ 分析器恒 0 →
 * 画布只剩几乎不可见的静默基线，表现为"看不到效果"。
 *
 * 本用例在 dist 构建 + file:// 页面（与打包版同源的生产加载方式，见 electronApp.ts）
 * 下注入真实合成 WAV 并播放，端到端断言可视化画布渲染出"非基线"频谱（可见像素
 * 比例显著超过静默基线），锁死"prod 构建可出频谱"这一回归面，使旧构建问题不再静默回归。
 *
 * v2.1 新架构断言：
 * 1. 播放页不再内嵌频谱画布（已移除，改由全局背景层呈现）
 * 2. 全局频谱背景层（aria-label="频谱背景"）存在且可见
 * 3. 可视化页大画布（aria-label="频谱可视化"）渲染出非基线频谱
 */
import { expect, test } from './fixtures/electronApp'
import type { Page } from '@playwright/test'
import {
  attachErrorCollectors,
  clickNav,
  enterApp,
  expectNoPageError,
  playSong,
} from './fixtures/appHelpers'
import { injectMusic } from './fixtures/testMusic'

/** 读取频谱画布渲染统计：可见像素数 / 总像素数 / 比例 */
interface CanvasStats {
  nonEmpty: number
  total: number
  ratio: number
}

async function readCanvasStats(page: Page, ariaLabel = '频谱可视化'): Promise<CanvasStats> {
  // 按 aria-label 取目标画布（默认页内「频谱可视化」；可传「频谱背景」读全局背景层）
  const label = ariaLabel
  return page.evaluate((lbl: string) => {
    const canvas = document.querySelector(`canvas[aria-label="${lbl}"]`) as HTMLCanvasElement | null
    if (!canvas) return { nonEmpty: 0, total: 0, ratio: 0 }
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx || canvas.width === 0 || canvas.height === 0) return { nonEmpty: 0, total: 0, ratio: 0 }
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    let nonEmpty = 0
    const total = (data.length / 4) | 0
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] > 8) nonEmpty++
    }
    return { nonEmpty, total, ratio: total > 0 ? nonEmpty / total : 0 }
  }, label)
}

/** 按 aria-label 读取画布渲染统计（背景层默认） */
function readCanvasStatsByLabel(page: Page, ariaLabel: string): Promise<CanvasStats> {
  return readCanvasStats(page, ariaLabel)
}

test.describe('可视化频谱（prod 构建可见性）', () => {
  test('播放中可视化画布渲染出非基线频谱（构建版可见效果）', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)
    await playSong(mainPage, 'e2e-song-a')

    // ① 播放页内嵌频谱已移除：切到播放页，无 aria-label="频谱可视化" 的画布
    await clickNav(mainPage, '播放')
    const playerCanvasCount = await mainPage.locator('canvas[aria-label="频谱可视化"]').count()
    expect(playerCanvasCount, '播放页不应有内嵌频谱画布（已移除，改由全局背景层呈现）').toBe(0)

    // ② 全局频谱背景层存在（aria-label="频谱背景"）且可见
    const bgCanvas = mainPage.locator('canvas[aria-label="频谱背景"]')
    await expect(bgCanvas).toBeVisible()

    // ③ 背景模式（默认开启）下，频谱由全局背景层呈现；
    // 页内大画布（aria-label="频谱可视化"）按设计 0×0 隐藏，不作为可见性判据。
    // 故非基线频谱断言改在「频谱背景」画布上进行，锁定 prod 构建可出频谱这一回归面。
    await clickNav(mainPage, '可视化')
    await expect
      .poll(
        async () => {
          const stats = await readCanvasStatsByLabel(mainPage, '频谱背景')
          return stats.ratio
        },
        { timeout: 15000 },
      )
      .toBeGreaterThan(0.01)

    // 效果稳定：再采一次仍高于基线量级（排除首帧偶发）
    const settled = await readCanvasStatsByLabel(mainPage, '频谱背景')
    expect(settled.ratio, `播放中频谱背景可见像素比例 ${settled.ratio}`).toBeGreaterThan(0.01)

    // 页内大画布在背景模式下应处于隐藏/0×0 设计态（P0-1），不应误报为渲染故障
    const pageCanvas = mainPage.locator('canvas[aria-label="频谱可视化"]')
    const pageCanvasCount = await pageCanvas.count()
    if (pageCanvasCount > 0) {
      const box = await pageCanvas.first().boundingBox()
      const isHiddenByDesign = !box || box.width === 0 || box.height === 0
      expect(
        isHiddenByDesign || box === null,
        '背景模式下页内画布应为 0×0 设计态或不存在，不应出现非 0 尺寸导致双画布重复渲染',
      ).toBe(true)
    }

    expectNoPageError(pageErrors)
  })

  // 回归：画布渲染层诊断面板在两种模式下都不误报异常
  // - 背景模式（默认开）：页内画布按设计 0×0 隐藏，诊断应判为“正常设计态”，不弹红框
  // - 背景模式关：页内画布应有非零 CSS 尺寸且位于视口内，诊断不应弹异常红框
  // 守护“效果不可见”被误诊为“渲染层故障”的根因链路。
  test('可视化页画布渲染层诊断面板可读且不误报异常', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)
    await playSong(mainPage, 'e2e-song-a')

    await clickNav(mainPage, '可视化')

    // 画布渲染层诊断收进页头「诊断」按钮，点击弹窗查看（无论背景模式开/关、音频是否有信号）
    const diagBtn = mainPage.getByRole('button', { name: '打开画布渲染层诊断' })
    await expect(diagBtn).toBeVisible({ timeout: 15000 })
    await diagBtn.click()
    const diagDialog = mainPage.getByRole('dialog', { name: '画布渲染层诊断' })
    await expect(diagDialog).toBeVisible()
    await expect(diagDialog.getByText('画布渲染层诊断')).toBeVisible()

    // 读取当前背景模式开关与画布 CSS 尺寸
    // 背景模式由诊断弹窗显式暴露 data-spectrum-bg-mode，避免用 innerHTML 猜文案导致
    // 「背景模式开但页内画布异常未隐藏」被误判为背景关而放过故障
    const probe = await mainPage.evaluate(() => {
      const canvas = document.querySelector('canvas[aria-label="频谱可视化"]') as HTMLCanvasElement | null
      const rect = canvas?.getBoundingClientRect() ?? null
      const viewportTop = window.scrollY + window.innerHeight
      const inViewport = !!rect && rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < viewportTop
      const bgModeAttr = document.querySelector('[data-qy-visualizer-diag]')?.getAttribute('data-spectrum-bg-mode') ?? null
      return { found: !!canvas, cssW: rect?.width ?? 0, cssH: rect?.height ?? 0, inViewport, bgModeAttr }
    })

    // 画布 DOM 始终挂载（display:none 不销毁节点）
    expect(probe.found, '可视化页画布未挂载（canvas[aria-label=频谱可视化] 缺失）').toBe(true)
    expect(probe.bgModeAttr, '诊断弹窗应显式声明 data-spectrum-bg-mode').toMatch(/^(on|off)$/)

    if (probe.bgModeAttr === 'on') {
      // 背景模式开：0×0 是设计态，不应出现“画布当前不可见或尺寸异常”告警
      expect(await diagDialog.getByText('画布当前不可见或尺寸异常').count(), '背景模式下不应误报画布尺寸异常').toBe(0)
      // 且应出现“已开启背景”的中性说明
      expect(await diagDialog.getByText('按设计隐藏').count()).toBeGreaterThanOrEqual(1)
    } else {
      // 背景模式关：画布应正常可见且非 0
      expect(probe.cssW, `页内画布 CSS 宽度为 0: ${JSON.stringify(probe)}`).toBeGreaterThan(0)
      expect(probe.cssH, `页内画布 CSS 高度为 0: ${JSON.stringify(probe)}`).toBeGreaterThan(0)
      expect(probe.inViewport, `页内画布不在视口: ${JSON.stringify(probe)}`).toBe(true)
      expect(await diagDialog.getByText('画布当前不可见或尺寸异常').count(), '页内画布正常时不应出现异常告警').toBe(0)
    }

    await diagDialog.getByRole('button', { name: '关闭画布渲染层诊断' }).click()
    await expect(diagDialog).toHaveCount(0)
    expectNoPageError(pageErrors)
  })

  // T12 回归守护：可视化页效果卡由 7 扩到 10（FX 特效 7 + 经典频谱 3），
  // 经典频谱分组与帮助弹窗、频谱密度滑条均渲染，锁死本轮 UI 扩展面不回归。
  test('可视化页渲染 10 种效果卡（FX + 经典分组）与帮助/密度控件', async ({ mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await clickNav(mainPage, '可视化')

    // 效果卡（FX 特效 + 经典频谱共 10 张）：按卡片标题文本命中
    const fxCard = mainPage.getByRole('button', { name: /粒子律动/ })
    const classicCard = mainPage.getByRole('button', { name: /经典频谱柱/ })
    await expect(fxCard).toBeVisible({ timeout: 15000 })
    await expect(classicCard).toBeVisible()

    // 两个分组标签（FX 特效 / 经典频谱）均在页上
    expect(await mainPage.getByText('FX 特效').count()).toBeGreaterThanOrEqual(1)
    expect(await mainPage.getByText('经典频谱').count()).toBeGreaterThanOrEqual(1)

    // 经典三效果卡：柱 / 波形 / 圆环（T12 重建引擎）
    await expect(mainPage.getByRole('button', { name: /镜像波形/ })).toBeVisible()
    await expect(mainPage.getByRole('button', { name: /圆环频谱/ })).toBeVisible()

    // 设置聚合：频谱密度滑条（range）与帮助按钮
    expect(await mainPage.getByLabel('频谱列密度').count()).toBeGreaterThanOrEqual(1)
    const helpBtn = mainPage.getByRole('button', { name: /可视化帮助/ })
    await expect(helpBtn).toBeVisible()

    // 帮助弹窗：打开后出现说明文案，关闭后消失
    await helpBtn.click()
    await expect(mainPage.getByRole('dialog', { name: '可视化帮助' })).toBeVisible()
    await expect(mainPage.getByText('可视化使用说明')).toBeVisible()
    await mainPage.getByRole('dialog', { name: '可视化帮助' }).getByRole('button', { name: '关闭帮助' }).click()
    await expect(mainPage.getByRole('dialog', { name: '可视化帮助' })).toHaveCount(0)

    expectNoPageError(pageErrors)
  })
})
