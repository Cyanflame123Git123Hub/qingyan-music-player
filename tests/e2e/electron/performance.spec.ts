/**
 * 性能基准 E2E
 *
 * 采集真实指标：启动耗时、视图切换响应、内存占用、IPC 往返延迟。
 * 所有耗时/内存用运行时真实值采集并输出（console.log + test annotations），
 * 断言只做宽松上限保护，避免环境抖动导致误报。
 *
 * 本文件不使用 electronApp fixture，改为自行 launchElectronApp() 以便对启动耗时计时；
 * test.describe.serial 保证同一应用实例内串行执行，符合主进程单实例锁的约束。
 */
import { expect, test } from './fixtures/electronApp'
import { MAIN_PAGE_MARKER, closeDevTools, launchElectronApp, waitForWindow } from './fixtures/electronApp'
import { dismissUsageTips } from './fixtures/appHelpers'
import type { ElectronApplication, Page } from '@playwright/test'

/** 采集主进程全部进程的常驻内存总量（MB） */
async function readTotalMemoryMb(app: ElectronApplication): Promise<number> {
  const metrics = (await app.evaluate(async ({ app }) =>
    app.getAppMetrics()
  )) as Array<{ memory: { workingSetSize: number } }>
  const totalKb = metrics.reduce((sum, m) => sum + m.memory.workingSetSize, 0)
  return Math.round(totalKb / 1024)
}

test.describe.serial('性能基准', () => {
  let app: ElectronApplication
  let page: Page
  /** 启动各阶段耗时（毫秒） */
  let startup: { toInteractive: number; toShell: number; total: number }

  test.beforeAll(async () => {
    const t0 = performance.now()
    app = await launchElectronApp()
    page = await waitForWindow(app, MAIN_PAGE_MARKER)
    await closeDevTools(app)
    // 欢迎页可交互：h1 标题可见即证明 React 完成首次挂载
    await expect(page.getByRole('heading', { name: '青焰音乐日记', level: 1 })).toBeVisible()
    const tInteractive = performance.now()
    await page.getByRole('button', { name: '开始使用' }).click()
    await expect(page.locator('.app-shell')).toBeVisible()
    const tShell = performance.now()
    await dismissUsageTips(page)
    startup = {
      toInteractive: Math.round(tInteractive - t0),
      toShell: Math.round(tShell - tInteractive),
      total: Math.round(tShell - t0),
    }
    console.log(`[perf] 启动(launch→欢迎页可交互)=${startup.toInteractive}ms`)
    console.log(`[perf] 启动(欢迎页→应用外壳可见)=${startup.toShell}ms`)
    console.log(`[perf] 启动(launch→shell)=${startup.total}ms`)
  })

  test.afterAll(async () => {
    if (app) await app.close()
  })

  test('启动耗时（launch → 欢迎页可交互 → 应用外壳）', async () => {
    test.info().annotations.push(
      { type: 'perf', description: `启动(launch→欢迎页可交互)=${startup.toInteractive}ms` },
      { type: 'perf', description: `启动(欢迎页→应用外壳可见)=${startup.toShell}ms` },
      { type: 'perf', description: `启动(launch→shell)=${startup.total}ms` },
    )
    // 宽松上限保护：冷启动包含 Electron 进程拉起，给足余量
    expect(startup.total).toBeGreaterThan(0)
    expect(startup.total).toBeLessThan(30_000)
  })

  test('视图切换响应耗时', async () => {
    // 当前处于日记页（进入外壳后默认首页），先切到其他视图再回到播放以取真实切换耗时
    const switches: Array<{ name: string; run: () => Promise<void> }> = [
      {
        name: '歌单',
        run: async () => {
          await page.getByRole('button', { name: '歌单', exact: true }).click()
          await expect(page.getByText('选择一个歌单开始管理')).toBeVisible()
        },
      },
      {
        name: '音乐库',
        run: async () => {
          await page.getByRole('button', { name: '音乐库', exact: true }).click()
          await expect(page.getByText('音乐库为空')).toBeVisible()
        },
      },
      {
        name: '歌词',
        run: async () => {
          await page.getByRole('button', { name: '歌词', exact: true }).click()
          // 歌词页未播放时展示全库歌词管理列表（空库下为「曲库为空」）
          await expect(page.getByText('歌词库').first()).toBeVisible()
        },
      },
      {
        name: '设置',
        run: async () => {
          await page.getByRole('button', { name: '设置', exact: true }).click()
          await expect(page.getByRole('heading', { name: '设置', level: 2 })).toBeVisible()
        },
      },
      {
        name: '播放',
        run: async () => {
          await page.getByRole('button', { name: '播放', exact: true }).click()
          await expect(page.locator('[data-player-tab="queue"]')).toBeVisible()
        },
      },
    ]

    const results: Array<{ name: string; ms: number }> = []
    for (const s of switches) {
      const t = performance.now()
      await s.run()
      results.push({ name: s.name, ms: Math.round(performance.now() - t) })
    }

    for (const r of results) {
      console.log(`[perf] 视图切换 ${r.name}=${r.ms}ms`)
      test.info().annotations.push({ type: 'perf', description: `视图切换 ${r.name}=${r.ms}ms` })
      // 宽松上限：单次切换应远快于 3s
      expect(r.ms, `视图「${r.name}」切换耗时 ${r.ms}ms`).toBeLessThan(3000)
    }
  })

  test('内存占用（切换前后对比）', async () => {
    const before = await readTotalMemoryMb(app)
    console.log(`[perf] 内存(切换前)=${before}MB`)

    // 遍历全部 6 个视图（含新增的日记首页）
    for (const label of ['日记', '播放', '歌单', '音乐库', '歌词', '设置'] as const) {
      await page.getByRole('button', { name: label, exact: true }).click()
      await expect(page.locator('.app-shell')).toBeVisible()
    }

    const after = await readTotalMemoryMb(app)
    console.log(`[perf] 内存(遍历 6 视图后)=${after}MB`)
    test.info().annotations.push(
      { type: 'perf', description: `内存(切换前)=${before}MB` },
      { type: 'perf', description: `内存(遍历后)=${after}MB` },
    )

    // 宽松上限：总常驻内存 < 2048MB
    expect(after).toBeGreaterThan(0)
    expect(after).toBeLessThan(2048)
  })

  test('IPC 往返延迟（主进程 invoke ×20 取中位数）', async () => {
    // getMiniWindowPosition 是无副作用的主进程 invoke（无迷你窗口时返回 {0,0}）
    const samples = await page.evaluate(async (n: number) => {
      const out: number[] = []
      for (let i = 0; i < n; i++) {
        const s = performance.now()
        await window.electronAPI.getMiniWindowPosition()
        out.push(performance.now() - s)
      }
      return out
    }, 20)

    const sorted = [...samples].sort((a, b) => a - b)
    const median = sorted[Math.floor(sorted.length / 2)]
    console.log(`[perf] IPC 往返中位数=${median.toFixed(2)}ms（N=${samples.length}）`)
    test.info().annotations.push({
      type: 'perf',
      description: `IPC 往返中位数=${median.toFixed(2)}ms`,
    })

    expect(samples.length).toBe(20)
    // 宽松上限：单次 invoke 往返应远快于 500ms
    expect(median).toBeLessThan(500)
  })
})
