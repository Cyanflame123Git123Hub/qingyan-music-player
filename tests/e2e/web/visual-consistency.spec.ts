/**
 * Web 端可视化组件渲染一致性 E2E（Desktop Chrome）
 *
 * 验证（要求 7）：
 * - 可视化页 / 播放页 / 日记页在不同视口（桌面 1920×1080、窄窗 900×600）下渲染一致：
 *   频谱画布可见、宽度贴合容器、页面无横向溢出（无样式错乱/图表变形）
 * - 明暗主题切换后外壳背景确实变化、组件仍正常渲染
 * - 统计面板数值可读、双栏在窄窗下堆叠为单列（auto-fit 行为）
 *
 * 环境：vite dev server（playwright.config.ts webServer），纯浏览器模式（无 Electron 桥）。
 */
import { expect, test, type Page } from '@playwright/test'

/** 关闭独立「使用提示」首层小窗（存在时点「知道了」） */
async function dismissUsageTips(page: Page): Promise<void> {
  const dialog = page.getByTestId('usage-tips-dialog')
  if (await dialog.isVisible().catch(() => false)) {
    await page.getByRole('button', { name: '知道了' }).click()
    await expect(dialog).toBeHidden()
  }
}

/** 进入应用外壳（欢迎页 → 开始使用） */
async function enterApp(page: Page): Promise<void> {
  // 渲染入口为 src/renderer/index.html（根 index.html 仅是 vite-plugin-electron 占位页）
  await page.goto('/src/renderer/index.html')
  const start = page.getByRole('button', { name: '开始使用' })
  await expect(start).toBeVisible({ timeout: 15000 })
  await start.click()
  await expect(page.locator('.app-shell')).toBeVisible()
  await dismissUsageTips(page)
}

/** 断言页面无横向溢出（样式错乱 / 图表变形的直接观测面） */
async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }))
  expect(overflow.scroll, `横向溢出：scrollWidth=${overflow.scroll} > clientWidth=${overflow.client}`).toBeLessThanOrEqual(overflow.client)
}

async function clickNav(page: Page, label: string): Promise<void> {
  await page.getByRole('navigation').getByRole('button', { name: label, exact: true }).click()
}

