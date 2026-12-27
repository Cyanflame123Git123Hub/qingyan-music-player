/**
 * 歌词库（未播放态全库歌词管理）E2E
 *
 * 验证 LyricsView 在未播放时渲染全库歌词管理列表：
 * - 空库：显示「歌词库」标题 + 「曲库为空」
 * - 注入真实曲目后：列出全部歌曲 + 歌词状态徽标；「e2e-song-a」因同名 .lrc 自动关联为「已关联」
 * - 搜索：按标题过滤列表
 * - 「仅看缺失」筛选：e2e-song-b / c 无 lrc，命中；e2e-song-a 被过滤
 * - 手动关联：为缺失歌词的歌曲关联一个 .lrc 文件，状态徽标刷新为「已关联」
 * - 编辑保存：打开编辑器修改歌词 → 保存走 lyric:write 落盘（断言文件内容被改写）
 *
 * 环境事实：E2E 用独立 userData；歌曲经 injectMusic 走真实「添加文件夹」生产链路入库。
 * 手动关联 / 编辑保存会向 .e2e-music 写 .lrc 文件（可丢弃目录），用例结束后随目录清理。
 */
import { expect, test } from './fixtures/electronApp'
import {
  attachErrorCollectors,
  clickNav,
  enterApp,
  expectNoPageError,
  playSong,
} from './fixtures/appHelpers'
import { injectMusic, MUSIC_DIR, SONG_TITLES } from './fixtures/testMusic'
import { writeFileSync } from 'fs'
import { join } from 'path'

