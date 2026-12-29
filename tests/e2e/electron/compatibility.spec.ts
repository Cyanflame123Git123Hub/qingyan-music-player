/**
 * 兼容性 E2E（Windows 实机 + 可模拟项）
 *
 * 覆盖：窗口尺寸边界与横向溢出、DPI/缩放、离线网络、明暗主题布局差异。
 * 所有涉及全局状态的用例末尾都恢复默认，避免污染后续用例。
 */
import { expect, test } from './fixtures/electronApp'
import { MAIN_PAGE_MARKER, readWindowInfo } from './fixtures/electronApp'
import { dismissUsageTips } from './fixtures/appHelpers'
import type { CDPSession, ElectronApplication, Page } from '@playwright/test'

/** 点击「开始使用」从欢迎页进入应用外壳 */
async function enterApp(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { name: '青焰音乐日记', level: 1 })).toBeVisible()
  await page.getByRole('button', { name: '开始使用' }).click()
  await expect(page.locator('.app-shell')).toBeVisible()
  await dismissUsageTips(page)
}

/** 挂载渲染层错误收集器（仅 pageerror 视为失败） */
function attachErrorCollectors(page: Page): { pageErrors: string[]; consoleErrors: string[] } {
  const pageErrors: string[] = []
  const consoleErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  return { pageErrors, consoleErrors }
}

/** 设置主窗口尺寸（按 MAIN_PAGE_MARKER 定位主窗口 BrowserWindow） */
async function setMainWindowSize(
  app: ElectronApplication,
  width: number,
  height: number
): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, arg: { marker: string; width: number; height: number }) => {
      const win = BrowserWindow.getAllWindows().find((w) =>
        w.webContents.getURL().includes(arg.marker)
      )
      if (!win) return
      const b = win.getBounds()
      win.setBounds({ x: b.x, y: b.y, width: arg.width, height: arg.height })
    },
    { marker: MAIN_PAGE_MARKER, width, height }
  )
}

/** 设置主窗口缩放到指定因子 */
async function setMainZoom(app: ElectronApplication, factor: number): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, arg: { marker: string; factor: number }) => {
      const win = BrowserWindow.getAllWindows().find((w) =>
        w.webContents.getURL().includes(arg.marker)
      )
      win?.webContents.setZoomFactor(arg.factor)
    },
    { marker: MAIN_PAGE_MARKER, factor }
  )
}

/** 断言文档根元素无横向溢出（容许 2px 取整误差） */
async function assertNoHorizontalOverflow(page: Page): Promise<void> {
  const dims = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }))
  expect(
    dims.scrollWidth,
    `横向溢出：scrollWidth=${dims.scrollWidth} clientWidth=${dims.clientWidth}`
  ).toBeLessThanOrEqual(dims.clientWidth + 2)
}

/** 等待主窗口尺寸生效（带 ±2px 取整容差） */
async function expectWindowSize(
  app: ElectronApplication,
  width: number,
  height: number
): Promise<void> {
  await expect
    .poll(async () => {
      const info = await readWindowInfo(app, MAIN_PAGE_MARKER)
      if (!info) return false
      return (
        Math.abs(info.bounds.width - width) <= 2 && Math.abs(info.bounds.height - height) <= 2
      )
    })
    .toBe(true)
}

