/**
 * 播放器核心播放控制 + 主/迷你窗口联动的真实播放链路 E2E
 *
 * 与 core-modules.spec.ts（空库断言）互补：本文件通过 fixtures/testMusic 注入
 * 合成 WAV 走「设置页添加文件夹」真实链路入库，然后驱动真实播放，
 * 断言 UI 状态、audio-state 广播、跨窗口同步与歌词链路。
 *
 * 功能事实（侦察确认）：
 * - 项目无倍速（playbackRate）与收藏（favorite）功能，对应需求项在报告中标注「不适用」
 * - 循环模式三态：sequential（顺序）/ loop（列表循环）/ single（单曲循环）
 */
import { expect, MINI_PAGE_MARKER, readWindowInfo, test } from './fixtures/electronApp'
import type { Page } from '@playwright/test'
import {
  attachAudioStateCollector,
  attachErrorCollectors,
  clickNav,
  controlButton,
  ensureExpandedPlayerBar,
  enterApp,
  expectNoPageError,
  openPlayerLibraryTab,
  playSong,
  readAudioStates,
} from './fixtures/appHelpers'
import { injectMusic } from './fixtures/testMusic'

/**
 * 在播放栏内安装响应耗时探针：记录点击按钮的事件时间戳，
 * 以及目标按钮出现在 DOM 中的时间戳。
 */
async function installLatencyProbe(page: Page, clickLabel: string, expectLabel: string): Promise<void> {
  await page.evaluate(({ clickLabel, expectLabel }) => {
    const footer = document.querySelector('footer.unified-player-bar')
    if (!footer) throw new Error('未找到播放控制栏')
    const probe = { clickAt: 0, shownAt: 0 }
    ;(window as unknown as { __e2eLatencyProbe?: typeof probe }).__e2eLatencyProbe = probe
    footer.addEventListener(
      'click',
      (e) => {
        const btn = (e.target as HTMLElement | null)?.closest('button[aria-label]')
        if (btn?.getAttribute('aria-label') === clickLabel) probe.clickAt = performance.now()
      },
      { capture: true, once: true }
    )
    const observer = new MutationObserver(() => {
      if (probe.clickAt > 0 && footer.querySelector(`button[aria-label="${expectLabel}"]`)) {
        probe.shownAt = performance.now()
        observer.disconnect()
      }
    })
    observer.observe(footer, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['aria-label'],
    })
  }, { clickLabel, expectLabel })
}

/** 读取探针记录的应用内响应耗时（毫秒） */
async function readLatency(page: Page): Promise<number> {
  await page.waitForFunction(
    () => {
      const p = (window as unknown as { __e2eLatencyProbe?: { clickAt: number; shownAt: number } }).__e2eLatencyProbe
      return !!p && p.clickAt > 0 && p.shownAt > 0
    },
    null,
    { timeout: 1000 }
  )
  const probe = await page.evaluate(
    () => (window as unknown as { __e2eLatencyProbe?: { clickAt: number; shownAt: number } }).__e2eLatencyProbe
  )
  return probe!.shownAt - probe!.clickAt
}

