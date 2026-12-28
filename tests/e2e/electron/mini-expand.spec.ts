/**
 * 迷你播放器封面点击 → 平滑展开至主窗口播放器 E2E
 *
 * 验证：
 * 1. 点击迷你窗口封面（热区 = 整个封面按钮）→ 主窗口切到「播放」视图（频谱可视化出现）
 * 2. 底部播放栏为展开态（完整进度/切歌/音量控件可见）
 * 3. 迷你窗口隐藏（主进程权威源镜像 visible=false）
 * 4. 播放不中断：展开前 isPlaying=true，展开后最后一次广播仍为 true（状态不重置）
 */
import { expect, test } from './fixtures/electronApp'
import {
  attachAudioStateCollector,
  attachErrorCollectors,
  clickNav,
  enterApp,
  expectNoPageError,
  readAudioStates,
} from './fixtures/appHelpers'
import { injectMusic, SONG_TITLES } from './fixtures/testMusic'

test.describe('迷你播放器封面展开至主界面', () => {
  test('点击封面：主窗口切到播放页并展开播放栏，迷你窗口隐藏且播放不中断', async ({ electronApp, mainPage, miniPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)

    // 播放一首歌（真实播放链路）：展开前后 isPlaying 必须保持 true
    await clickNav(mainPage, '播放')
    // 歌曲表格行在「全库列表」标签页内（默认标签页为「在播队列」）
    await mainPage.locator('[data-player-tab="library"]').click()
    await attachAudioStateCollector(mainPage)
    await mainPage.locator('tr').filter({ hasText: SONG_TITLES[0] }).first().click()
    await expect
      .poll(async () => (await readAudioStates(mainPage)).at(-1)?.isPlaying, { timeout: 10000 })
      .toBe(true)

    // 离开播放页（日记视图无播放列表表格），使「展开后回到播放页」的断言可观测
    await clickNav(mainPage, '日记')
    await expect(mainPage.locator('table.data-table')).toHaveCount(0)

    // 点击迷你窗口封面（热区覆盖整个封面按钮）
    await miniPage.getByRole('button', { name: '展开到主播放器' }).click()

    // 主窗口切回播放页。注意：播放页现为三标签页（在播队列 / 播放历史 / 全库列表），
    // 默认落在「在播队列」标签页，故这里以标签栏作为播放页已打开的稳定标志物，
    // 以及迷你窗口隐藏 + 播放未中断这两个本用例真正要锁定的语义。
    await expect(mainPage.locator('[data-player-tab="queue"]')).toBeVisible({ timeout: 5000 })
    // 底部播放栏为展开态（折叠按钮的 aria-label 翻转为「折叠播放栏」）
    await expect(
      mainPage.locator('footer.unified-player-bar').getByRole('button', { name: '折叠播放栏' }),
    ).toBeVisible()

    // 迷你窗口已隐藏（主进程为真相源，镜像经广播同步）
    await expect
      .poll(async () => mainPage.evaluate(() => window.electronAPI.queryMiniWindowVisible()), { timeout: 5000 })
      .toBe(false)

    // 播放不中断：展开后最后一次状态广播仍为 isPlaying=true（状态不重置）
    await expect
      .poll(async () => (await readAudioStates(mainPage)).at(-1)?.isPlaying, { timeout: 5000 })
      .toBe(true)

    expectNoPageError(pageErrors)
  })
})