test.describe('兼容性', () => {
  test('窗口尺寸边界（900×600 与 1600×1000）无横向溢出', async ({ electronApp, mainPage }) => {
    const { pageErrors, consoleErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)

    const sizes = [
      { width: 900, height: 600 },
      { width: 1600, height: 1000 },
    ]
    for (const size of sizes) {
      await setMainWindowSize(electronApp, size.width, size.height)
      await mainPage.waitForTimeout(300) // 短暂稳定延时，之后一律用 expect 同步关键状态
      await expectWindowSize(electronApp, size.width, size.height)

      await expect(mainPage.locator('.app-shell')).toBeVisible()
      await expect(mainPage.locator('.sidebar')).toBeVisible()
      await expect(mainPage.locator('main.app-main')).toBeVisible()
      await assertNoHorizontalOverflow(mainPage)
    }

    // 复原默认尺寸（1200×800）
    await setMainWindowSize(electronApp, 1200, 800)
    await expectWindowSize(electronApp, 1200, 800)

    if (consoleErrors.length > 0) console.log('[console error 记录]', consoleErrors)
    expect(pageErrors, `渲染层未捕获错误：\n${pageErrors.join('\n')}`).toEqual([])
  })

  test('DPI / 缩放 125% 下仍可见可聚焦', async ({ electronApp, mainPage }) => {
    const { pageErrors, consoleErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)

    await setMainZoom(electronApp, 1.25)
    await mainPage.waitForTimeout(300)

    await expect(mainPage.locator('.app-shell')).toBeVisible()
    // 导航到播放页并验证搜索框仍可见且可聚焦（搜索框在「全库列表」标签页内）
    await mainPage.getByRole('button', { name: '播放', exact: true }).click()
    await mainPage.locator('[data-player-tab="library"]').click()
    const search = mainPage.locator('#search-input')
    await expect(search).toBeVisible()
    await search.focus()
    await expect(search).toBeFocused()

    // 恢复缩放
    await setMainZoom(electronApp, 1)
    await mainPage.waitForTimeout(300)
    await expect(mainPage.locator('.app-shell')).toBeVisible()

    if (consoleErrors.length > 0) console.log('[console error 记录]', consoleErrors)
    expect(pageErrors, `渲染层未捕获错误：\n${pageErrors.join('\n')}`).toEqual([])
  })

  test('离线网络下应用不崩溃', async ({ mainPage }) => {
    const { pageErrors, consoleErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)

    const context = mainPage.context()
    let cdpSession: CDPSession | null = null
    let offlineApplied = false

    // 优先用 CDP 模拟断网，失败则回退 BrowserContext.setOffline
    try {
      cdpSession = await context.newCDPSession(mainPage)
      await cdpSession.send('Network.enable')
      await cdpSession.send('Network.emulateNetworkConditions', {
        offline: true,
        latency: 0,
        downloadThroughput: 0,
        uploadThroughput: 0,
      })
      offlineApplied = true
    } catch {
      cdpSession = null
    }
    if (!offlineApplied) {
      try {
        await context.setOffline(true)
        offlineApplied = true
      } catch {
        offlineApplied = false
      }
    }

    if (!offlineApplied) {
      test.skip(true, '当前环境不支持 CDP / BrowserContext 断网模拟')
      return
    }

    try {
      // 断网下应用仍可用
      await expect(mainPage.locator('.app-shell')).toBeVisible()
      await mainPage.getByRole('button', { name: '设置', exact: true }).click()
      await expect(mainPage.getByRole('heading', { name: '设置', level: 2 })).toBeVisible()
      expect(pageErrors, `断网期间渲染层未捕获错误：\n${pageErrors.join('\n')}`).toEqual([])
    } finally {
      // 恢复在线
      if (cdpSession) {
        await cdpSession.send('Network.emulateNetworkConditions', {
          offline: false,
          latency: 0,
          downloadThroughput: -1,
          uploadThroughput: -1,
        })
        await cdpSession.detach()
      } else {
        await context.setOffline(false)
      }
    }

    // 恢复在线后仍正常
    await mainPage.getByRole('button', { name: '播放', exact: true }).click()
    await expect(mainPage.locator('[data-player-tab="queue"]')).toBeVisible()
    await expect(mainPage.locator('.app-shell')).toBeVisible()

    if (consoleErrors.length > 0) console.log('[console error 记录]', consoleErrors)
    expect(pageErrors, `渲染层未捕获错误：\n${pageErrors.join('\n')}`).toEqual([])
  })

  test('明暗主题切换确实改变外壳背景色', async ({ mainPage }) => {
    const { pageErrors, consoleErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    // T21：主题三态按钮已迁出「设置 → 外观」至「个性主题」页
    await mainPage.getByRole('button', { name: '个性主题', exact: true }).click()
    await expect(mainPage.getByRole('heading', { name: '个性主题', level: 2 })).toBeVisible()

    const readTheme = () =>
      mainPage.evaluate(() => document.documentElement.getAttribute('data-theme'))
    const readShellBg = () =>
      mainPage.evaluate(() => {
        const el = document.querySelector('.app-shell')
        return el ? getComputedStyle(el).backgroundColor : ''
      })

    // 先显式切到暗色（消除持久化残留影响）并取背景色
    await mainPage.getByRole('button', { name: '暗色', exact: true }).click()
    await expect.poll(readTheme).toBe('dark')
    const darkBg = await readShellBg()

    // 切到亮色
    await mainPage.getByRole('button', { name: '亮色', exact: true }).click()
    await expect.poll(readTheme).toBe('light')
    const lightBg = await readShellBg()

    // 两种主题下外壳背景色必须不同，证明主题确实生效
    expect(darkBg).not.toBe('')
    expect(lightBg).not.toBe('')
    expect(lightBg).not.toBe(darkBg)

    // 复原默认暗色
    await mainPage.getByRole('button', { name: '暗色', exact: true }).click()
    await expect.poll(readTheme).toBe('dark')

    if (consoleErrors.length > 0) console.log('[console error 记录]', consoleErrors)
    expect(pageErrors, `渲染层未捕获错误：\n${pageErrors.join('\n')}`).toEqual([])
  })
})