test.describe('歌词库（未播放态全库歌词管理）', () => {
  test('空库下渲染歌词库空态', async ({ mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await clickNav(mainPage, '歌词')

    await expect(mainPage.getByText('歌词库').first()).toBeVisible()
    await expect(mainPage.getByText('曲库为空')).toBeVisible()
    // 工具栏「仅看缺失」筛选按钮可用
    await expect(mainPage.getByRole('button', { name: /仅看缺失/ })).toBeVisible()

    expectNoPageError(pageErrors)
  })

  test('注入曲目后列出全部歌曲并自动关联同名 lrc', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)

    await clickNav(mainPage, '歌词')
    // 默认已关联；切「全部」核对全库列表（含损坏文件 e2e-broken 也作为条目出现）
    await mainPage.getByRole('button', { name: /^全部/ }).click()
    for (const t of SONG_TITLES) {
      await expect(mainPage.getByText(t).first()).toBeVisible()
    }
    // e2e-song-a 有同名 .lrc：状态徽标「已关联」
    const rowA = mainPage.locator('tr').filter({ hasText: SONG_TITLES[0] })
    await expect(rowA.getByText('已关联').first()).toBeVisible()
    // e2e-song-b 无 lrc：状态徽标「缺失」
    const rowB = mainPage.locator('tr').filter({ hasText: SONG_TITLES[1] })
    await expect(rowB.getByText('缺失').first()).toBeVisible()

    expectNoPageError(pageErrors)
  })

  test('搜索按标题过滤歌词列表', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)
    await clickNav(mainPage, '歌词')
    // 搜索无 lrc 歌曲需先切「全部」（默认已关联只显示有歌词歌曲）
    await mainPage.getByRole('button', { name: /^全部/ }).click()

    await mainPage.getByRole('textbox', { name: '搜索歌词' }).fill(SONG_TITLES[1])
    // 命中行可见
    await expect(mainPage.locator('tr').filter({ hasText: SONG_TITLES[1] }).first()).toBeVisible()
    // 其他歌曲被过滤掉
    await expect(mainPage.locator('tr').filter({ hasText: SONG_TITLES[0] })).toHaveCount(0)

    expectNoPageError(pageErrors)
  })

  test('「仅看缺失」筛选：无 lrc 歌曲命中、已关联被过滤', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)
    await clickNav(mainPage, '歌词')

    await mainPage.getByRole('button', { name: /仅看缺失/ }).click()
    // e2e-song-b（无 lrc）仍在
    await expect(mainPage.locator('tr').filter({ hasText: SONG_TITLES[1] }).first()).toBeVisible()
    // e2e-song-a（已关联）被过滤
    await expect(mainPage.locator('tr').filter({ hasText: SONG_TITLES[0] })).toHaveCount(0)

    expectNoPageError(pageErrors)
  })

  test('手动关联：为缺失歌曲关联 .lrc 后状态徽标刷新为已关联', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)
    await clickNav(mainPage, '歌词')
    // 目标歌曲缺失歌词，先切「全部」使其行内「关联」可达
    await mainPage.getByRole('button', { name: /^全部/ }).click()

    // 预置一个歌词文件，让「手动关联」对话框有可选项
    const target = join(MUSIC_DIR, 'manual-lyric.lrc')
    writeFileSync(target, '[00:00.00] 手动关联的歌词\n[00:01.00] 第二行\n')

    // stub 文件选择对话框：openFiles 直接返回该 .lrc
    await electronApp.evaluate(({ dialog }, file) => {
      Object.assign(dialog, {
        showOpenDialog: async () => ({ canceled: false, filePaths: [file] }),
      })
    }, target)

    // 行内操作收进「更多」菜单：点 e2e-song-b 行「更多」→「关联歌词文件」
    const rowB = mainPage.locator('tr').filter({ hasText: SONG_TITLES[1] })
    await rowB.getByRole('button', { name: `更多 ${SONG_TITLES[1]}` }).click()
    await mainPage.getByRole('menuitem', { name: '关联歌词文件' }).click()

    // 状态徽标刷新为「已关联」（stat 探测新路径存在）
    await expect(mainPage.locator('tr').filter({ hasText: SONG_TITLES[1] }).getByText('已关联').first())
      .toBeVisible({ timeout: 10000 })

    expectNoPageError(pageErrors)
  })

  test('编辑保存：修改歌词内容经 lyric:write 落盘', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)
    await clickNav(mainPage, '歌词')

    // e2e-song-a 有同名 lrc：行内「更多」→「编辑歌词」
    const rowA = mainPage.locator('tr').filter({ hasText: SONG_TITLES[0] })
    await rowA.getByRole('button', { name: `更多 ${SONG_TITLES[0]}` }).click()
    await mainPage.getByRole('menuitem', { name: '编辑歌词' }).click()

    // 编辑器模态出现，载入原内容
    const editor = mainPage.getByRole('dialog')
    await expect(editor).toBeVisible()
    const textarea = editor.locator('textarea')
    await expect(textarea).toBeVisible()
    // 载入原始三行歌词
    await expect(textarea).toContainText('第一句歌词')

    // 追加一行 → 保存
    await textarea.fill('[00:03.00] E2E 编辑新增行\n' + (await textarea.inputValue()))
    await editor.getByRole('button', { name: /保存/ }).click()

    // 编辑器关闭（保存成功后 onSaved(true)）
    await expect(editor).toBeHidden({ timeout: 10000 })

    // 断言文件已被 lyric:write 改写（含新增行 + CRLF 归一化）
    const lrcFile = join(MUSIC_DIR, `${SONG_TITLES[0]}.lrc`)
    const saved = await mainPage.evaluate(async (p) => {
      const text = await window.electronAPI.readLyricFile(p)
      return text ?? ''
    }, lrcFile)
    expect(saved).toContain('E2E 编辑新增行')

    expectNoPageError(pageErrors)
  })

  test('歌词金句卡片模态挂 body（Portal），视图滚动后仍在视口可见', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)
    // e2e-song-a 自带同名 .lrc：播放后歌词页有金句卡片入口
    await playSong(mainPage, SONG_TITLES[0])
    await clickNav(mainPage, '歌词')
    await expect(mainPage.getByRole('button', { name: '生成歌词卡片' })).toBeVisible({ timeout: 10000 })
    await mainPage.getByRole('button', { name: '生成歌词卡片' }).click()

    const dialog = mainPage.getByRole('dialog', { name: '歌词金句分享卡片' })
    await expect(dialog).toBeVisible()

    // Portal 修复守护：模态必须挂到 document.body，且不在 .view-enter（带
    // will-change:transform 的动画层）内——否则 fixed 定位基准被祖先 transform
    // 劫持，歌词页滚动后模态被推出视口（即用户报告的「卡片 UI 看不到」根因）
    await mainPage.evaluate(() => {
      const dlg = document.querySelector<HTMLElement>('[role="dialog"][aria-label="歌词金句分享卡片"]')
      if (!dlg) throw new Error('卡片模态未挂载')
      if (dlg.closest('.view-enter')) throw new Error('卡片模态仍在 .view-enter 变换层内（未走 Portal）')
      if (!document.body.contains(dlg)) throw new Error('卡片模态未挂到 body')
    })

    // 滚动视图容器后（scrollTop 被钳位也无妨），模态仍占据视口、不被推出
    await mainPage.evaluate(() => {
      const view = document.querySelector<HTMLDivElement>('.view-enter')
      if (view) view.scrollTop = 400
    })
    const box = await dialog.boundingBox()
    expect(box, '滚动视图后卡片模态应在视口内').toBeTruthy()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.y).toBeGreaterThanOrEqual(0)
    await expect(dialog).toBeVisible()

    expectNoPageError(pageErrors)
  })
})
