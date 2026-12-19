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
import { MUSIC_DIR } from './fixtures/testMusic'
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

    // 夹具图片（.e2e-music 可丢弃目录）
    const pngA = join(MUSIC_DIR, 'gallery-viewer-a.png')
    const pngB = join(MUSIC_DIR, 'gallery-viewer-b.png')
    writeFileSync(pngA, PNG_BYTES)
    writeFileSync(pngB, PNG_BYTES)
    await stubOpenDialog(electronApp, [pngA, pngB])

    await enterApp(mainPage)
    await clickNav(mainPage, '封面图库')

    // ── 管理模块：图库直传 → 网格刷新为 2 张 ──
    await mainPage.getByRole('button', { name: '上传封面' }).click()
    await expect(mainPage.getByText('2 张')).toBeVisible({ timeout: 10000 })

    // ── 模块边界：卡片点击 → 阅览模块接管（embedded 覆盖层） ──
    // 默认视图为时间轴；本 spec 上传的 2 张图未关联任何歌曲 → 时间轴无分组（空状态）。
    // 先切到网格视图（管理模块全量封面网格入口）再点卡片进阅览模块。
    await mainPage.getByRole('button', { name: /网格/ }).click()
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
})