test.describe('播放控制（真实播放链路）', () => {
  test('点击歌曲开始播放：按钮翻转 + 广播 isPlaying 且进度递增', async ({ electronApp, mainPage }) => {
    const { pageErrors, consoleErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)
    await attachAudioStateCollector(mainPage)
    await playSong(mainPage, 'e2e-song-a')

    // 广播链路：收到 isPlaying=true 且携带曲目信息
    await expect
      .poll(async () => {
        const states = await readAudioStates(mainPage)
        return states.filter((s) => s.isPlaying && s.song?.title === 'e2e-song-a').length
      })
      .toBeGreaterThan(0)

    // 进度递增：mpv 引擎首次起播需拉起子进程（约 1s），先等待进度真正开始推进再做采样，
    // 否则 600ms 后的采样点仍停在 load 阶段的 0，被误判为「进度不递增」
    await expect
      .poll(async () => (await readAudioStates(mainPage)).at(-1)?.currentTime ?? 0, { timeout: 15000 })
      .toBeGreaterThan(0)

    const t1 = (await readAudioStates(mainPage)).at(-1)
    await mainPage.waitForTimeout(400)
    const t2 = (await readAudioStates(mainPage)).at(-1)
    expect(t2?.currentTime ?? 0).toBeGreaterThanOrEqual(t1?.currentTime ?? 0)
    expect(t2?.currentTime ?? 0).toBeGreaterThan(0)

    if (consoleErrors.length > 0) console.log('[console error 记录]', consoleErrors)
    expectNoPageError(pageErrors)
  })

  test('播放/暂停切换响应延迟 < 200ms', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)
    await playSong(mainPage, 'e2e-song-a')

    // 播放 → 暂停：耗时只统计「按钮 click 事件 → 目标按钮渲染」的应用内响应，
    // 不把 Playwright click 的 actionability 检查、CDP 往返与 expect 轮询间隔
    // 计入 200ms 预算（这些驱动开销会使边界误报）；真实点击与可见性仍由下方断言兜底。
    await installLatencyProbe(mainPage, '暂停', '播放')
    await controlButton(mainPage, '暂停').click()
    await expect(controlButton(mainPage, '播放')).toBeVisible()
    const pauseLatency = await readLatency(mainPage)
    expect(pauseLatency, `暂停响应 ${pauseLatency.toFixed(1)}ms 应 < 200ms`).toBeLessThan(200)

    // 暂停 → 播放
    await installLatencyProbe(mainPage, '播放', '暂停')
    await controlButton(mainPage, '播放').click()
    await expect(controlButton(mainPage, '暂停')).toBeVisible()
    const resumeLatency = await readLatency(mainPage)
    expect(resumeLatency, `恢复播放响应 ${resumeLatency.toFixed(1)}ms 应 < 200ms`).toBeLessThan(200)

    expectNoPageError(pageErrors)
  })

  test('下一首 / 上一首切歌更新当前曲目', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await attachAudioStateCollector(mainPage)
    await injectMusic(electronApp, mainPage)
    await playSong(mainPage, 'e2e-song-a')

    // P1 队列修复后自动续播已生效：3s 曲目可能在准备期播完并自动切歌，
    // 先暂停冻结进度，保证「下一首」从 a 起步的时序确定性
    await controlButton(mainPage, '暂停').click()
    await expect(controlButton(mainPage, '播放')).toBeVisible()

    await ensureExpandedPlayerBar(mainPage)
    await controlButton(mainPage, '下一首').click()
    await expect
      .poll(async () => {
        const states = await readAudioStates(mainPage)
        return states.at(-1)?.song?.title ?? ''
      })
      .toBe('e2e-song-b')

    await controlButton(mainPage, '上一首').click()
    await expect
      .poll(async () => {
        const states = await readAudioStates(mainPage)
        return states.at(-1)?.song?.title ?? ''
      })
      .toBe('e2e-song-a')

    expectNoPageError(pageErrors)
  })

  test('循环模式切换：顺序 → 单曲循环 → 列表循环', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)
    await playSong(mainPage, 'e2e-song-a')
    await ensureExpandedPlayerBar(mainPage)

    const modeButton = controlButton(mainPage, '切换播放模式')
    // 顺序 → 单曲循环 → 列表循环（title 属性携带模式中文名）
    // 与 PLAY_MODES = ['sequential', 'single', 'loop', 'shuffle'] 的推进顺序一致
    await modeButton.click()
    await expect(modeButton).toHaveAttribute('title', /单曲循环/)
    await modeButton.click()
    await expect(modeButton).toHaveAttribute('title', /列表循环/)

    expectNoPageError(pageErrors)
  })

  test('音量滑块调节生效并广播', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await attachAudioStateCollector(mainPage)
    await injectMusic(electronApp, mainPage)
    await playSong(mainPage, 'e2e-song-a')
    await ensureExpandedPlayerBar(mainPage)

    await mainPage.getByRole('slider', { name: '音量调节' }).fill('0.5')
    await expect
      .poll(async () => {
        const states = await readAudioStates(mainPage)
        return states.at(-1)?.volume ?? -1
      })
      .toBeCloseTo(0.5, 1)

    expectNoPageError(pageErrors)
  })

  test('静音切换广播 isMuted', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await attachAudioStateCollector(mainPage)
    await injectMusic(electronApp, mainPage)
    await playSong(mainPage, 'e2e-song-a')
    await ensureExpandedPlayerBar(mainPage)

    await controlButton(mainPage, '静音').click()
    await expect
      .poll(async () => {
        const states = await readAudioStates(mainPage)
        return states.at(-1)?.isMuted ?? false
      })
      .toBe(true)
    // 恢复
    await controlButton(mainPage, '取消静音').click()
    await expect
      .poll(async () => {
        const states = await readAudioStates(mainPage)
        return states.at(-1)?.isMuted ?? true
      })
      .toBe(false)

    expectNoPageError(pageErrors)
  })

  test('进度条拖拽 seek：currentTime 跳变且被钳制在 [0, duration]', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await attachAudioStateCollector(mainPage)
    await injectMusic(electronApp, mainPage)
    await playSong(mainPage, 'e2e-song-a')
    await ensureExpandedPlayerBar(mainPage)

    // 主进度条是自定义 div[role=slider]（pointer 落点映射，无原生 value 可 fill），
    // 以真实指针拖拽触发 seek；先暂停排除播放推进对落点断言的干扰
    await controlButton(mainPage, '暂停').click()
    await expect(controlButton(mainPage, '播放')).toBeVisible()

    const slider = mainPage.getByRole('slider', { name: '播放进度' })
    const box = await slider.boundingBox()
    expect(box, '进度滑块应有可交互尺寸').not.toBeNull()
    const midY = box!.y + box!.height / 2
    await mainPage.mouse.move(box!.x + box!.width * 0.1, midY)
    await mainPage.mouse.down()
    await mainPage.mouse.move(box!.x + box!.width * 0.9, midY)
    await mainPage.mouse.up()

    await expect
      .poll(async () => {
        const states = await readAudioStates(mainPage)
        const s = states.at(-1)
        if (!s) return false
        return (
          s.currentTime >= 1.5 &&
          s.currentTime <= (s.duration || 3) + 0.01
        )
      })
      .toBe(true)

    expectNoPageError(pageErrors)
  })

  test('播放状态跨视图存续', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await attachAudioStateCollector(mainPage)
    await injectMusic(electronApp, mainPage)
    await playSong(mainPage, 'e2e-song-a')

    // 依次切换视图后回到播放页：播放不中断、当前曲目不变（播放器为常驻组件）
    for (const view of ['歌单', '音乐库', '歌词', '设置'] as const) {
      await clickNav(mainPage, view)
    }
    await mainPage.waitForTimeout(300)
    await clickNav(mainPage, '播放')
    await expect(controlButton(mainPage, '暂停')).toBeVisible()
    const states = await readAudioStates(mainPage)
    expect(states.at(-1)?.isPlaying).toBe(true)
    expect(states.at(-1)?.song?.title).toBe('e2e-song-a')

    expectNoPageError(pageErrors)
  })

  test('歌词自动关联同名 lrc 并渲染（无歌词文件的歌曲显示占位）', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)

    // 播放带 lrc 的 e2e-song-a → 歌词视图渲染三行
    // （各阶段先暂停：3s 曲目会播完自动续播，冻结进度保证断言对象不漂移）
    await playSong(mainPage, 'e2e-song-a')
    await controlButton(mainPage, '暂停').click()
    await expect(controlButton(mainPage, '播放')).toBeVisible()
    await clickNav(mainPage, '歌词')
    await expect(mainPage.getByText('第一句歌词')).toBeVisible({ timeout: 10000 })
    await expect(mainPage.getByText('第二句歌词')).toBeVisible()
    await expect(mainPage.getByText('第三句歌词')).toBeVisible()

    // 播放无 lrc 的 e2e-song-b → 歌词视图显示占位（守护：无歌词必须走占位态而非错误提示）
    await clickNav(mainPage, '播放')
    await playSong(mainPage, 'e2e-song-b')
    await controlButton(mainPage, '暂停').click()
    await expect(controlButton(mainPage, '播放')).toBeVisible()
    await clickNav(mainPage, '歌词')
    await expect(mainPage.getByText('暂无歌词')).toBeVisible()
    const lyricsText = await mainPage.locator('.lyrics-view').textContent()
    expect(lyricsText).not.toContain('歌词文件为空')
    expect(lyricsText).not.toContain('歌词加载失败')

    expectNoPageError(pageErrors)
  })
})

