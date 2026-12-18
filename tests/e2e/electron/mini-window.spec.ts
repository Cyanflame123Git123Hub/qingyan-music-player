/**
 * 迷你窗口 smoke：创建、几何（展开/收起）、位置读写、拖拽边界夹紧
 *
 * 迷你窗口由主进程按 mini-window:toggle 创建，本文件覆盖其窗口级行为。
 */
import { expect, test } from './fixtures/electronApp'
import {
  MINI_PAGE_MARKER,
  MINI_WIN_HEIGHT_COLLAPSED,
  MINI_WIN_HEIGHT_EXPANDED,
  MINI_WIN_WIDTH,
  closeDevTools,
  moveWindowAndReadClamp,
  readWindowInfo,
  waitForWindow,
} from './fixtures/electronApp'

test.describe('迷你窗口', () => {
  test('创建后加载 mini.html 并按收起态尺寸显示', async ({ electronApp, mainPage }) => {
    await mainPage.evaluate(() => window.electronAPI.toggleMiniWindow())
    const mini = await waitForWindow(electronApp, MINI_PAGE_MARKER)
    await closeDevTools(electronApp)

    await expect(mini).toHaveTitle('迷你播放器')
    expect(mini.url()).toContain(MINI_PAGE_MARKER)

    const info = await readWindowInfo(electronApp, MINI_PAGE_MARKER)
    expect(info).not.toBeNull()
    expect(info?.visible).toBe(true)
    // 悬浮迷你播放器：置顶且不入任务栏（alwaysOnTop）
    expect(info?.alwaysOnTop).toBe(true)
    expect(info?.bounds.width).toBe(MINI_WIN_WIDTH)
    // 高度只可能是收起态或展开态两项合法值之一：主进程按收起态创建，
    // 但真实光标若恰好悬停在窗口上会触发 mouseenter 展开（E2E 无法控制系统光标）
    expect([MINI_WIN_HEIGHT_COLLAPSED, MINI_WIN_HEIGHT_EXPANDED]).toContain(info?.bounds.height)

    // 显式收起后必须回到收起态高度，锁定「收起态尺寸」这一契约
    await mainPage.evaluate(() => window.electronAPI.setMiniWindowExpanded(false))
    await expect
      .poll(async () => (await readWindowInfo(electronApp, MINI_PAGE_MARKER))?.bounds.height)
      .toBe(MINI_WIN_HEIGHT_COLLAPSED)
  })

  test('展开/收起切换高度且底边保持不动', async ({ electronApp, mainPage, miniPage }) => {
    expect(miniPage.url()).toContain(MINI_PAGE_MARKER)

    await mainPage.evaluate(() => window.electronAPI.setMiniWindowExpanded(true))
    await expect
      .poll(async () => (await readWindowInfo(electronApp, MINI_PAGE_MARKER))?.bounds.height)
      .toBe(MINI_WIN_HEIGHT_EXPANDED)
    const expanded = await readWindowInfo(electronApp, MINI_PAGE_MARKER)

    await mainPage.evaluate(() => window.electronAPI.setMiniWindowExpanded(false))
    await expect
      .poll(async () => (await readWindowInfo(electronApp, MINI_PAGE_MARKER))?.bounds.height)
      .toBe(MINI_WIN_HEIGHT_COLLAPSED)
    const collapsed = await readWindowInfo(electronApp, MINI_PAGE_MARKER)

    // 「底边不动、向上生长」：窗口上移 (150-96)px，底边屏幕位置不变（容许 1px 取整误差）
    expect(expanded).not.toBeNull()
    expect(collapsed).not.toBeNull()
    const expandedBottom = expanded!.bounds.y + expanded!.bounds.height
    const collapsedBottom = collapsed!.bounds.y + collapsed!.bounds.height
    expect(Math.abs(expandedBottom - collapsedBottom)).toBeLessThanOrEqual(1)
  })

  test('位置读取与保存接口可用', async ({ mainPage, miniPage }) => {
    expect(miniPage.url()).toContain(MINI_PAGE_MARKER)

    const pos = await mainPage.evaluate(() => window.electronAPI.getMiniWindowPosition())
    expect(Number.isFinite(pos.x)).toBe(true)
    expect(Number.isFinite(pos.y)).toBe(true)

    // 回写当前位置（等价于「记住当前」），避免污染用户的真实位置偏好
    const saved = await mainPage.evaluate(
      (p) => window.electronAPI.saveMiniWindowPosition(p),
      { x: Math.round(pos.x), y: Math.round(pos.y) }
    )
    expect(saved).toBe(true)
  })

  test('越界坐标被夹紧回显示器工作区', async ({ electronApp, miniPage }) => {
    expect(miniPage.url()).toContain(MINI_PAGE_MARKER)

    const probe = await moveWindowAndReadClamp(electronApp, MINI_PAGE_MARKER, { x: -10000, y: -10000 })
    expect(probe).not.toBeNull()
    const { x, y, width, height, workArea } = probe!

    // 夹紧后窗口必须完整落在其所属显示器的工作区内（1px 取整容差）
    expect(x).toBeGreaterThanOrEqual(workArea.x - 1)
    expect(y).toBeGreaterThanOrEqual(workArea.y - 1)
    expect(x + width).toBeLessThanOrEqual(workArea.x + workArea.width + 1)
    expect(y + height).toBeLessThanOrEqual(workArea.y + workArea.height + 1)
  })

  test('无保存位置时落到主显示器工作区正中（上下左右居中）', async ({ electronApp, mainPage, miniPage }) => {
    expect(miniPage.url()).toContain(MINI_PAGE_MARKER)

    // 每次启动独立 userData，mini-pos.json 必不存在 → 走居中兜底
    // 先收起再读：展开态窗口底边不动向上生长，y 与创建时不同，只有收起态才是创建基准
    await mainPage.evaluate(() => window.electronAPI.setMiniWindowExpanded(false))
    await expect
      .poll(async () => (await readWindowInfo(electronApp, MINI_PAGE_MARKER))?.bounds.height)
      .toBe(MINI_WIN_HEIGHT_COLLAPSED)

    const info = await readWindowInfo(electronApp, MINI_PAGE_MARKER)
    expect(info).not.toBeNull()
    // 主进程用 getPrimaryDisplay().workArea 居中，这里同口径复算期望值（±2px 取整容差）
    const workArea = await electronApp.evaluate(({ screen }) => {
      const wa = screen.getPrimaryDisplay().workArea
      return { x: wa.x, y: wa.y, width: wa.width, height: wa.height }
    })
    const { x, y } = info!.bounds
    expect(Math.abs(x - (workArea.x + (workArea.width - MINI_WIN_WIDTH) / 2))).toBeLessThanOrEqual(2)
    expect(Math.abs(y - (workArea.y + (workArea.height - MINI_WIN_HEIGHT_COLLAPSED) / 2))).toBeLessThanOrEqual(2)
  })
})
