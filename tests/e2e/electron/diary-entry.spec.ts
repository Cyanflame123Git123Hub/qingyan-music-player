/**
 * 听歌日记（完整编辑器）E2E
 *
 * 验证：写听歌日记入口 → 必填项校验 → 填写标题/感想保存 → 列表展示 →
 * 详情展示 → 编辑保存 → 列表更新；空曲库时显示曲库空态。
 */
import { expect, test } from './fixtures/electronApp'
import { attachErrorCollectors, enterApp, expectNoPageError } from './fixtures/appHelpers'

test.describe('听歌日记创建与编辑', () => {
  test('必填校验→保存→列表→详情→编辑更新', async ({ mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)

    await mainPage.getByRole('button', { name: '写听歌日记' }).click()
    const editor = mainPage.getByRole('dialog', { name: '写听歌日记' })
    await expect(editor).toBeVisible()

    // 空曲库空态（新隔离 userData 未扫描音乐）
    await expect(editor.getByText('曲库暂无歌曲，请先扫描添加音乐文件夹')).toBeVisible()

    // 必填项校验：直接保存 → 就地提示，不关闭
    await editor.getByRole('button', { name: '保存日记' }).click()
    await expect(editor.getByText('请完善必填项后再保存')).toBeVisible()
    await expect(editor.getByText('请填写日记标题')).toBeVisible()
    await expect(editor.getByText('请填写听歌感想')).toBeVisible()
    await expect(editor).toBeVisible()

    // 填写标题与感想，选心情后保存
    await editor.getByLabel(/日记标题/).fill('雨夜与老歌')
    await editor.getByLabel(/听歌感想/).fill('窗外下着雨，副歌响起时忽然想起从前')
    await editor.getByRole('button', { name: '怀旧', exact: true }).click()
    await editor.getByRole('button', { name: '保存日记' }).click()
    await expect(editor).toHaveCount(0)
    await expect(mainPage.getByText('日记已保存到列表')).toBeVisible()

    // 列表卡片展示标题与内容
    await expect(mainPage.getByRole('button', { name: '雨夜与老歌', exact: true })).toBeVisible()
    await expect(mainPage.getByText('窗外下着雨，副歌响起时忽然想起从前', { exact: true })).toBeVisible()

    // 详情展示
    await mainPage.getByRole('button', { name: '详情', exact: true }).first().click()
    const detail = mainPage.getByRole('dialog', { name: '日记详情：雨夜与老歌' })
    await expect(detail).toBeVisible()
    await expect(detail.getByText('窗外下着雨，副歌响起时忽然想起从前')).toBeVisible()
    await expect(detail.getByText('怀旧', { exact: true })).toBeVisible()

    // 从详情进入编辑
    await detail.getByRole('button', { name: '编辑' }).click()
    const editDialog = mainPage.getByRole('dialog', { name: '编辑听歌日记' })
    await expect(editDialog).toBeVisible()
    await expect(editDialog.getByLabel(/日记标题/)).toHaveValue('雨夜与老歌')
    await editDialog.getByLabel(/日记标题/).fill('雨夜与老歌 · 续')
    await editDialog.getByRole('button', { name: '保存修改' }).click()
    await expect(editDialog).toHaveCount(0)

    // 列表更新为新标题
    await expect(mainPage.getByRole('button', { name: '雨夜与老歌 · 续', exact: true })).toBeVisible()
    expectNoPageError(pageErrors)
  })
})
