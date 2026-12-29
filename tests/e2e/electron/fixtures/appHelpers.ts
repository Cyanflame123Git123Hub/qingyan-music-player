/**
 * E2E 共享 UI helper
 *
 * 与 core-modules.spec.ts 内联的 helper 语义一致（enterApp / clickNav / 错误收集器），
 * 抽出共享供 player-control / player-edge 等真实播放链路 spec 复用。
 */
import { expect, type AudioStateSnapshot } from './electronApp'
import type { Page } from '@playwright/test'

/** 侧边栏导航项（与 Sidebar.tsx 的 aria-label 一致；日记为默认首页） */
export const NAV_LABELS = ['日记', '播放', '歌单', '音乐库', '歌词', '设置'] as const
export type NavLabel = (typeof NAV_LABELS)[number]
/** 导航标签（含 NAV_LABELS 之外的入口：个人中心 / 封面图库 / 可视化 / 个性主题 / 关于 等新视图） */
export type AnyNavLabel = NavLabel | '艺术家' | '个人中心' | '封面图库' | '可视化' | '个性主题' | '关于'

/** 关闭欢迎页后独立弹出的「使用提示」首层小窗（存在时点「知道了」） */
export async function dismissUsageTips(page: Page): Promise<void> {
  const dialog = page.getByTestId('usage-tips-dialog')
  // 首次引导点击「开始使用」时 appReady 可能尚未完成，提示窗由 appReady 驱动延迟弹出；
  // 等待其出现再关闭，避免晚到的首层模态窗拦截后续点击
  await dialog.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {})
  if (await dialog.isVisible().catch(() => false)) {
    await page.getByRole('button', { name: '知道了' }).click()
    await expect(dialog).toBeHidden()
  }
}

/** 点击「开始使用」从欢迎页进入应用外壳，并关闭独立使用提示小窗 */
export async function enterApp(page: Page): Promise<void> {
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
export function attachErrorCollectors(page: Page): { pageErrors: string[]; consoleErrors: string[] } {
  const pageErrors: string[] = []
  const consoleErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  return { pageErrors, consoleErrors }
}

/** 断言渲染层未产生未捕获错误（pageerror 为空） */
export function expectNoPageError(pageErrors: string[]): void {
  expect(pageErrors, `渲染层出现未捕获错误：\n${pageErrors.join('\n')}`).toEqual([])
}

/**
 * 点击侧边栏导航项（aria-label 精确匹配，避免与「迷你播放器」按钮歧义）。
 * 必须收敛到 navigation 作用域：暂停后播放栏出现同名「播放」按钮，
 * 全局定位会触发 strict mode violation。
 */
export async function clickNav(page: Page, label: AnyNavLabel): Promise<void> {
  // 首层使用提示窗 zIndex 2100 覆盖导航；若晚于 enterApp 挂载，就地关闭避免误判为导航失效
  const tips = page.getByTestId('usage-tips-dialog')
  if (await tips.isVisible().catch(() => false)) {
    await page.getByRole('button', { name: '知道了' }).click()
    await expect(tips).toBeHidden()
  }
  await page.getByRole('navigation').getByRole('button', { name: label, exact: true }).click()
}

/**
 * 在主窗口注册音频状态广播收集器（window.__e2eAudioStates 由 fixtures/electronApp.ts 声明）。
 * 必须在触发播放之前调用，否则会漏掉最早几帧广播。
 */
export async function attachAudioStateCollector(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__e2eAudioStates = []
    window.electronAPI.onAudioStateUpdate((data) => {
      window.__e2eAudioStates?.push(data)
    })
  })
}

/** 读取已收集的音频状态广播快照 */
export function readAudioStates(page: Page): Promise<AudioStateSnapshot[]> {
  return page.evaluate(() => window.__e2eAudioStates ?? [])
}

/** footer 播放栏内按 aria-label 找控制按钮（展开/折叠两套部件只渲染一套，first 兜底） */
export function controlButton(page: Page, label: string) {
  return page
    .locator('footer.unified-player-bar')
    .getByRole('button', { name: label, exact: true })
    .first()
}

/** 确保播放栏处于展开态（展开态才渲染音量滑块与完整控制按钮组） */
export async function ensureExpandedPlayerBar(page: Page): Promise<void> {
  // 折叠/展开按钮内联在控件行末尾（不再是 footer 直接子按钮），按 aria-label 定位
  const toggle = page
    .locator('footer.unified-player-bar')
    .getByRole('button', { name: /展开播放栏|折叠播放栏/ })
  const label = await toggle.getAttribute('aria-label')
  if (label === '展开播放栏') await toggle.click()
  await expect(toggle).toHaveAttribute('aria-label', '折叠播放栏')
}

/**
 * 播放页切到「全库列表」标签页。
 * 播放页默认落在「在播队列」标签页，搜索框 / 统计卡 / 歌曲表格行都在全库列表内，
 * 依赖这些元素的用例需先切页（data-player-tab 标记见 PlayerView）。
 */
export async function openPlayerLibraryTab(page: Page): Promise<void> {
  await page.locator('[data-player-tab="library"]').click()
  await page.locator('#search-input').waitFor({ state: 'visible' })
}

/** 进入播放视图并点击指定标题的歌曲行（不等待播放开始，供播放失败容错用例使用） */
export async function openPlayViewAndClick(page: Page, title: string): Promise<void> {
  await clickNav(page, '播放')
  await openPlayerLibraryTab(page)
  await page.getByText(title).first().click()
}

/** 进入播放视图并点击指定标题的歌曲行开始播放（footer 播放按钮翻转为「暂停」即播放已开始） */
export async function playSong(page: Page, title: string): Promise<void> {
  await openPlayViewAndClick(page, title)
  await expect(controlButton(page, '暂停')).toBeVisible({ timeout: 10000 })
}
