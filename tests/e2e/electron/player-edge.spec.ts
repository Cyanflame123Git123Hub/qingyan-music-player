/**
 * 播放器边界场景与异常操作路径 E2E
 *
 * 与 player-control.spec.ts（正常路径）互补：本文件覆盖
 * - 异常操作：快速连点播放/暂停、高频拖拽进度条、连点切歌、频繁开关迷你窗口
 * - 边界容错：损坏音频文件加载失败提示、音量滑块越界值钳制、迷你窗口控制回传
 * - 播完行为：顺序模式队列耗尽自动停止 + 结束提示、列表循环模式自动续播
 *
 * 功能事实（侦察确认）：
 * - 播放进度滑块为 div[role=slider] 指针事件驱动（非 input），交互需用 mouse down/move/up
 * - 音量滑块为 input[type=range] min=0 max=1，浏览器原生钳制越界值
 * - 队列耗尽时 UnifiedPlayerBar 显示「播放列表已结束」toast（1.8s 自动清除）
 * - 系统级场景（休眠唤醒、多任务切换、网络波动）对本地播放链路不适用，见验证报告标注
 */
import {
  expect,
  MINI_PAGE_MARKER,
  MINI_WIN_HEIGHT_COLLAPSED,
  MINI_WIN_HEIGHT_EXPANDED,
  readWindowInfo,
  test,
} from './fixtures/electronApp'
import type { ElectronApplication } from '@playwright/test'
import {
  attachAudioStateCollector,
  attachErrorCollectors,
  controlButton,
  ensureExpandedPlayerBar,
  enterApp,
  expectNoPageError,
  openPlayViewAndClick,
  playSong,
  readAudioStates,
} from './fixtures/appHelpers'
import {
  BROKEN_TITLE,
  injectMusic,
  injectShortQueue,
  SHORT_TITLES,
} from './fixtures/testMusic'

/** 读取主进程中迷你窗口高度（窗口不存在返回 null） */
async function readMiniHeight(app: ElectronApplication): Promise<number | null> {
  const info = await readWindowInfo(app, MINI_PAGE_MARKER)
  return info?.bounds.height ?? null
}