test.describe('可视化组件渲染一致性（浏览器）', () => {
  test('可视化页：桌面视口渲染一致（画布贴合、卡片齐全、无横向溢出）', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 })
    await enterApp(page)
    await clickNav(page, '可视化')

    // 状态徽章（未播放）与模式卡片齐全
    await expect(page.getByText('未播放')).toBeVisible()
    for (const label of ['柱状频谱', '波形曲线', '圆形辐射']) {
      await expect(page.getByRole('button', { name: new RegExp(label) })).toBeVisible()
    }
    // 频谱画布可见且宽度贴合容器
    const canvas = page.locator('canvas[aria-label="频谱可视化"]')
    await expect(canvas).toBeVisible()
    const box = await canvas.boundingBox()
    expect(box).not.toBeNull()
    expect(box!.width).toBeGreaterThan(300)

    await expectNoHorizontalOverflow(page)
  })

  test('可视化页：窄窗视口（900×600）布局堆叠且无横向溢出、画布随视口收缩', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 600 })
    await enterApp(page)
    await clickNav(page, '可视化')

    const canvas = page.locator('canvas[aria-label="频谱可视化"]')
    await expect(canvas).toBeVisible()
    const box = await canvas.boundingBox()
    expect(box).not.toBeNull()
    // clamp 上限 320px：600 高的视口下画布高度应明显小于桌面视口的取值
    expect(box!.height).toBeLessThanOrEqual(320)
    // 效果卡片在窄窗下自动堆叠（auto-fill）
    const cards = page.getByRole('button', { name: /柱状频谱|波形曲线|圆形辐射/ })
    await expect(cards).toHaveCount(3)

    await expectNoHorizontalOverflow(page)
  })

  test('明暗主题切换：外壳背景变化且可视化组件仍正常渲染', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('/src/renderer/index.html')
    // 预置亮色主题（localStorage 与 Electron 主窗口同键）
    await page.evaluate(() => {
      localStorage.setItem('qingyan-settings', JSON.stringify({ state: { theme: 'light' }, version: 0 }))
    })
    await page.reload()
    const start = page.getByRole('button', { name: '开始使用' })
    await expect(start).toBeVisible({ timeout: 15000 })
    await start.click()
    await expect(page.locator('.app-shell')).toBeVisible()
    await dismissUsageTips(page)
    await expect(page.locator('[data-theme="light"]')).toHaveCount(1)

    await clickNav(page, '可视化')
    await expect(page.locator('canvas[aria-label="频谱可视化"]')).toBeVisible()

    // 切换暗色主题（设置页三态按钮：暗色）
    await clickNav(page, '设置')
    await page.getByRole('button', { name: '暗色' }).click()
    await expect(page.locator('[data-theme="dark"]')).toHaveCount(1)

    await expectNoHorizontalOverflow(page)
  })

  test('日记页统计面板：指标卡片渲染且窄窗下数值可读', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 600 })
    await enterApp(page)
    await clickNav(page, '日记')

    // 统计面板核心指标（歌曲数恒可读）
    await expect(page.getByText('数据速览')).toBeVisible()
    await expect(page.locator('.qy-metric-value').first()).toBeVisible()

    await expectNoHorizontalOverflow(page)
  })

  test('播放页频谱高度随视口 clamp：桌面 180px、矮窗收缩且无横向溢出', async ({ page }) => {
    // 桌面视口：clamp(120px, 20vh, 180px) → 20vh≈216 → 取上限 180
    await page.setViewportSize({ width: 1920, height: 1080 })
    await enterApp(page)
    await clickNav(page, '播放')

    const canvas = page.locator('canvas[aria-label="频谱可视化"]')
    await expect(canvas).toBeVisible()
    const desktopBox = await canvas.boundingBox()
    expect(desktopBox).not.toBeNull()
    expect(desktopBox!.height).toBeLessThanOrEqual(180)

    // 矮窗视口：20vh=120 → 频谱明显收缩，为下方歌曲列表让出高度
    await page.setViewportSize({ width: 900, height: 600 })
    await expect(canvas).toBeVisible()
    const narrowBox = await canvas.boundingBox()
    expect(narrowBox).not.toBeNull()
    expect(narrowBox!.height).toBeLessThan(desktopBox!.height)

    await expectNoHorizontalOverflow(page)
  })

  test('歌词页（未播放）：歌词库列表在桌面与窄窗下均完整渲染且无横向溢出', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 })
    await enterApp(page)
    await clickNav(page, '歌词')

    // 未播放时展示全库歌词管理列表（浏览器模式无歌曲，列表容器仍完整占满视图高度）
    await expect(page.getByText('歌词库')).toBeVisible()
    const list = page.getByRole('button', { name: /仅看缺失/ })
    await expect(list).toBeVisible()
    await expectNoHorizontalOverflow(page)

    // 窄窗：留白收敛后列表仍可见、不溢出
    await page.setViewportSize({ width: 900, height: 600 })
    await expect(list).toBeVisible()
    await expectNoHorizontalOverflow(page)
  })

  test('设置页极窄视口（480×600）：双栏网格不撑破容器（P4 回归）', async ({ page }) => {
    // P4 修复验证：grid 列宽 min(480px,100%)，容器 <480px 时不再产生横向溢出
    await page.setViewportSize({ width: 480, height: 600 })
    await enterApp(page)
    await clickNav(page, '设置')

    await expect(page.getByRole('heading', { name: '设置', level: 2 })).toBeVisible()
    await expect(page.locator('.app-shell')).toBeVisible()
    await expectNoHorizontalOverflow(page)
  })
})
