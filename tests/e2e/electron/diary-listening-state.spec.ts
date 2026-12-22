/**
 * 日记「正在听」状态 E2E：
 * 1) 播放中日记卡显示「正在听」与当前曲目高亮；暂停后不再残留播放态；
 * 2) 真实收听秒数不被 1s 计时器与状态订阅重复累加。
 */
import { expect, test } from './fixtures/electronApp'
import {
  attachErrorCollectors,
  clickNav,
  enterApp,
  expectNoPageError,
  playSong,
} from './fixtures/appHelpers'
import { injectMusic } from './fixtures/testMusic'

test.describe('听歌日记正在听状态', () => {
  test('播放中显示正在听，暂停后清除，收听秒数不重复累加', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)
    await playSong(mainPage, 'e2e-song-a')

    await clickNav(mainPage, '日记')
    await expect(mainPage.getByText('正在听', { exact: true }).first()).toBeVisible({ timeout: 5000 })

    // 播放约 1.2 秒后按空格暂停（无需离开日记页），结算应接近真实时长
    await mainPage.waitForTimeout(1200)
    await mainPage.keyboard.press('Space')
    await expect(mainPage.getByText('正在听', { exact: true })).toHaveCount(0)
    await expect(mainPage.getByText('今日在听', { exact: true })).toBeVisible()

    const listened = await mainPage.evaluate(() => {
      const raw = localStorage.getItem('qingyan-diary')
      if (!raw) return -1
      const data = JSON.parse(raw)
      const records = data?.state?.dailyRecords ?? {}
      const keys = Object.keys(records)
      if (keys.length === 0) return -1
      return records[keys[keys.length - 1]].totalListenSeconds as number
    })
    expect(listened).toBeGreaterThanOrEqual(1)
    expect(listened).toBeLessThanOrEqual(3)
    expectNoPageError(pageErrors)
  })
})