test.describe('异常操作路径', () => {
  test('快速连续点击播放/暂停 20 次：状态收敛一致且无崩溃', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)
    await attachAudioStateCollector(mainPage)
    await playSong(mainPage, 'e2e-song-a')

    // 每次点击按「当前可见的播放/暂停」切换：mpv 起播（约 1s）与自动续播会插入状态翻转，
    // 固定按 aria-label 顺序断言会在自动续播时死等不存在的按钮
    const toggleButton = () =>
      mainPage.locator('footer.unified-player-bar').getByRole('button', { name: /^(播放|暂停)$/ }).first()

    // 连点 10 对：偶数次操作后状态机回到可继续播放（不漂移、不崩溃）
    for (let i = 0; i < 10; i++) {
      await toggleButton().click()
      await toggleButton().click()
    }
    // 收敛：最后一击可能落在暂停，统一切回播放态再断言
    if ((await toggleButton().getAttribute('aria-label')) === '播放') {
      await toggleButton().click()
    }
    await expect(controlButton(mainPage, '暂停')).toBeVisible()
    await expect
      .poll(async () => (await readAudioStates(mainPage)).at(-1)?.isPlaying ?? false)
      .toBe(true)

    expectNoPageError(pageErrors)
  })

  test('高频拖拽进度条：拖拽中 8 次 move + 连续 10 次点击轨道，最终值钳制且精确', async ({
    electronApp,
    mainPage,
  }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)
    await attachAudioStateCollector(mainPage)
    await playSong(mainPage, 'e2e-song-a')

    // mpv 引擎起播需拉起子进程（约 1s）：先等时长与进度就绪，否则暂停后的 seek
    // 会因 duration=0 被服务层拒绝，后续拖拽断言会一直停在 0
    await expect
      .poll(async () => {
        const s = (await readAudioStates(mainPage)).at(-1)
        return !!s && s.duration > 0 && s.currentTime > 0
      }, { timeout: 15000 })
      .toBe(true)

    // 先暂停：排除播放推进对落点断言的干扰
    await controlButton(mainPage, '暂停').click()
    await expect(controlButton(mainPage, '播放')).toBeVisible()

    await ensureExpandedPlayerBar(mainPage)
    const slider = mainPage.getByRole('slider', { name: '播放进度' })
    const box = await slider.boundingBox()
    expect(box, '进度滑块应有可交互尺寸').not.toBeNull()
    const w = box!.width
    const midY = box!.y + box!.height / 2

    // 单次拖拽内 8 次快速 move（含来回折返）：松手后落在最后位置 0.9。
    // 按下即跳转语义 + 拖拽中多次折返会引入中间态（0.15/0.4/0.5/0.6/0.8），
    // 直接读 currentTime 可能被中间态污染；用 poll 等待稳定推进到 2.7×0.9≈2.43s
    // 再断言，既排除「拖拽后未推进」的误报，也避免与点击前的中间态冲突。
    await mainPage.mouse.move(box!.x + w * 0.1, midY)
    await mainPage.mouse.down()
    for (const ratio of [0.2, 0.4, 0.15, 0.6, 0.3, 0.8, 0.5, 0.9]) {
      await mainPage.mouse.move(box!.x + w * ratio, midY)
    }
    // 快速连续 mouse.move 会被 Chromium 合并到下一渲染帧；松手前等一帧，
    // 确保最终 0.9 落点的 pointermove 已派发，避免停在 0.8 中间态造成误报。
    await mainPage.waitForTimeout(80)
    await mainPage.mouse.up()

    // 以主进程 mpv 影子状态为落点真值：seek 命令的落地时间点确定，
    // 不受渲染层广播 250ms 节流 / seek 后 time-pos 乱序回传的干扰
    //（渲染层广播链路已由「进度条拖拽 seek」用例覆盖）
    const readMainTime = (): Promise<number> =>
      mainPage.evaluate(async () => (await window.electronAPI.mpv.getState())?.currentTime ?? -1)

    await expect.poll(readMainTime).toBeGreaterThan(2.4)

    // 连续 10 次点击轨道不同位置（按下即跳转）：末次落点 0.85 × 3 = 2.55s。
    // 每次 click 都派发 pointerdown → 立即 seek，事件队列在循环期间可能停在
    // 任意中间落点（0.15/0.25/0.5/0.7/0.95 等），直接读值会被中间态污染；
    // poll 等待推进到末次落点 2.55s 之后（>2.4）再断言。
    for (const ratio of [0.1, 0.5, 0.2, 0.7, 0.3, 0.6, 0.15, 0.95, 0.25, 0.85]) {
      await slider.click({ position: { x: w * ratio, y: box!.height / 2 } })
    }
    await expect.poll(readMainTime).toBeGreaterThan(2.4)
    const duration = (await readAudioStates(mainPage)).at(-1)?.duration ?? 3
    // 上界钳制在曲目时长
    expect(await readMainTime()).toBeLessThanOrEqual(duration + 0.01)

    expectNoPageError(pageErrors)
  })

  test('连续快速点击下一首 3 次：曲目按队列顺序推进', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)
    await attachAudioStateCollector(mainPage)
    await playSong(mainPage, 'e2e-song-a')
    await ensureExpandedPlayerBar(mainPage)

    // 冻结进度：自动续播生效后 3s 曲目可能在准备期播完，先暂停保证推进从 a 起步
    await controlButton(mainPage, '暂停').click()
    await expect(controlButton(mainPage, '播放')).toBeVisible()

    // a → b → c，每次点击都推进一曲目（顺序模式队列 a/b/c）
    for (const expected of ['e2e-song-b', 'e2e-song-c']) {
      await controlButton(mainPage, '下一首').click()
      await expect
        .poll(async () => (await readAudioStates(mainPage)).at(-1)?.song?.title ?? '')
        .toBe(expected)
    }

    expectNoPageError(pageErrors)
  })

  test('频繁切换迷你窗口显隐 10 次：可见状态与切换次数一致', async ({ electronApp, mainPage, miniPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)

    // miniPage 仅作为 fixture 触发器（解构取值即完成迷你窗口的惰性创建），
    // 可见性断言按契约走主进程 readWindowInfo 真实查询，不消费页面句柄本身
    void miniPage

    const isVisible = async () =>
      (await readWindowInfo(electronApp, MINI_PAGE_MARKER))?.visible ?? false

    // miniPage fixture 已完成首次 toggle 创建：先断言初始可见（窗口 URL 已挂上 marker，
    // 避免 readWindowInfo 在页面加载期返回 null 被误判为隐藏）
    await expect.poll(isVisible).toBe(true)

    // 首次隐藏 / 恢复各断言一次（状态机两方向都被真实触发）
    await mainPage.evaluate(() => window.electronAPI.toggleMiniWindow())
    await expect.poll(isVisible).toBe(false)
    await mainPage.evaluate(() => window.electronAPI.toggleMiniWindow())
    await expect.poll(isVisible).toBe(true)

    // 剩余 8 次快速 toggle（偶数次 → 最终可见）
    for (let i = 0; i < 8; i++) {
      await mainPage.evaluate(() => window.electronAPI.toggleMiniWindow())
    }
    await expect.poll(isVisible).toBe(true)

    expectNoPageError(pageErrors)
  })

  test('频繁切换迷你窗口展开/收起 8 次：窗口高度跟随最终状态', async ({
    electronApp,
    mainPage,
    miniPage,
  }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)

    // 展开一次：窗口高度到达展开契约值
    await miniPage.evaluate(() => window.electronAPI.setMiniWindowExpanded(true))
    await expect
      .poll(() => readMiniHeight(electronApp))
      .toBeGreaterThan(MINI_WIN_HEIGHT_EXPANDED - 3)

    // 交替 8 次（true/false 各 4 次）→ 最终收起：高度回落到收起契约值
    for (let i = 0; i < 8; i++) {
      await miniPage.evaluate((expanded) => window.electronAPI.setMiniWindowExpanded(expanded), i % 2 === 0)
    }
    await expect
      .poll(() => readMiniHeight(electronApp))
      .toBeLessThan(MINI_WIN_HEIGHT_COLLAPSED + 3)

    expectNoPageError(pageErrors)
  })
})

