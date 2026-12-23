/**
 * 文件关联 E2E：验证音频 / .lrc 冷启动与热启动的窗口可见性分流。
 *
 * 断言面是主进程窗口状态（visible / exists）与歌词页预览头，不依赖音频设备出声。
 */
import { writeFileSync } from 'fs'
import { join } from 'path'
import { expect, test } from './fixtures/electronApp'
import {
  MAIN_PAGE_MARKER,
  MINI_PAGE_MARKER,
  closeDevTools,
  launchElectronApp,
  launchLinkedInstance,
  readWindowInfo,
  waitForWindow,
} from './fixtures/electronApp'
import { MUSIC_DIR, prepareMusicFiles } from './fixtures/testMusic'

test.describe('文件关联分流', () => {
  test('冷启动音频文件：仅显示迷你窗口，主窗口保持隐藏', async () => {
    prepareMusicFiles()
    const app = await launchElectronApp([join(MUSIC_DIR, 'e2e-song-a.wav')])
    try {
      await waitForWindow(app, MAIN_PAGE_MARKER, 20_000)
      await waitForWindow(app, MINI_PAGE_MARKER, 20_000)
      await closeDevTools(app)

      await expect
        .poll(async () => (await readWindowInfo(app, MAIN_PAGE_MARKER))?.visible)
        .toBe(false)
      await expect
        .poll(async () => (await readWindowInfo(app, MINI_PAGE_MARKER))?.visible)
        .toBe(true)
    } finally {
      await app.close()
    }
  })

  test('冷启动 .lrc 文件：显示主窗口并进入歌词预览，不创建迷你窗口', async () => {
    prepareMusicFiles()
    const lrcPath = join(MUSIC_DIR, 'e2e-standalone.lrc')
    writeFileSync(lrcPath, '[00:00.00] 独立歌词预览\n', 'utf-8')

    const app = await launchElectronApp([lrcPath])
    try {
      const main = await waitForWindow(app, MAIN_PAGE_MARKER, 20_000)
      await closeDevTools(app)

      await expect
        .poll(async () => (await readWindowInfo(app, MAIN_PAGE_MARKER))?.visible)
        .toBe(true)
      await expect(main.getByText('歌词预览 · e2e-standalone.lrc')).toBeVisible({ timeout: 15_000 })
      expect(await readWindowInfo(app, MINI_PAGE_MARKER)).toBeNull()
    } finally {
      await app.close()
    }
  })

  test('热启动音频文件：second-instance 隐藏主窗口并显示迷你窗口', async ({ electronApp, mainPage }) => {
    prepareMusicFiles()
    const userDataDir = await electronApp.evaluate(({ app }) => app.getPath('userData'))
    expect(await mainPage.evaluate(() => Boolean(window.electronAPI))).toBe(true)

    // 关联实例会经单实例锁把命令行转交已有实例后立即退出；launch 抛错属预期
    await launchLinkedInstance(userDataDir, [join(MUSIC_DIR, 'e2e-song-b.wav')]).catch(() => null)

    await expect
      .poll(async () => (await readWindowInfo(electronApp, MAIN_PAGE_MARKER))?.visible)
      .toBe(false)
    await expect
      .poll(async () => (await readWindowInfo(electronApp, MINI_PAGE_MARKER))?.visible)
      .toBe(true)
  })
})
