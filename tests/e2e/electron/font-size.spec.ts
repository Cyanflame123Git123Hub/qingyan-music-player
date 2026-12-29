/**
 * 字体大小自定义 E2E
 *
 * 验证链路（真实渲染层 + localStorage 持久化）：
 * 1. 个性主题页滑块调节 → --font-scale 实时写入 html（无刷新预览），正文计算字号同步缩放
 * 2. 步长按钮 ±2px 与上下边界钳位（到边界后按钮禁用）
 * 3. 重置按钮恢复基准 13px（scale=1）
 * 4. 持久化记忆：reload 后自动恢复上次字号（--font-scale 不变）
 */
import { expect, test } from './fixtures/electronApp'
import { attachErrorCollectors, clickNav, dismissUsageTips, enterApp, expectNoPageError } from './fixtures/appHelpers'

/** 读取 html 根元素当前的 --font-scale（App effect 写入的 inline style） */
function readFontScale(page: import('@playwright/test').Page): Promise<string> {
  return page.evaluate(() =>
    document.documentElement.style.getPropertyValue('--font-scale').trim())
}

/** 通过原生 input 事件驱动 React 受控 range 滑块（Playwright fill 不支持 range 类型） */
function setSlider(page: import('@playwright/test').Page, value: number): Promise<void> {
  return page.locator('input[aria-label="字体大小"]').evaluate((el, v) => {
    const input = el as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype, 'value',
    )?.set
    setter?.call(input, String(v))
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }, value)
}

test.describe('字体大小自定义', () => {
  test('滑块实时生效 → 步长边界钳位 → 持久化恢复 → 重置基准', async ({ mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await clickNav(mainPage, '个性主题')

    // 基准态：默认 13px → scale 1.0000
    await expect(mainPage.locator('input[aria-label="字体大小"]')).toHaveValue('13')
    expect(await readFontScale(mainPage)).toBe('1.0000')

    // ── 滑块调节 18px：实时写入 --font-scale（无刷新），正文计算字号同步缩放 ──
    await setSlider(mainPage, 18)
    await expect
      .poll(() => readFontScale(mainPage), { timeout: 3000 })
      .toBe((18 / 13).toFixed(4))
    // 全站令牌缩放实证：预览样张正文（fs-md=13px 基准）计算字号 ≈ 18px
    const preview = mainPage.getByText('正文预览 青焰音乐日记')
    await expect
      .poll(async () => {
        const fs = await preview.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))
        return Math.round(fs)
      }, { timeout: 3000 })
      .toBe(18)

    // ── 步长按钮：18 +2 → 20（上限），按钮到达边界后禁用 ──
    await mainPage.getByRole('button', { name: '增大字体' }).click()
    await expect(mainPage.locator('input[aria-label="字体大小"]')).toHaveValue('20')
    await expect(mainPage.getByRole('button', { name: '增大字体' })).toBeDisabled()
    await expect.poll(() => readFontScale(mainPage)).toBe((20 / 13).toFixed(4))
    // 下限按钮在 20 时仍可用 → −2 回 18
    await mainPage.getByRole('button', { name: '减小字体' }).click()
    await expect(mainPage.locator('input[aria-label="字体大小"]')).toHaveValue('18')

    // ── 持久化记忆：reload 后自动恢复 18px（scale 不变） ──
    // reload 会回到欢迎页，重新进入应用外壳
    await mainPage.reload()
    const start = mainPage.getByRole('button', { name: '开始使用' })
    await expect(start).toBeVisible({ timeout: 15000 })
    await start.click()
    await expect(mainPage.locator('.app-shell')).toBeVisible({ timeout: 15000 })
    await dismissUsageTips(mainPage)
    await expect.poll(() => readFontScale(mainPage), { timeout: 5000 })
      .toBe((18 / 13).toFixed(4))

    // ── 重置：恢复基准 13px ──
    await clickNav(mainPage, '个性主题')
    await mainPage.getByRole('button', { name: /恢复默认 13px|重置/ }).click()
    await expect(mainPage.locator('input[aria-label="字体大小"]')).toHaveValue('13')
    await expect.poll(() => readFontScale(mainPage)).toBe('1.0000')

    expectNoPageError(pageErrors)
  })
})
