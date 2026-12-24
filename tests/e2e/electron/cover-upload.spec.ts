/**
 * 歌曲封面上传 E2E（多格式 + 已有封面可更换）
 *
 * 验证完整上传链路（真实 IPC + 真实文件系统，仅 stub 原生对话框）：
 * 1. 歌曲详情面板点击封面 → openFiles（stub 返回 PNG）→ song:save-cover 落盘
 *    userData/covers/{songId}.png → 面板内封面图经 local-media:// 加载成功
 * 2. 已有封面的歌曲再次上传 BMP（跨格式更换）→ 新格式落盘、旧格式副本被清理
 * 3. 保存后重开面板：封面持久化（song.cover 已入库并回显）
 *
 * 环境事实：E2E 用独立 userData；图片写入可丢弃的 .e2e-music 夹具目录。
 * covers 目录内容经 electronApp.evaluate 直接读主进程文件系统断言。
 */
import { expect, test } from './fixtures/electronApp'
import type { ElectronApplication } from '@playwright/test'
import {
  attachErrorCollectors,
  clickNav,
  enterApp,
  expectNoPageError,
} from './fixtures/appHelpers'
import { injectMusic, MUSIC_DIR, SONG_TITLES } from './fixtures/testMusic'
import { writeFileSync } from 'fs'
import { join } from 'path'

/** 最小合法 PNG（1x1 像素，base64 常量） */
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

/** 构造最小合法 BMP（1x1，24bpp）——白名单内的第二种格式代表 */
function makeBmp(): Buffer {
  const header = Buffer.alloc(54)
  header.write('BM', 0) // 文件类型
  header.writeUInt32LE(58, 2) // 文件大小（54 头 + 4 字节行数据）
  header.writeUInt32LE(54, 10) // 像素数据偏移
  header.writeUInt32LE(40, 14) // BITMAPINFOHEADER 大小
  header.writeInt32LE(1, 18) // 宽
  header.writeInt32LE(1, 22) // 高
  header.writeUInt16LE(1, 26) // planes
  header.writeUInt16LE(24, 28) // bpp
  header.writeUInt32LE(4, 34) // 图像数据大小（行按 4 字节对齐）
  const pixels = Buffer.from([0x66, 0x33, 0xff, 0x00]) // BGR 像素 + 行填充
  return Buffer.concat([header, pixels])
}

/** 经渲染层真实 IPC（cover:list）读取 covers 目录文件名列表 */
async function listCovers(mainPage: import('@playwright/test').Page): Promise<string[]> {
  const files = await mainPage.evaluate(() => window.electronAPI.listCovers())
  return files.map((f) => f.name)
}

/** stub 原生文件选择对话框：openFiles 直接返回指定文件 */
function stubOpenDialog(electronApp: ElectronApplication, file: string): Promise<void> {
  return electronApp.evaluate(({ dialog }, f) => {
    Object.assign(dialog, {
      showOpenDialog: async () => ({ canceled: false, filePaths: [f] }),
    })
  }, file)
}

test.describe('歌曲封面上传（多格式）', () => {
  test('已有封面的歌曲可跨格式更换（png→bmp），旧格式副本被清理并持久化', async ({ electronApp, mainPage }) => {
    const { pageErrors } = attachErrorCollectors(mainPage)
    await enterApp(mainPage)
    await injectMusic(electronApp, mainPage)
    await clickNav(mainPage, '音乐库')

    // 夹具图片（.e2e-music 可丢弃目录）
    const pngPath = join(MUSIC_DIR, 'cover-upload-a.png')
    const bmpPath = join(MUSIC_DIR, 'cover-upload-b.bmp')
    writeFileSync(pngPath, PNG_BYTES)
    writeFileSync(bmpPath, makeBmp())

    // 音乐库行入口 → 歌曲详情（只读），再进入「编辑歌曲」
    // 行内「查看歌曲详情」按钮已收敛进「更多操作」菜单，定位器随 UI 更新
    const row = mainPage.locator('tr').filter({ hasText: SONG_TITLES[0] })
    await row.getByRole('button', { name: `更多操作 ${SONG_TITLES[0]}` }).click()
    await mainPage.getByRole('menu').getByRole('menuitem', { name: '查看歌曲信息' }).click()
    await expect(mainPage.getByRole('dialog', { name: '歌曲详情' })).toBeVisible()
    await mainPage.getByRole('button', { name: '编辑歌曲' }).first().click()
    await expect(mainPage.getByText('编辑歌曲信息').first()).toBeVisible()

    // ── 第一次上传：PNG ──
    await stubOpenDialog(electronApp, pngPath)
    await mainPage.getByRole('button', { name: '上传或更换封面' }).click()

    // 面板内封面图渲染（alt="封面"）
    const coverImg = mainPage.locator('img[alt="封面"]').first()
    await expect(coverImg).toBeVisible({ timeout: 10000 })
    // local-media:// 实际解码成功（naturalWidth > 0，排除「元素在但加载失败」）
    await expect
      .poll(() => coverImg.evaluate((el) => (el as HTMLImageElement).naturalWidth), { timeout: 10000 })
      .toBeGreaterThan(0)

    // covers 目录落盘 {songId}.png
    let files = await listCovers(mainPage)
    expect(files.filter((f) => f.endsWith('.png'))).toHaveLength(1)

    // ── 第二次上传：BMP（跨格式更换，验证「已有封面仍可上传」） ──
    await stubOpenDialog(electronApp, bmpPath)
    await mainPage.getByRole('button', { name: '上传或更换封面' }).click()

    // 第二次上传是异步的：旧 PNG 图片元素会立即满足 visible / naturalWidth>0，
    // 必须先轮询到封面 src 已切换为 .bmp，再断言磁盘终态，避免在 IPC 完成前读目录。
    await expect
      .poll(() => coverImg.evaluate((el) => (el as HTMLImageElement).getAttribute('src') ?? ''), {
        timeout: 10000,
      })
      .toContain('.bmp')
    await expect(coverImg).toBeVisible({ timeout: 10000 })
    await expect
      .poll(() => coverImg.evaluate((el) => (el as HTMLImageElement).naturalWidth), { timeout: 10000 })
      .toBeGreaterThan(0)

    // 旧 .png 副本被清理，仅剩新 .bmp（文件清理与写入在同一 IPC 内完成，轮询到终态）
    await expect
      .poll(async () => {
        const current = await listCovers(mainPage)
        return {
          png: current.filter((f) => f.endsWith('.png')).length,
          bmp: current.filter((f) => f.endsWith('.bmp')).length,
        }
      }, { timeout: 10000 })
      .toEqual({ png: 0, bmp: 1 })
    files = await listCovers(mainPage)
    expect(files.filter((f) => f.endsWith('.png'))).toHaveLength(0)
    expect(files.filter((f) => f.endsWith('.bmp'))).toHaveLength(1)

    // ── 保存并重开面板：封面持久化 ──
    await mainPage.getByRole('button', { name: '保存', exact: true }).click()
    await expect(mainPage.getByText('歌曲详情')).toHaveCount(0, { timeout: 10000 })

    await row.getByRole('button', { name: `更多操作 ${SONG_TITLES[0]}` }).click()
    await mainPage.getByRole('menu').getByRole('menuitem', { name: '查看歌曲信息' }).click()
    await mainPage.getByRole('button', { name: '编辑歌曲' }).first().click()
    await expect(mainPage.locator('img[alt="封面"]').first()).toBeVisible({ timeout: 10000 })

    expectNoPageError(pageErrors)
  })
})