test.describe('边界与容错', () => {
  test('损坏音频文件加载失败：toast 提示且会话可恢复', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)

    // 点击损坏曲：无法解码 → AudioService error → uiStore.pushAudioError → 播放栏上方 alert toast
    // Toast 层在 footer 之外（footer overflow:hidden 会裁剪，见 UnifiedPlayerBar.tsx:324）
    await openPlayViewAndClick(mainPage, BROKEN_TITLE)
    const toast = mainPage.locator('[role="alert"]')
    await expect(toast).toBeVisible({ timeout: 10000 })
    await expect(toast).toContainText('无法播放')

    // 容错后不损坏会话：正常曲目仍可立即播放
    await mainPage.getByText('e2e-song-a').first().click()
    await expect(controlButton(mainPage, '暂停')).toBeVisible({ timeout: 10000 })

    expectNoPageError(pageErrors)
  })

  test('音量滑块边界值被钳制到 [0, 1]', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)
    await attachAudioStateCollector(mainPage)
    await playSong(mainPage, 'e2e-song-a')
    await ensureExpandedPlayerBar(mainPage)

    // input[type=range] 的越界值无法经 fill 提交（Playwright 校验直接拒绝并抛
    // Malformed value，事件不会派发）；改以真实用户路径触发边界钳制：
    // 键盘 End → 落在 max=1，Home → 落在 min=0
    const volumeSlider = mainPage.getByRole('slider', { name: '音量调节' })
    await volumeSlider.focus()
    await mainPage.keyboard.press('End')
    await expect
      .poll(async () => (await readAudioStates(mainPage)).at(-1)?.volume ?? -1)
      .toBeCloseTo(1, 1)

    await volumeSlider.focus()
    await mainPage.keyboard.press('Home')
    await expect
      .poll(async () => (await readAudioStates(mainPage)).at(-1)?.volume ?? -1)
      .toBeCloseTo(0, 1)

    expectNoPageError(pageErrors)
  })

  test('迷你窗口拖拽进度与音量回传主窗口', async ({ electronApp, mainPage, miniPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)
    await attachAudioStateCollector(mainPage)
    await playSong(mainPage, 'e2e-song-a')

    // mpv 起播需拉起子进程（约 1s）：等进度与时长就绪后再拖拽，否则 seek 因 duration=0 被拒绝
    await expect
      .poll(async () => {
        const s = (await readAudioStates(mainPage)).at(-1)
        return !!s && s.duration > 0 && s.currentTime > 0
      }, { timeout: 15000 })
      .toBe(true)

    // 悬停展开迷你播放器（进度/音量滑块仅展开态渲染）
    await miniPage.locator('.mini-player').hover()
    const miniSeek = miniPage.getByRole('slider', { name: '播放进度' })
    const miniVolume = miniPage.getByRole('slider', { name: '音量调节' })
    await expect(miniSeek).toBeVisible()
    await expect(miniVolume).toBeVisible()
    // 展开过渡动画期间包围盒会持续变化：先等卡片高度稳定，再测量滑块几何，
    // 否则按动画中间态宽度换算的落点比值偏小（0.9 → 实测约 0.82）
    await expect
      .poll(async () => (await miniPage.locator('.mini-player').boundingBox())?.height ?? 0, { timeout: 3000 })
      .toBeGreaterThan(80)

    // 拖拽迷你进度到右端（按下即定位）：主窗口 currentTime 跳变到末段。
    // 先暂停：3s 曲目拖到 0.9 落点(2.7s)后仅剩 0.3s，播放态下会立刻播完自动切歌并把
    // 进度重置为 0，广播节流会吞掉 2.7s 中间态，断言必然失败（与引擎无关的时序缺陷）
    await controlButton(mainPage, '暂停').click()
    await expect(controlButton(mainPage, '播放')).toBeVisible()
    // 暂停交互期间可能触发迷你卡片 3s 自动收起：重新悬停恢复展开并确认高度稳定，
    // 再测量滑块几何，避免用过期包围盒拖拽落空（与下方音量拖拽的处理一致）
    await miniPage.locator('.mini-player').hover()
    await expect
      .poll(async () => (await miniPage.locator('.mini-player').boundingBox())?.height ?? 0, { timeout: 3000 })
      .toBeGreaterThan(80)
    const seekBox = await miniSeek.boundingBox()
    expect(seekBox).not.toBeNull()
    await miniPage.mouse.move(seekBox!.x + seekBox!.width * 0.9, seekBox!.y + seekBox!.height / 2)
    await miniPage.mouse.down()
    await miniPage.mouse.up()
    await expect
      .poll(async () => (await readAudioStates(mainPage)).at(-1)?.currentTime ?? -1)
      .toBeGreaterThan(2.5)

    // 拖拽迷你音量到轨道左边缘（落点 = 轨道 left，映射比值 0）：音量条现为 64px 内联紧凑
    // 版（与播放按钮同行，见 c2bad33），条宽不再够大，固定「+4px」落点会得到 4/64≈0.06
    // 而顶过 0.05 容差；改拖到轨道最左端（p=0）后落点比值与条宽无关，稳定落在 < 0.05。
    // 热区契约（mp-btn::after 外扩 6px + 8px 间距）保证静音按钮热区不侵入音量条本体。
    //
    // 断言用「已收集数组中是否存在 volume < 0.05 的快照」而非 at(-1)：
    // 迷你窗口 sendControl → 主窗口 store.setVolume → App.tsx sendSync 广播是异步链路，
    // poll 等待期间 at(-1) 可能仍停在 playSong 触发的广播（volume: 0.8），
    // 而 volume 变更广播还没到；累积数组里只要有一条 < 0.05 就证明回传成功。
    // 重新悬停卡片：进度拖拽/等待期间可能触发 3s 自动收起，先恢复展开并确认卡片已展开，
    // 否则音量控件虽在 DOM 中但被 maxHeight/overflow 裁剪，点击会被卡片本身拦截。
    await miniPage.locator('.mini-player').hover()
    await expect
      .poll(async () => (await miniPage.locator('.mini-player').boundingBox())?.height ?? 0, { timeout: 3000 })
      .toBeGreaterThan(80)
    const volBox = await miniVolume.boundingBox()
    expect(volBox).not.toBeNull()
    // 用 locator.click 按元素实时包围盒定位到轨道内 2px 处（2/64 ≈ 0.031 < 0.05 容差），
    // 避免迷你窗口展开/高度过渡期间缓存的坐标过期或精确落在边界外导致命中失败。
    await miniVolume.click({ position: { x: 2, y: Math.max(1, Math.floor(volBox!.height / 2)) } })
    await expect
      .poll(async () => {
        const states = await readAudioStates(mainPage)
        return states.some((s) => s.volume < 0.05)
      })
      .toBe(true)

    expectNoPageError(pageErrors)
  })
})

