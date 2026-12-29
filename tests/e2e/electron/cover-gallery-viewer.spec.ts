/**
 * 封面图库架构拆分 E2E（管理模块 ⇄ 阅览模块）
 *
 * 验证拆分后的完整链路（真实 IPC + 真实文件系统，仅 stub 原生对话框）：
 * 1. 管理模块：图库直传（openFiles stub 返回 2 张 PNG → covers 落盘 → 网格刷新）
 * 2. 模块边界：网格卡片点击 → onOpenViewer(纯数据列表) → 独立 CoverViewer 接管
 * 3. 阅览模块：放大/幻灯片/时间轴三模式切换共享同一数据（索引连续、无需重载），
 *    幻灯片速度调节、上一张/下一张、Esc 关闭后管理面板状态保持
 */
import { expect, test } from './fixtures/electronApp'
import {
  attachErrorCollectors,
  clickNav,
  enterApp,
  expectNoPageError,
} from './fixtures/appHelpers'
import { injectMusic, MUSIC_DIR } from './fixtures/testMusic'
import { writeFileSync } from 'fs'
import { join } from 'path'

/** 最小合法 PNG（1x1 像素，base64 常量） */
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

/** stub 原生文件选择对话框：openFiles 返回多个文件（批量上传） */
function stubOpenDialog(electronApp: import('@playwright/test').ElectronApplication, files: string[]): Promise<void> {
  return electronApp.evaluate(({ dialog }, f) => {
    Object.assign(dialog, {
      showOpenDialog: async () => ({ canceled: false, filePaths: f }),
    })
  }, files)
}