test.describe('跨窗口联动（主窗口 ↔ 迷你窗口）', () => {
  test('主窗口播放状态同步到迷你窗口，迷你窗口控制切回主窗口', async ({
    electronApp,
    mainPage,
    miniPage,
  }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await attachAudioStateCollector(mainPage)
    await attachAudioStateCollector(miniPage)
    await injectMusic(electronApp, mainPage)
    await playSong(mainPage, 'e2e-song-a')

    // 冻结进度：切到单曲循环，3s 曲目播完会自动重播同一首（不会推进到 b），
    // 避免「暂停动作与自动续播竞速」导致后续「下一首 → b」的时序失去确定性
    await ensureExpandedPlayerBar(mainPage)
    const modeButton = controlButton(mainPage, '切换播放模式')
    await modeButton.click()
    await expect(modeButton).toHaveAttribute('title', /单曲循环/)

    await controlButton(mainPage, '暂停').click()
    await expect(controlButton(mainPage, '播放')).toBeVisible()

    // 主窗口的播放状态出现在迷你窗口的广播流中（广播经主进程转发）
    await expect
      .poll(async () => {
        const states = await readAudioStates(miniPage)
        return states.some((s) => s.isPlaying && s.song?.title === 'e2e-song-a')
      })
      .toBe(true)

    // 迷你窗口发送「下一首」→ 主窗口当前曲目变为 e2e-song-b
    await miniPage.evaluate(() => window.electronAPI.sendAudioControl('next'))
    await expect
      .poll(async () => {
        const states = await readAudioStates(mainPage)
        return states.at(-1)?.song?.title ?? ''
      })
      .toBe('e2e-song-b')

    expectNoPageError(pageErrors)
  })

  test('迷你窗口关闭后主进程窗口隐藏，再次 toggle 可恢复', async ({
    electronApp,
    mainPage,
    miniPage,
  }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)
    await playSong(mainPage, 'e2e-song-a')

    // 关闭：主进程隐藏迷你窗口（visible=false），mini.html 页面仍存活
    await miniPage.evaluate(() => window.electronAPI.closeMiniWindow())
    await expect
      .poll(() => readWindowInfo(electronApp, MINI_PAGE_MARKER), { timeout: 5000 })
      .toMatchObject({ visible: false })

    // 再次 toggle：窗口恢复可见
    await mainPage.evaluate(() => window.electronAPI.toggleMiniWindow())
    await expect
      .poll(() => readWindowInfo(electronApp, MINI_PAGE_MARKER), { timeout: 5000 })
      .toMatchObject({ visible: true })

    expectNoPageError(pageErrors)
  })

  // T-双栏同步回归：播放页左「歌曲列表」右「7 天统计」并存，编辑歌曲信息后
  // 7 天卡片标题经 libByPath 即时同步（原缺陷：7 天标题取自播放快照、不随编辑更新）
  test('播放页双栏：7 天统计与歌曲列表并存，编辑歌曲信息后 7 天标题即时同步', async ({
    electronApp,
    mainPage,
  }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)
    await playSong(mainPage, 'e2e-song-a')

    // ① 双栏并存（弱几何）：最近 7 天统计卡片出现且含刚播放的 e2e-song-a（起播即写入 dailyRecords）
    await clickNav(mainPage, '播放')
    await openPlayerLibraryTab(mainPage)
    await expect(mainPage.getByText('最近 7 天播放').first()).toBeVisible()
    await expect(mainPage.getByRole('button', { name: '播放 e2e-song-a' }).first()).toBeVisible()

    // ② 编辑歌曲信息：音乐库 → 该行「更多操作」→「查看歌曲信息」→ 详情内「编辑歌曲」→ 改标题 → 保存
    await clickNav(mainPage, '音乐库')
    const rowA = mainPage.locator('tr').filter({ hasText: 'e2e-song-a' })
    await expect(rowA.first()).toBeVisible({ timeout: 10000 })
    await rowA.first().getByRole('button', { name: /^更多操作/ }).click()
    await mainPage.getByRole('menuitem', { name: '查看歌曲信息' }).click()
    await mainPage.getByRole('button', { name: '编辑歌曲', exact: true }).first().click()
    await mainPage.getByPlaceholder('歌曲标题').fill('E2E-已改名')
    // 发行平台链接本地识别平台名（不联网）+ 手动获取入口存在
    await mainPage.getByRole('button', { name: /添加平台/ }).click()
    await mainPage.getByPlaceholder('https://...（可选）').fill('https://open.spotify.com/track/e2e')
    await expect(mainPage.getByPlaceholder('平台名')).toHaveValue('Spotify')
    await expect(mainPage.getByRole('button', { name: '获取发行信息' })).toBeVisible()
    await mainPage.getByRole('button', { name: '保存', exact: true }).click()
    await expect(mainPage.getByText('保存成功')).toBeVisible()

    // ③ 回播放页：7 天卡片中该曲行标题即时变为「E2E-已改名」（未重载、经 libByPath 回查同步）
    await clickNav(mainPage, '播放')
    await openPlayerLibraryTab(mainPage)
    await expect(mainPage.getByRole('button', { name: '播放 E2E-已改名' }).first()).toBeVisible()

    expectNoPageError(pageErrors)
  })

  // P0 回归：播放页等未提供局部 onEdit 的页面，详情内「编辑歌曲」也必须打开编辑面板
  // （此前 SongContextMenu 静默 return，点击无反应；现回退到 uiStore.globalEditSong + Shell 全局挂载）
  test('播放页详情内「编辑歌曲」可打开编辑面板并保存', async ({
    electronApp,
    mainPage,
  }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)
    await playSong(mainPage, 'e2e-song-a')

    await clickNav(mainPage, '播放')
    await openPlayerLibraryTab(mainPage)
    await mainPage.getByRole('button', { name: '更多操作 e2e-song-a' }).first().click()
    await mainPage.getByRole('menuitem', { name: '查看歌曲信息' }).click()
    await expect(mainPage.getByRole('button', { name: '编辑歌曲', exact: true })).toBeVisible()
    await mainPage.getByRole('button', { name: '编辑歌曲', exact: true }).click()

    // 全局编辑面板出现（不再静默无反应）
    await expect(mainPage.getByText('编辑歌曲信息').first()).toBeVisible()
    await expect(mainPage.getByPlaceholder('歌曲标题')).toHaveValue('e2e-song-a')
    await mainPage.getByPlaceholder('歌曲标题').fill('E2E-全局编辑')
    await mainPage.getByRole('button', { name: '保存', exact: true }).click()
    await expect(mainPage.getByText('保存成功')).toBeVisible()

    await expect(mainPage.getByRole('button', { name: '播放 E2E-全局编辑' }).first()).toBeVisible()
    expectNoPageError(pageErrors)
  })

  // T-搜索优化：音乐库页拥有搜索框（消费全局 searchQuery）且与筛选 AND 结合；
  // Ctrl+K 聚焦当前页可见的搜索框（不再静默失效）
  test('音乐库：搜索与筛选 AND 结合，Ctrl+K 聚焦当前页搜索框', async ({
    electronApp,
    mainPage,
  }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)

    await clickNav(mainPage, '音乐库')
    // ① 音乐库搜索框存在，可输入并过滤列表（全局搜索词在音乐库页生效）
    const libSearch = mainPage.locator('#library-search-input')
    await expect(libSearch).toBeVisible()

    // 先选一个筛选维度（格式 wav）：展开「音乐库筛选」→ 展开「格式」二级下拉 → 勾选 wav
    await mainPage.getByRole('button', { name: '音乐库筛选', exact: true }).click()
    const filterDialog = mainPage.getByRole('dialog', { name: '音乐库筛选' })
    await filterDialog.getByRole('button', { name: /全部|已选 \d+ 项/ }).click()
    await mainPage.getByText('wav', { exact: true }).click()
    await mainPage.keyboard.press('Escape')
    await mainPage.getByPlaceholder('搜索歌曲 / 歌手 / 专辑…').fill('e2e-song-a')
    // 命中：e2e-song-a（wav）保留；其他同名搜索词但格式不符的歌曲被筛掉
    await expect(mainPage.locator('tr').filter({ hasText: 'e2e-song-a' }).first()).toBeVisible()

    // 搜索一个不存在的词 → 空结果提示 + 「清除搜索」入口（区分搜索/筛选来源）
    await mainPage.getByPlaceholder('搜索歌曲 / 歌手 / 专辑…').fill('不存在的歌zzzz')
    await expect(mainPage.getByRole('button', { name: '清除搜索' })).toBeVisible()
    await mainPage.getByRole('button', { name: '清除搜索' }).click()
    // 清除搜索后仅剩筛选结果（wav 歌曲），列表恢复非空
    await expect(mainPage.locator('tr').filter({ hasText: 'e2e-song-a' }).first()).toBeVisible()

    // ② Ctrl+K 聚焦当前页（音乐库）搜索框，而非静默失效或误聚焦播放页
    await mainPage.keyboard.press('Control+k')
    await expect(libSearch).toBeFocused()

    // 复位筛选，避免影响其他用例
    await mainPage.getByRole('button', { name: '音乐库筛选（1）' }).click()
    await mainPage.getByRole('button', { name: /清除（1）/ }).click()

    expectNoPageError(pageErrors)
  })
})
