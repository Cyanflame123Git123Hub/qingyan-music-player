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

async function readCanvasStats(page: Page): Promise<CanvasStats> {
  // 仅取 aria-label 精确的频谱画布（可视化页与播放页顶部频谱共用，取首个存在的）
  return page.evaluate(() => {
    const canvas = document.querySelector('canvas[aria-label="频谱可视化"]') as HTMLCanvasElement | null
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
  })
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

    // ② 全局频谱背景层存在（aria-label="频谱背景"）
    await expect(mainPage.locator('canvas[aria-label="频谱背景"]')).toBeVisible()

    // ③ 可视化页大画布（aria-label="频谱可视化"）渲染出非基线频谱
    await clickNav(mainPage, '可视化')
    const visualizerCanvas = mainPage.locator('canvas[aria-label="频谱可视化"]')
    await expect(visualizerCanvas).toBeVisible()

    // 静默基线（暂停/未出频谱）下可见像素比例极低（一条 ~1.5px 细线）；
    // 播放出频谱（柱状）后可见像素比例应显著抬升。以 >1% 作为「有效果」判据。
    await expect
      .poll(
        async () => {
          const stats = await readCanvasStats(mainPage)
          return stats.ratio
        },
        { timeout: 15000 },
      )
      .toBeGreaterThan(0.01)

    // 效果稳定：再采一次仍高于基线量级（排除首帧偶发）
    const settled = await readCanvasStats(mainPage)
    expect(settled.ratio, `播放中频谱可见像素比例 ${settled.ratio}`).toBeGreaterThan(0.01)

    expectNoPageError(pageErrors)
  })
})
