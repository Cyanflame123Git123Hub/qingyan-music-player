/**
 * 歌词金句卡片动图卡 E2E：动图预览逐帧运动 + GIF 导出可解码与循环帧数
 */
import { expect, test } from './fixtures/electronApp'
import { attachErrorCollectors, clickNav, controlButton, enterApp, expectNoPageError, playSong } from './fixtures/appHelpers'
import { injectMusic, SONG_TITLES } from './fixtures/testMusic'
import { mkdirSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'

test.describe('歌词金句卡片动图卡', () => {
  test('动图预览逐帧运动，导出的 GIF89a 多帧可解码', async ({ electronApp, mainPage }, testInfo) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)
    await playSong(mainPage, SONG_TITLES[0])
    // 先暂停：E2E 音频只有 3 秒，播放结束自动切歌会让模态随歌词变化而卸载（与 GIF 生成无关）
    await controlButton(mainPage, '暂停').click()
    await expect(controlButton(mainPage, '播放')).toBeVisible()
    await clickNav(mainPage, '歌词')
    await expect(mainPage.getByRole('button', { name: '生成歌词卡片' })).toBeVisible({ timeout: 10000 })
    await mainPage.getByRole('button', { name: '生成歌词卡片' }).click()

    const dialog = mainPage.getByRole('dialog', { name: '歌词金句分享卡片' })
    await expect(dialog).toBeVisible()

    // 切到动图卡：预览改用 canvas 逐帧直绘
    await dialog.getByRole('button', { name: '动图卡（GIF）' }).click()
    const canvas = dialog.locator('canvas[role="img"]')
    await expect(canvas).toBeVisible()

    // 预览画面非空白，且相隔一段时间帧内容发生变化（有状态动画连贯推进，非静止/非空）
    const snapshot = () => mainPage.evaluate(() => {
      // 与上方 canvas 定位同口径：按 role 而非中文 aria-label 文案匹配，避免文案调整导致 selector 失效
      const c = document.querySelector<HTMLCanvasElement>('[role="dialog"] canvas[role="img"]')
      if (!c) return null
      const ctx = c.getContext('2d')
      if (!ctx) return null
      const d = ctx.getImageData(0, 0, c.width, c.height).data
      let hash = 0
      let nonZero = 0
      for (let i = 0; i < d.length; i += 97) {
        hash = (Math.imul(hash, 31) + d[i]) >>> 0
        if (d[i] !== 0) nonZero++
      }
      return { hash, nonZero, width: c.width, height: c.height }
    })
    await expect.poll(async () => (await snapshot())?.nonZero ?? 0).toBeGreaterThan(100)
    const first = await snapshot()
    await mainPage.waitForTimeout(450)
    const second = await snapshot()
    expect(first).not.toBeNull()
    expect(second).not.toBeNull()
    expect(second!.hash).not.toBe(first!.hash)
    expect(first!.width).toBeGreaterThanOrEqual(300)

    // 拦截保存对话框到测试输出目录，验证真实导出链路
    const outPath = join(testInfo.outputDir, 'lyric-card.gif')
    mkdirSync(testInfo.outputDir, { recursive: true })
    await electronApp.evaluate(({ dialog }, filePath) => {
      ;(dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async () => ({
        canceled: false,
        filePath,
      })
    }, outPath)

    await dialog.getByRole('button', { name: '保存为动图 GIF' }).click()
    await expect(dialog.getByText('已保存：')).toBeVisible({ timeout: 30000 })

    const buf = readFileSync(outPath)
    unlinkSync(outPath)
    expect(buf.subarray(0, 6).toString('ascii')).toBe('GIF89a')
    const meta = await sharp(buf, { animated: true }).metadata()
    expect(meta.format).toBe('gif')
    expect(meta.width).toBe(400)
    expect(meta.pages).toBeGreaterThanOrEqual(20)
    expect(buf.length).toBeLessThan(6 * 1024 * 1024)
    expectNoPageError(pageErrors)
  })
})
