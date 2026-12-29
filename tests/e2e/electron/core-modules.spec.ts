/**
 * 核心模块功能 E2E
 *
 * 逐模块验证应用「可用且不崩溃」：侧边栏导航、播放页搜索、个性主题页主题三态、播放栏 EQ 按钮、
 * 播放控制栏折叠态、迷你窗口进度条、以及连续切换视图的健壮性。
 *
 * 环境事实：E2E 使用独立 userData 目录，音乐库默认为空，故断言均基于「空库」状态；
 * 本地/CI 无稳定声卡，本文件只断言 UI 与状态，不断言真实出声。
 */
import { expect, test } from './fixtures/electronApp'
import { dismissUsageTips } from './fixtures/appHelpers'
import type { Page } from '@playwright/test'

/** 侧边栏导航项（与 Sidebar.tsx 的 aria-label 一致；日记为默认首页） */
const NAV_LABELS = ['艺术家', '个人中心', '日记', '播放', '歌单', '音乐库', '歌词', '设置', '个性主题', '关于'] as const
type NavLabel = (typeof NAV_LABELS)[number]

/** 点击「开始使用」从欢迎页进入应用外壳 */
async function enterApp(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { name: '青焰音乐日记', level: 1 })).toBeVisible()
  await page.getByRole('button', { name: '开始使用' }).click()
  await expect(page.locator('.app-shell')).toBeVisible()
  await dismissUsageTips(page)
}

/**
 * 挂载渲染层错误收集器。
 *
 * Electron 开发态会打印一些无害告警，因此仅把 pageerror（未捕获异常）视为失败，
 * console error 只做记录、不断言失败，避免噪音误判。
 */
function attachErrorCollectors(page: Page): { pageErrors: string[]; consoleErrors: string[] } {
  const pageErrors: string[] = []
  const consoleErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  return { pageErrors, consoleErrors }
}

/** 断言渲染层未产生未捕获错误（pageerror 为空） */
function expectNoPageError(pageErrors: string[]): void {
  expect(pageErrors, `渲染层出现未捕获错误：\n${pageErrors.join('\n')}`).toEqual([])
}

/** 点击侧边栏导航项（aria-label 精确匹配，避免与「迷你播放器」按钮歧义） */
async function clickNav(page: Page, label: NavLabel): Promise<void> {
  await page.getByRole('button', { name: label, exact: true }).click()
}

/** 断言当前视图渲染出预期根元素/特征元素 */
async function expectViewReady(page: Page, label: NavLabel): Promise<void> {
  switch (label) {
    case '艺术家':
      // 艺术家主页：标题 + 未锁定艺术家时的空态提示（E2E 独立 userData 无锁定配置）
      await expect(page.getByRole('heading', { name: '艺术家主页', level: 2 })).toBeVisible()
      await expect(page.getByText('还没有锁定艺术家').first()).toBeVisible()
      break
    case '个人中心':
      // 个人中心：用户档案标题
      await expect(page.getByRole('heading', { name: '个人中心', level: 2 })).toBeVisible()
      break
    case '播放':
      // 播放页默认落在三标签页之首「在播队列」（在播队列 / 播放历史 / 全库列表）
      await expect(page.locator('[data-player-tab="queue"]')).toBeVisible()
      break
    case '歌单':
      // 歌单页：未选中歌单时的占位提示（空库下无歌单）
      await expect(page.getByText('选择一个歌单开始管理')).toBeVisible()
      break
    case '音乐库':
      // 音乐库空态（E2E 音乐库默认为空）
      await expect(page.getByText('音乐库为空')).toBeVisible()
      break
    case '歌词':
      // 歌词页：未播放时展示全库歌词管理列表；空库下显示「歌词库」标题 + 「曲库为空」
      await expect(page.getByText('歌词库').first()).toBeVisible()
      await expect(page.getByText('曲库为空')).toBeVisible()
      break
    case '设置':
      await expect(page.getByRole('heading', { name: '设置', level: 2 })).toBeVisible()
      break
    case '个性主题':
      // 个性主题页：标题（外观设置 + 应用品牌已迁出到此处）
      await expect(page.getByRole('heading', { name: '个性主题', level: 2 })).toBeVisible()
      break
    case '关于':
      // 关于页：标题 + 版本记录
      await expect(page.getByRole('heading', { name: '关于', level: 2 })).toBeVisible()
      break
    case '日记':
      // 日记首页：标题 + 空态（空库、无记录时显示「今天还没有听歌记录」）
      await expect(page.getByText('听歌日记').first()).toBeVisible()
      await expect(page.getByText('今天还没有听歌记录')).toBeVisible()
      break
  }
}

