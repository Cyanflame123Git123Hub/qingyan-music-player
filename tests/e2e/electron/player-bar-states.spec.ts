/**
 * 底部播放栏关键状态回归：
 * 1) 播放中更改音频输出配置（mpv 被停止重启）后，点击播放必须重新加载并真正播放，
 *    不能出现「按钮翻转为暂停但实际无声」的幽灵态；
 * 2) 暂停后切换下一首自动开始播放，音量 / 静音在切歌后保持；
 */
import { expect, test } from './fixtures/electronApp'
import {
  attachAudioStateCollector,
  attachErrorCollectors,
  controlButton,
  ensureExpandedPlayerBar,
  enterApp,
  expectNoPageError,
  playSong,
  readAudioStates,
} from './fixtures/appHelpers'
import { injectMusic } from './fixtures/testMusic'

async function readMpvState(page: import('@playwright/test').Page) {
  return page.evaluate(async () => {
    const s = await window.electronAPI.mpv.getState()
    return s
      ? {
          path: s.path,
          connected: s.connected,
          mediaLoaded: s.mediaLoaded,
          isPlaying: s.isPlaying,
          isMuted: s.isMuted,
          volume: s.volume,
        }
      : null
  })
}

test.describe('底部播放器状态与恢复', () => {
  test('更改输出配置重启 mpv 后，点击播放可重新加载并真正播放', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)
    await playSong(mainPage, 'e2e-song-a')

    await expect.poll(async () => (await readMpvState(mainPage))?.mediaLoaded ?? false).toBe(true)

    // 播放中修改输出参数 → 主进程停止 mpv 待下次播放按新参数重启
    await mainPage.evaluate(async () => {
      await window.electronAPI.mpv.setAudioOutput({ ao: 'wasapi' })
    })
    await expect(controlButton(mainPage, '播放')).toBeVisible()
    await expect.poll(async () => {
      const s = await readMpvState(mainPage)
      return s ? `${s.connected}:${s.mediaLoaded}:${s.isPlaying}` : 'null'
    }).toBe('false:false:false')

    // 点击播放：应重新 load 曲目而不是对空闲 mpv 发 pause=false
    await controlButton(mainPage, '播放').click()
    await expect(controlButton(mainPage, '暂停')).toBeVisible()
    await expect.poll(async () => readMpvState(mainPage), { timeout: 10000 }).toMatchObject({
      connected: true,
      mediaLoaded: true,
      isPlaying: true,
    })
    expect((await readMpvState(mainPage))?.path ?? '').toContain('e2e-song-a.wav')
    // 真正有音频输出参数（空闲幽灵态下 audio-params 为 null）
    expect(await mainPage.evaluate(() => window.electronAPI.mpv.getAudioParams())).not.toBeNull()
    expect(await mainPage.locator('[role=alert]').count()).toBe(0)

    expectNoPageError(pageErrors)
  })

  test('暂停后切下一首自动开始播放，音量与静音状态保持', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)
    await attachAudioStateCollector(mainPage)
    await playSong(mainPage, 'e2e-song-a')
    await ensureExpandedPlayerBar(mainPage)

    // 暂停 → 下一首：新曲应自动进入播放态，而不是停在暂停/无声
    await controlButton(mainPage, '暂停').click()
    await expect(controlButton(mainPage, '播放')).toBeVisible()
    await controlButton(mainPage, '下一首').click()
    await expect(controlButton(mainPage, '暂停')).toBeVisible({ timeout: 10000 })
    await expect.poll(async () => {
      const states = await readAudioStates(mainPage)
      return states.at(-1)?.song?.title ?? ''
    }).toBe('e2e-song-b')
    await expect.poll(async () => readMpvState(mainPage), { timeout: 10000 }).toMatchObject({
      mediaLoaded: true,
      isPlaying: true,
    })

    // 音量 / 静音在切歌后保持
    await mainPage.getByRole('slider', { name: '音量调节' }).fill('0.4')
    await expect.poll(async () => (await readMpvState(mainPage))?.volume ?? -1).toBeCloseTo(0.4, 1)
    await controlButton(mainPage, '静音').click()
    await expect.poll(async () => (await readMpvState(mainPage))?.isMuted ?? false).toBe(true)

    await controlButton(mainPage, '下一首').click()
    await expect.poll(async () => {
      const states = await readAudioStates(mainPage)
      return states.at(-1)?.song?.title ?? ''
    }).toBe('e2e-song-c')
    await expect.poll(async () => readMpvState(mainPage), { timeout: 10000 }).toMatchObject({
      isPlaying: true,
      isMuted: true,
    })
    expect((await readMpvState(mainPage))?.volume ?? 0).toBeCloseTo(0.4, 1)

    expectNoPageError(pageErrors)
  })
})