test.describe('封面图库拆分（管理 + 阅览）', () => {
  test('管理模块上传 → 阅览模块三模式浏览 → Esc 关闭回管理面板', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)

    await enterApp(mainPage)
    // cover:upload 受 isPathInAllowedRoot 白名单约束：必须先经 injectMusic 授权 .e2e-music
    await injectMusic(electronApp, mainPage)

    // 夹具图片（.e2e-music 可丢弃目录）
    const pngA = join(MUSIC_DIR, 'gallery-viewer-a.png')
    const pngB = join(MUSIC_DIR, 'gallery-viewer-b.png')
    writeFileSync(pngA, PNG_BYTES)
    writeFileSync(pngB, PNG_BYTES)
    // injectMusic 内部会 stub 目录对话框，须在注入完成后再 stub 文件选择对话框
    await stubOpenDialog(electronApp, [pngA, pngB])

    await clickNav(mainPage, '封面图库')

    // ── 管理模块：图库直传 → 网格刷新为 2 张 ──
    await mainPage.getByRole('button', { name: '上传封面' }).click()
    // 默认「已关联」筛选下头部显示时间轴分组数（0 张），须用「全部」计数确认上传成功
    await expect(mainPage.getByRole('button', { name: /^全部 2$/ })).toBeVisible({ timeout: 10000 })

    // ── 模块边界：卡片点击 → 阅览模块接管（embedded 覆盖层） ──
    // 默认视图为时间轴；本 spec 上传的 2 张图未关联任何歌曲 → 时间轴无分组（空状态）。
    // 切「全部」默认进入动态画册（不铺开卡片），可经「返回管理」切回网格管理再点卡片进阅览模块。
    await mainPage.getByRole('button', { name: /^全部/ }).click()
    await expect(mainPage.getByRole('button', { name: '动态画册' })).toHaveAttribute('aria-pressed', 'true')
    await expect(mainPage.getByTestId('slideshow-thumb-strip')).toBeVisible()
    await mainPage.getByRole('button', { name: '返回管理' }).click()
    await mainPage.getByRole('button', { name: /网格/ }).click()
    await expect(mainPage.getByText('2 张')).toBeVisible()
    await mainPage.getByTitle('点击放大阅览').first().click()
    const viewer = mainPage.getByRole('dialog', { name: '封面阅览' })
    await expect(viewer).toBeVisible()
    // 初始定位与计数（列表共 2 张，初始索引取决于网格顺序）
    await expect(viewer.getByText(/\/ 2/)).toBeVisible()

    // 记录当前索引，切换模式后必须保持（无感切换共享 index）
    const idxBefore = await viewer.getByText(/\d+ \/ 2/).textContent()

    // ── 幻灯片模式：速度调节 + 上一张/下一张 ──
    await viewer.getByRole('button', { name: /幻灯片/ }).click()
    await expect(viewer.getByRole('button', { name: /轮播/ })).toBeVisible()
    await viewer.getByRole('button', { name: /轮播/ }).click()
    await expect(viewer.getByRole('button', { name: /暂停/ })).toBeVisible()
    await viewer.getByRole('button', { name: /暂停/ }).click() // 关掉轮播避免定时切图干扰断言
    await viewer.getByTitle('下一张（→）').click()
    const idxAfter = await viewer.getByText(/\d+ \/ 2/).textContent()
    expect(idxAfter).not.toBe(idxBefore)

    // ── 时间轴模式：懒加载缩略图按日分组 ──
    await viewer.getByRole('button', { name: /时间轴/ }).click()
    await expect(viewer.getByTitle(/第 \d+ 张/).first()).toBeVisible()

    // ── Esc 关闭 → 回管理面板（2 张状态保持） ──
    await mainPage.keyboard.press('Escape')
    await expect(viewer).toHaveCount(0)
    await expect(mainPage.getByText('2 张')).toBeVisible()

    expectNoPageError(pageErrors)
  })

  test('「退出管理页」归属单歌曲管理层级：图库总览无此按钮，网格「管理封面」进入后退出返回总览', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)

    // 上传与 e2e-song-a 同名的封面（同名推断态），供网格卡片「管理封面」进入单歌曲管理页
    const pngPath = join(MUSIC_DIR, 'e2e-song-a.png')
    writeFileSync(pngPath, PNG_BYTES)
    await stubOpenDialog(electronApp, [pngPath])

    await clickNav(mainPage, '封面图库')
    await expect(mainPage.getByRole('heading', { name: '封面图库', level: 2 })).toBeVisible()

    // 层级要求：封面图库 / 时间轴 → 管理 → 退出管理页；图库总览本身不展示「退出管理页」
    await expect(mainPage.getByRole('button', { name: '退出管理页', exact: true })).toHaveCount(0)
    await expect(mainPage.getByRole('group', { name: '视图切换' })).toBeVisible()

    // 上传后切「全部 / 网格」显示同名推断封面 → 点卡片「管理封面」进入（与时间轴「管理」同一管理视图）
    await mainPage.getByRole('button', { name: '上传封面' }).click()
    await expect(mainPage.getByRole('button', { name: /^全部 1$/ })).toBeVisible({ timeout: 10000 })
    await mainPage.getByRole('button', { name: /^全部/ }).click()
    await mainPage.getByRole('button', { name: /网格/ }).click()
    const manageBtn = mainPage.getByRole('button', { name: '管理封面', exact: true })
    await expect(manageBtn).toHaveCount(1)
    await expect(manageBtn).toBeVisible()
    await manageBtn.click()

    await expect(mainPage.getByRole('button', { name: '退出管理页', exact: true })).toBeVisible()
    await expect(mainPage.getByText('该歌曲暂无关联封面')).toBeVisible({ timeout: 10000 })
    // 同名推断态直进管理页不得误建关联索引
    const assocAfterInferred = await mainPage.evaluate(async () => window.electronAPI.getCoverAssociations())
    expect(Object.values(assocAfterInferred).some((e) => e.order.includes('e2e-song-a.png'))).toBe(false)

    // 退出管理页 → 回到封面图库总览（保留时间轴/网格视图切换）
    await mainPage.getByRole('button', { name: '退出管理页', exact: true }).click()
    await expect(mainPage.getByRole('button', { name: '退出管理页', exact: true })).toHaveCount(0)
    await expect(mainPage.getByRole('group', { name: '视图切换' })).toBeVisible()
    await expect(mainPage.getByRole('heading', { name: '封面图库', level: 2 })).toBeVisible()

    expectNoPageError(pageErrors)
  })

  test('卡片「关联歌曲」：搜索多选关联为共享引用（原卡片已关联且不复制封面）', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)

    const pngPath = join(MUSIC_DIR, 'gallery-assoc-cover.png')
    writeFileSync(pngPath, PNG_BYTES)
    await stubOpenDialog(electronApp, [pngPath])

    await clickNav(mainPage, '封面图库')
    await mainPage.getByRole('button', { name: '上传封面' }).click()
    await expect(mainPage.getByRole('button', { name: /^全部 1$/ })).toBeVisible({ timeout: 10000 })
    // 默认「已关联」筛选看不到新上传的未关联封面，须先切「全部」
    await mainPage.getByRole('button', { name: /^全部/ }).click()
    await mainPage.getByRole('button', { name: /网格/ }).click()

    // 显式入口：默认收起，点击「关联歌曲」后才展开搜索/歌曲列表
    const linkBtn = mainPage.getByRole('button', { name: '关联歌曲', exact: true }).first()
    await expect(linkBtn).toBeVisible()
    await linkBtn.click()
    const search = mainPage.getByLabel('关联歌曲搜索：gallery-assoc-cover')
    await expect(search).toBeVisible()
    await search.fill('e2e-song-a')
    await mainPage.getByRole('button', { name: /e2e-song-a/ }).first().click()
    await mainPage.getByRole('button', { name: /^关联（1）$/ }).click()

    // 关联成功后原封面卡片立即显示「已关联」徽标与关联歌曲名
    await expect(mainPage.getByText('已关联', { exact: true })).toBeVisible({ timeout: 10000 })
    await expect(mainPage.getByText('e2e-song-a', { exact: true })).toBeVisible()

    // 共享引用（不复制文件）：covers 目录仍只有原封面一张，关联索引直接引用该文件名
    const state = await mainPage.evaluate(async () => {
      const covers = await window.electronAPI.listCovers()
      const assoc = await window.electronAPI.getCoverAssociations()
      return { coverNames: covers.map((c) => c.name), assoc }
    })
    expect(state.coverNames).toEqual(['gallery-assoc-cover.png'])
    const linkedEntry = Object.values(state.assoc).find((e) => e.order.includes('gallery-assoc-cover.png'))
    expect(linkedEntry, '关联索引应登记该封面文件').toBeTruthy()

    expectNoPageError(pageErrors)
  })

  test('时间轴「管理」内关联歌曲：共享引用不复制封面，返回时间轴刷新分组', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)

    const pngPath = join(MUSIC_DIR, 'gallery-timeline-assoc.png')
    writeFileSync(pngPath, PNG_BYTES)
    await stubOpenDialog(electronApp, [pngPath])

    await clickNav(mainPage, '封面图库')
    await mainPage.getByRole('button', { name: '上传封面' }).click()
    await expect(mainPage.getByRole('button', { name: /^全部 1$/ })).toBeVisible({ timeout: 10000 })

    // 先通过网格卡片关联到 e2e-song-a，生成时间轴分组
    await mainPage.getByRole('button', { name: /^全部/ }).click()
    await mainPage.getByRole('button', { name: /网格/ }).click()
    await mainPage.getByRole('button', { name: '关联歌曲', exact: true }).first().click()
    const gridSearch = mainPage.getByLabel('关联歌曲搜索：gallery-timeline-assoc')
    await gridSearch.fill('e2e-song-a')
    await mainPage.getByRole('button', { name: /e2e-song-a/ }).first().click()
    await mainPage.getByRole('button', { name: /^关联（1）$/ }).click()
    await expect(mainPage.getByText('已关联', { exact: true })).toBeVisible({ timeout: 10000 })
    await expect(mainPage.getByText('e2e-song-a', { exact: true })).toBeVisible()

    // 默认时间轴 → 点击分组「管理」进入单歌曲管理
    await mainPage.getByRole('button', { name: /时间轴/ }).click()
    const timelineManageButtons = mainPage.getByRole('button', { name: '管理', exact: true })
    await expect(timelineManageButtons).toHaveCount(1, { timeout: 10000 })
    await timelineManageButtons.first().click()

    // 管理页自动预览首张封面，「关联歌曲」与「退出管理页」入口可用
    const linkBtn = mainPage.getByRole('button', { name: '关联歌曲', exact: true })
    await expect(linkBtn).toBeVisible()
    await expect(linkBtn).toBeEnabled()
    await expect(mainPage.getByRole('button', { name: '退出管理页', exact: true })).toBeVisible()
    await linkBtn.click()

    const assocSearch = mainPage.getByLabel('关联歌曲搜索：gallery-timeline-assoc')
    await expect(assocSearch).toBeVisible()
    // 已关联的 e2e-song-a 在候选中禁用，改选 e2e-song-b
    await assocSearch.fill('e2e-song-a')
    // 候选按钮的 title 精确区分「已关联」禁用态，避免误命中管理页头部的歌曲详情按钮
    await expect(mainPage.getByTitle('该歌曲已关联此封面')).toBeDisabled()
    await assocSearch.fill('e2e-song-b')
    await mainPage.getByRole('button', { name: /e2e-song-b/ }).first().click()
    await mainPage.getByRole('button', { name: /^关联（1）$/ }).click()

    // 成功提示 + 预览信息刷新为两首歌曲
    await expect(mainPage.getByText(/已将「gallery-timeline-assoc」关联到 1 首歌曲/)).toBeVisible({ timeout: 10000 })
    const linkedSummary = mainPage.getByText(/^已关联：/).first()
    await expect(linkedSummary).toContainText('e2e-song-a')
    await expect(linkedSummary).toContainText('e2e-song-b')

    // 共享引用：covers 目录仍只有原封面一张，关联索引登记两首歌曲
    const state = await mainPage.evaluate(async () => {
      const covers = await window.electronAPI.listCovers()
      const assoc = await window.electronAPI.getCoverAssociations()
      return { coverNames: covers.map((c) => c.name), assoc }
    })
    expect(state.coverNames).toEqual(['gallery-timeline-assoc.png'])
    const owners = Object.entries(state.assoc).filter(([, e]) => e.order.includes('gallery-timeline-assoc.png'))
    expect(owners).toHaveLength(2)

    // 退出管理页 → 返回封面图库时间轴：同一封面聚合为两首歌的分组
    await mainPage.getByRole('button', { name: '退出管理页', exact: true }).click()
    await expect(mainPage.getByRole('button', { name: '管理', exact: true })).toHaveCount(2, { timeout: 10000 })

    expectNoPageError(pageErrors)
  })

  test('网格卡片「管理封面」：单引用直进管理页，多引用弹候选选择后进入对应歌曲', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)

    const pngPath = join(MUSIC_DIR, 'gallery-manage-entry.png')
    writeFileSync(pngPath, PNG_BYTES)
    await stubOpenDialog(electronApp, [pngPath])

    await clickNav(mainPage, '封面图库')
    await mainPage.getByRole('button', { name: '上传封面' }).click()
    await expect(mainPage.getByRole('button', { name: /^全部 1$/ })).toBeVisible({ timeout: 10000 })
    await mainPage.getByRole('button', { name: /^全部/ }).click()
    await mainPage.getByRole('button', { name: /网格/ }).click()

    // ① 关联单首歌曲后，「管理封面」直接进该歌曲管理页（不弹候选）
    await mainPage.getByRole('button', { name: '关联歌曲', exact: true }).first().click()
    await mainPage.getByLabel('关联歌曲搜索：gallery-manage-entry').fill('e2e-song-a')
    await mainPage.getByRole('button', { name: /e2e-song-a/ }).first().click()
    await mainPage.getByRole('button', { name: /^关联（1）$/ }).click()
    await expect(mainPage.getByText('已关联', { exact: true })).toBeVisible({ timeout: 10000 })
    await expect(mainPage.getByText('e2e-song-a', { exact: true })).toBeVisible()

    await mainPage.getByRole('button', { name: '管理封面', exact: true }).first().click()
    await expect(mainPage.getByRole('button', { name: '退出管理页', exact: true })).toBeVisible()
    await expect(mainPage.getByRole('dialog', { name: '选择管理歌曲封面' })).toHaveCount(0)
    await expect(mainPage.getByText('e2e-song-a', { exact: true })).toBeVisible()
    // 单歌曲管理页内可管理该歌曲封面（设主封面等），且隐藏全库视图切换
    await expect(mainPage.getByRole('group', { name: '视图切换' })).toHaveCount(0)

    await mainPage.getByRole('button', { name: '退出管理页', exact: true }).click()
    await expect(mainPage.getByRole('group', { name: '视图切换' })).toBeVisible()

    // ② 同一封面再关联到 e2e-song-b → 共享引用下「管理封面」弹候选，选 e2e-song-b 进入其管理页
    await mainPage.getByRole('button', { name: '关联歌曲', exact: true }).first().click()
    await mainPage.getByLabel('关联歌曲搜索：gallery-manage-entry').fill('e2e-song-b')
    await mainPage.getByRole('button', { name: /e2e-song-b/ }).first().click()
    await mainPage.getByRole('button', { name: /^关联（1）$/ }).click()
    await expect(mainPage.getByText('已关联 · 2 首共享', { exact: true })).toBeVisible({ timeout: 10000 })
    await expect(mainPage.getByText(/e2e-song-a.*e2e-song-b|e2e-song-b.*e2e-song-a/)).toBeVisible()

    await mainPage.getByRole('button', { name: '管理封面', exact: true }).first().click()
    const picker = mainPage.getByRole('dialog', { name: '选择管理歌曲封面' })
    await expect(picker).toBeVisible()
    await expect(picker.getByRole('button', { name: /e2e-song-a/ })).toBeVisible()
    await picker.getByRole('button', { name: /e2e-song-b/ }).click()
    await expect(picker).toHaveCount(0)
    await expect(mainPage.getByRole('button', { name: '退出管理页', exact: true })).toBeVisible()
    await expect(mainPage.getByText('e2e-song-b', { exact: true })).toBeVisible()

    // 共享引用：covers 目录仍只有原封面一张
    const covers = await mainPage.evaluate(async () => (await window.electronAPI.listCovers()).map((c) => c.name))
    expect(covers).toEqual(['gallery-manage-entry.png'])

    expectNoPageError(pageErrors)
  })
})