test.describe('核心模块功能', () => {
  test('侧边栏导航项逐个可切换且视图正确渲染', async ({ mainPage }) => {
    const { pageErrors, consoleErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)

    for (const label of NAV_LABELS) {
      await clickNav(mainPage, label)
      await expectViewReady(mainPage, label)
      // 每次导航后立刻校验未产生渲染层未捕获错误
      expectNoPageError(pageErrors)
    }

    // 设置页：三个分区三级标题（外观/EQ/播放统计/关于/应用品牌已迁出）；
    // 循环后停在最后一项「关于」，需先切回「设置」页再断言 section
    await clickNav(mainPage, '设置')
    for (const section of ['通用', '音乐文件夹', '播放设置']) {
      await expect(mainPage.getByRole('heading', { level: 3, name: section })).toBeVisible()
    }

    if (consoleErrors.length > 0) console.log('[console error 记录]', consoleErrors)
    expectNoPageError(pageErrors)
  })

  test('播放页搜索：Ctrl+K 聚焦搜索框，输入不命中文本不崩溃', async ({ mainPage }) => {
    const { pageErrors, consoleErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)

    await clickNav(mainPage, '播放')
    // 默认标签页为「在播队列」；Ctrl+K 应自动切到「全库列表」并聚焦搜索框
    await expect(mainPage.locator('[data-player-tab="queue"]')).toBeVisible()
    await mainPage.keyboard.press('Control+k')
    await expect(mainPage.locator('#search-input')).toBeVisible()
    await expect(mainPage.locator('#search-input')).toBeFocused()

    // 输入一段不可能命中的文本：列表应保持正常（空结果提示），不崩溃
    const impossible = '这是一个绝对不存在的歌曲名zzzz'
    await mainPage.locator('#search-input').fill(impossible)
    await expect(mainPage.locator('#search-input')).toHaveValue(impossible)
    // 空库 + 非空搜索词 → 空结果提示（措辞已与应用统一口径「没有符合条件的歌曲」）
    await expect(mainPage.getByText('没有符合条件的歌曲')).toBeVisible()
    await expect(mainPage.locator('.app-shell')).toBeVisible()

    if (consoleErrors.length > 0) console.log('[console error 记录]', consoleErrors)
    expectNoPageError(pageErrors)
  })

  test('个性主题页主题三态切换正确写入 data-theme', async ({ mainPage }) => {
    const { pageErrors, consoleErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await clickNav(mainPage, '个性主题')

    const readTheme = () =>
      mainPage.evaluate(() => document.documentElement.getAttribute('data-theme'))

    // 亮色
    await mainPage.getByRole('button', { name: '亮色', exact: true }).click()
    await expect.poll(readTheme).toBe('light')

    // 暗色
    await mainPage.getByRole('button', { name: '暗色', exact: true }).click()
    await expect.poll(readTheme).toBe('dark')

    // 跟随系统：data-theme 解析为 dark 或 light
    await mainPage.getByRole('button', { name: '跟随系统', exact: true }).click()
    await expect
      .poll(async () => ['dark', 'light'].includes((await readTheme()) ?? ''))
      .toBe(true)

    // 恢复默认暗色
    await mainPage.getByRole('button', { name: '暗色', exact: true }).click()
    await expect.poll(readTheme).toBe('dark')

    if (consoleErrors.length > 0) console.log('[console error 记录]', consoleErrors)
    expectNoPageError(pageErrors)
  })

  test('播放栏均衡器（EQ）按钮可点击且面板打开/关闭', async ({ mainPage }) => {
    const { pageErrors, consoleErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)

    // T11：EQ 已迁出设置页，改为底部播放栏 EQ 按钮点击弹出 EqPanel
    const eqBtn = mainPage.locator('footer.unified-player-bar').getByRole('button', { name: '均衡器' })
    await expect(eqBtn).toBeVisible()

    // 点击打开 EQ 面板（启用开关可见）
    await eqBtn.click()
    const eqToggle = mainPage.getByRole('checkbox', { name: '启用均衡器' })
    await expect(eqToggle).toBeVisible()

    // 关闭面板：点击关闭按钮后启用开关不可见
    await mainPage.getByRole('button', { name: '关闭均衡器面板' }).click()
    await expect(eqToggle).not.toBeVisible()

    if (consoleErrors.length > 0) console.log('[console error 记录]', consoleErrors)
    expectNoPageError(pageErrors)
  })

  test('播放控制栏可见且折叠/展开按钮 aria-label 翻转', async ({ mainPage }) => {
    const { pageErrors, consoleErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)

    await expect(mainPage.getByRole('region', { name: '播放控制' })).toBeVisible()

    // 折叠/展开切换按钮内联在控件行末尾（标题/aria-label 会随状态翻转）
    const toggle = mainPage
      .locator('footer.unified-player-bar')
      .getByRole('button', { name: /展开播放栏|折叠播放栏/ })
    await expect(toggle).toBeVisible()

    const before = await toggle.getAttribute('aria-label')
    expect(['折叠播放栏', '展开播放栏']).toContain(before)

    await toggle.click()
    const expectedAfter = before === '折叠播放栏' ? '展开播放栏' : '折叠播放栏'
    await expect(toggle).toHaveAttribute('aria-label', expectedAfter)

    // 再点一次复位
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-label', before ?? '')

    if (consoleErrors.length > 0) console.log('[console error 记录]', consoleErrors)
    expectNoPageError(pageErrors)
  })

  test('迷你窗口进度条控件存在', async ({ mainPage, miniPage }) => {
    const { pageErrors, consoleErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)

    // 迷你窗口进度条仅在展开态渲染：悬停播放器本体触发 mouseenter 展开
    await miniPage.locator('.mini-player').hover()
    await expect(miniPage.getByRole('slider', { name: '播放进度' })).toBeVisible()

    if (consoleErrors.length > 0) console.log('[console error 记录]', consoleErrors)
    expectNoPageError(pageErrors)
  })

  test('连续快速切换全部视图两轮不崩溃', async ({ mainPage }) => {
    const { pageErrors, consoleErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)

    for (let round = 0; round < 2; round++) {
      for (const label of NAV_LABELS) {
        await clickNav(mainPage, label)
        // 快速切换只断言外壳与主内容区仍在，详情在导航单独用例中断言
        await expect(mainPage.locator('.app-shell')).toBeVisible()
        await expect(mainPage.locator('main.app-main')).not.toBeEmpty()
      }
    }

    await expect(mainPage.locator('.app-shell')).toBeVisible()
    if (consoleErrors.length > 0) console.log('[console error 记录]', consoleErrors)
    expectNoPageError(pageErrors)
  })
})
