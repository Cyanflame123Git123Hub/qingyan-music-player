/**
 * 应用启动 smoke：主窗口创建、渲染层挂载
 *
 * 断言面为窗口与 DOM 外壳，不涉及音频播放。
 */
import { existsSync, readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { expect, test } from './fixtures/electronApp'
import { MAIN_PAGE_MARKER, readWindowInfo } from './fixtures/electronApp'

test.describe('应用启动与主窗口', () => {
  test('主窗口可见、标题与页面入口正确', async ({ electronApp, mainPage }) => {
    await expect(mainPage).toHaveTitle('青焰音乐日记')
    expect(mainPage.url()).toContain(MAIN_PAGE_MARKER)

    // 窗口在 ready-to-show（首次绘制完成）后才显示：轮询等待可见，避免与首绘时序竞态
    await expect
      .poll(async () => (await readWindowInfo(electronApp, MAIN_PAGE_MARKER))?.visible, { timeout: 5000 })
      .toBe(true)
    const info = await readWindowInfo(electronApp, MAIN_PAGE_MARKER)
    expect(info).not.toBeNull()
    // 主窗口按 windows.ts 的 1200x800 创建，且不小于 minWidth/minHeight 900x600
    expect(info?.bounds.width).toBeGreaterThanOrEqual(900)
    expect(info?.bounds.height).toBeGreaterThanOrEqual(600)
  })

  test('窗口创建到首绘前 isVisible 为 false（无空窗）', async ({ electronApp }) => {
    const userData = await electronApp.evaluate(({ app }) => app.getPath('userData'))
    const logDir = join(userData, 'logs')
    const readStartupLogs = (): string => {
      if (!existsSync(logDir)) return ''
      return readdirSync(logDir)
        .filter((name) => name.startsWith('main-') && name.endsWith('.log'))
        .map((name) => readFileSync(join(logDir, name), 'utf8'))
        .join('\n')
    }
    // startupLog 异步落盘，轮询等待显窗诊断行出现
    await expect.poll(readStartupLogs, { timeout: 5000 }).toContain('[Main] main window reveal (')
    // 窗口创建后、ready-to-show 显窗前均不可见，首绘完成才 show()
    expect(readStartupLogs()).toContain('[Main] main window created (visible=false)')
    expect(readStartupLogs()).toContain('[Main] main window reveal (visibleBeforeReveal=false, allowShow=true)')
  })

  test('渲染层完成挂载（欢迎页可见，点击「开始使用」进入应用外壳）', async ({ mainPage }) => {
    // 首启进入 AppBoot 的欢迎页（main.tsx：welcomeVisible = showWelcome && !welcomeDismissed），
    // 这一步即证明 React 已完成首次挂载并渲染出真实内容
    await expect(mainPage.getByRole('heading', { name: '青焰音乐日记', level: 1 })).toBeVisible()
    const rootText = await mainPage.locator('#root').innerText()
    expect(rootText).not.toContain('正在加载…')

    // 点击 CTA 切到 App（Shell 根节点为 .app-shell）
    await mainPage.getByRole('button', { name: '开始使用' }).click()
    await expect(mainPage.locator('.app-shell')).toBeVisible()
  })
})
