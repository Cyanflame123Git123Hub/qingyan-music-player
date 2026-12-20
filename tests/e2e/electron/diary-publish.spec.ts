/**
 * 日记灵感发布模态 E2E
 *
 * 验证重构后的交互链路：编辑器点「发布」→ 居中确认模态（内容预览 + 心情）→
 * 遮罩点击 / ESC 关闭（内容保留）→ 确认发布加载态 → 成功提示 + 瀑布流新增灵感卡；
 * 空内容校验：发布按钮禁用，不弹窗。
 */
import { expect, test } from './fixtures/electronApp'
import { attachErrorCollectors, enterApp, expectNoPageError } from './fixtures/appHelpers'

test.describe('日记灵感发布（确认模态）', () => {
  test('校验→弹窗预览→关闭方式→确认发布→列表更新', async ({ mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage) // 日记为默认首页

    const composer = mainPage.getByText('写点什么…')
    await expect(composer).toBeVisible()

    // ── 空内容校验：发布按钮禁用，不弹窗 ──
    const publishBtn = mainPage.getByRole('button', { name: /发布/ }).first()
    await expect(publishBtn).toBeDisabled()
    await expect(mainPage.getByRole('dialog', { name: '确认发布灵感' })).toHaveCount(0)

    // ── 输入内容 + 选心情 → 点发布 → 居中模态弹出，预览可见 ──
    await mainPage.getByRole('textbox', { name: '日记灵感内容' }).fill('夜跑时单曲循环这首，鼓点像心跳')
    await mainPage.getByRole('button', { name: '专注', exact: true }).click()
    await publishBtn.click()
    const modal = mainPage.getByRole('dialog', { name: '确认发布灵感' })
    await expect(modal).toBeVisible()
    await expect(modal.getByText('夜跑时单曲循环这首，鼓点像心跳')).toBeVisible()
    await expect(modal.getByText('心情：专注')).toBeVisible()

    // ── ESC 关闭：模态消失、编辑器内容保留 ──
    await mainPage.keyboard.press('Escape')
    await expect(modal).toHaveCount(0)
    await expect(mainPage.getByRole('textbox', { name: '日记灵感内容' })).toHaveValue('夜跑时单曲循环这首，鼓点像心跳')

    // ── 再次打开 → 遮罩点击关闭 ──
    await publishBtn.click()
    await expect(modal).toBeVisible()
    // 点击遮罩：取视口右缘中部空白区（顶部 38px 是窗口拖拽区，click 会被拖动吞掉）
    const vp = mainPage.viewportSize() ?? { width: 1200, height: 800 }
    await mainPage.mouse.click(vp.width - 30, Math.round(vp.height / 2))
    await expect(modal).toHaveCount(0)
    await expect(mainPage.getByRole('textbox', { name: '日记灵感内容' })).toHaveValue('夜跑时单曲循环这首，鼓点像心跳')

    // ── 确认发布：加载态 → 成功提示 → 瀑布流新增灵感卡，编辑器清空 ──
    await publishBtn.click()
    await expect(modal).toBeVisible()
    await modal.getByRole('button', { name: /确认发布/ }).click()
    await expect(mainPage.getByText('发布成功')).toBeVisible({ timeout: 5000 })
    await expect(modal).toHaveCount(0)
    await expect(mainPage.getByRole('textbox', { name: '日记灵感内容' })).toHaveValue('')
    // 列表更新：新灵感卡出现在瀑布流。
    // 用 exact 限定到灵感卡片正文 <p>，避免与音乐日历同步生成的事件标签
    // 「发布灵感「…」· 专注」产生 strict mode 多元素命中。
    await expect(mainPage.getByText('夜跑时单曲循环这首，鼓点像心跳', { exact: true })).toBeVisible()

    expectNoPageError(pageErrors)
  })
})