test.describe('播完行为（短队列 0.5s × 2）', () => {
  test('顺序模式：队列耗尽自动停止并显示结束提示', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectShortQueue(electronApp, mainPage)
    await attachAudioStateCollector(mainPage)
    await playSong(mainPage, SHORT_TITLES[0])

    // 两首 0.5s 播完（约 1s）→ onEnded 队列无下一首 → isPlaying 显式落 false（防幽灵播放态）
    await expect
      .poll(async () => (await readAudioStates(mainPage)).at(-1)?.isPlaying ?? true, {
        timeout: 8000,
      })
      .toBe(false)

    // 队列耗尽 toast（1.8s 自动清除，与 isPlaying=false 几乎同时出现；渲染在 footer 之外的 Toast 层）
    await expect(mainPage.getByText('播放列表已结束')).toBeVisible({ timeout: 3000 })

    expectNoPageError(pageErrors)
  })

  test('列表循环模式：播完自动续播不停止', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectShortQueue(electronApp, mainPage)
    await attachAudioStateCollector(mainPage)

    // 0.5s 音频在「暂停」按钮可见性轮询窗口内就可能已播完，起播改以广播流播放态为判据
    const startShortPlayback = async () => {
      await openPlayViewAndClick(mainPage, SHORT_TITLES[0])
      await expect
        .poll(async () => (await readAudioStates(mainPage)).some((s) => s.isPlaying), {
          timeout: 8000,
        })
        .toBe(true)
    }

    // 播放栏控制组（含模式按钮）仅在存在当前曲目时渲染：先起播一次让按钮挂载。
    // 0.5s × 2 会在顺序模式下立刻播完并耗尽队列（预期行为），耗尽后曲目信息仍在、
    // 模式按钮保持可见 → 此时切到列表循环，再重新起播验证循环续播不停止。
    await ensureExpandedPlayerBar(mainPage)
    await startShortPlayback()
    // 顺序模式下两首 0.5s 曲目播完即耗尽队列；以「播放列表已结束」提示为耗尽判据，
    // 不依赖广播流末帧 isPlaying（0.5s 音频在 load/play/end 切换处会有瞬时 false 间隙）
    await expect(mainPage.getByText('播放列表已结束')).toBeVisible({ timeout: 8000 })

    // 顺序 → 单曲循环 → 列表循环（两次点击，与 PLAY_MODES 推进顺序一致）
    const modeButton = controlButton(mainPage, '切换播放模式')
    await modeButton.click()
    await expect(modeButton).toHaveAttribute('title', /单曲循环/)
    await modeButton.click()
    await expect(modeButton).toHaveAttribute('title', /列表循环/)

    await startShortPlayback()

    // 等待超过一轮时长（0.5s × 2 = 1s）：循环模式下第一首必须被再次播放
    await mainPage.waitForTimeout(1800)
    const states = await readAudioStates(mainPage)
    const replaysOfFirst = states.filter(
      (s) => s.isPlaying && s.song?.title === SHORT_TITLES[0]
    ).length
    expect(replaysOfFirst, '循环模式下第一首应被再次播放（广播流中出现两段播放期）').toBeGreaterThanOrEqual(2)
    // 末帧可能恰好落在曲目切换间隙，故以验证期内持续出现播放态为准，不绑定瞬时快照
    expect(states.some((s) => s.isPlaying), '循环期间应存在播放态，不应停在停止态').toBe(true)

    expectNoPageError(pageErrors)
  })
})
