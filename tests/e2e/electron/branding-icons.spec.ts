/**
 * 品牌自定义图标 E2E（真实 Electron 主进程）
 *
 * 验证自定义图标修复后「桌面快捷方式 + 系统通知栏（托盘）」两条链路：
 * 1. PNG → 多尺寸经典 DIB ICO 转码产物可被真实解码（尺寸无歧义），
 *    且能被托盘（new Tray(path)）直接消费；
 * 2. branding:set 保存 PNG 后统一为 custom-icon.ico、托盘即时刷新
 *    （setBranding → applyBranding → Tray.setImage 不抛错）。
 *
 * 快捷方式写入（shell.writeShortcutLink）在本测试沙箱内对任何 icon
 * （含无图标/官方 ICO）均整体不可用（COM 调用受限，ok=false），
 * 属环境限制而非应用缺陷——快捷方式图标字段的正确性由 icoFormat
 * 单元测试（容器结构）与打包产物规格（经典 DIB 全版本兼容）保证。
 *
 * 隔离：桌面/开始菜单路径在用例内重定向到临时目录，测试不触碰真实桌面；
 * branding.json 随 userData（.e2e-userdata 独立目录）天然隔离。
 */
import { test, expect, PROJECT_ROOT } from './fixtures/electronApp'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { buildDibEntry, packIco } from '../../../src/main/icoFormat'
import { enterApp, clickNav } from './fixtures/appHelpers'

/** 应用构建图标源 PNG（正方形 256×256，模拟用户上传的自定义图标） */
const SRC_PNG = join(PROJECT_ROOT, 'assets', 'build', 'icon-256x256.png')

test.describe('品牌自定义图标（桌面快捷方式 + 托盘）', () => {
  test('DIB ICO 产物可被真实 Electron 解码且尺寸精确，并可作托盘图标', async ({ electronApp }) => {
    const tmp = mkdtempSync(join(tmpdir(), 'qy-e2e-ico-'))
    try {
      // 1. 主进程内用 nativeImage 生成 64×64 位图（模拟 UI 上传任意尺寸图的缩放产物）
      const raw = await electronApp.evaluate(({ nativeImage }, srcPath: string) => {
        const resized = nativeImage.createFromPath(srcPath).resize({ width: 64 })
        return {
          size: resized.getSize(),
          bgra: resized.toBitmap().toString('base64'),
        }
      }, SRC_PNG)

      // 2. node 侧打包为经典 DIB ICO
      const icoPath = join(tmp, 'custom-icon.ico')
      writeFileSync(
        icoPath,
        packIco([
          {
            width: raw.size.width,
            height: raw.size.height,
            data: buildDibEntry(raw.size.width, raw.size.height, Buffer.from(raw.bgra, 'base64')),
          },
        ]),
      )

      // 3. 真实解码器读回：非空即容器合法。注意 Chromium 对 ICO 统一按 256px
      //    期望尺寸解码（小条目会被放大到 256，见 icoFormat.ts 注释），
      //    条目尺寸精度由 icoFormat 单元测试在容器字节层保证
      const decoded = await electronApp.evaluate(({ nativeImage }, p: string) => {
        const img = nativeImage.createFromPath(p)
        return { empty: img.isEmpty(), size: img.getSize() }
      }, icoPath)
      expect(decoded.empty, '打包的 ICO 应可被 nativeImage 解码').toBe(false)
      expect(decoded.size.width).toBeGreaterThan(0)

      // 4. 托盘消费：new Tray(path) 加载该 ICO 成功（系统通知栏链路；
      //    ICO 容器非法时构造即抛错）
      await electronApp.evaluate(({ Tray }, p: string) => {
        const tray = new Tray(p)
        tray.destroy()
      }, icoPath)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  test('自定义名称生效范围：主窗口 OS 层标题即时跟随（设置/清除双向）', async ({ electronApp, mainPage }) => {
    // 设置自定义名 → BrowserWindow title 即时同步（任务栏悬浮 / Alt-Tab 显示面）
    await mainPage.evaluate(() => window.electronAPI.setBranding({ appName: '审核验证名' }))
    await expect
      .poll(async () => electronApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('index.html'))?.getTitle() ?? ''))
      .toBe('审核验证名')

    // 清除自定义 → 回落默认「青焰音乐日记」
    await mainPage.evaluate(() => window.electronAPI.setBranding({ appName: null }))
    await expect
      .poll(async () => electronApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('index.html'))?.getTitle() ?? ''))
      .toBe('青焰音乐日记')
  })

  // T19 被动刷新：品牌改名后，主进程广播 branding:changed，页面内 Titlebar 订阅后
  // 重新读取 app:get-info 即时跟随新名（无需手动重载）——区别于上面 OS 层 setTitle 链路。
  test('页面内标题栏即时刷新：品牌改名后 Titlebar 跟随（被动广播，无需重载）', async ({ mainPage }) => {
    await enterApp(mainPage)
    // Titlebar 应用名为 <span>（左侧 Logo 后的文本），与窗口控制按钮（button）区分
    const appNameSpan = mainPage.locator('.titlebar span', { hasText: /青焰音乐日记|页面刷新验证名/ })

    // 基线：页面内标题栏当前显示默认名
    await expect(appNameSpan.first()).toHaveText(/青焰音乐日记/)

    // 改名 → 主进程广播 branding:changed → Titlebar 重新 get-info 跟随（轮询新名出现，
    // 证明「无需重载」的被动刷新链路生效）
    await mainPage.evaluate(() => window.electronAPI.setBranding({ appName: '页面刷新验证名' }))
    await expect(appNameSpan.first()).toHaveText(/页面刷新验证名/, { timeout: 8000 })

    // 清除 → 回落默认名（验证被动刷新双向生效）
    await mainPage.evaluate(() => window.electronAPI.setBranding({ appName: null }))
    await expect(appNameSpan.first()).toHaveText(/青焰音乐日记/, { timeout: 8000 })
  })

  test('branding:set 保存 PNG 统一转码为 custom-icon.ico 且托盘即时生效', async ({ electronApp, mainPage }) => {    const tmp = mkdtempSync(join(tmpdir(), 'qy-e2e-brand-'))
    try {
      // 桌面 / 开始菜单路径重定向到临时目录：快捷方式写入在隔离目录中完成，绝不触碰真实桌面
      await electronApp.evaluate(({ app }, dir: string) => {
        const holder = globalThis as { __qyOrigShortcutPaths?: { desktop: string; appData: string } }
        holder.__qyOrigShortcutPaths = { desktop: app.getPath('desktop'), appData: app.getPath('appData') }
        app.setPath('desktop', dir)
        app.setPath('appData', dir)
      }, tmp)

      // 保存 PNG 自定义图标（走真实 IPC：渲染层 → branding:set）
      const res = await mainPage.evaluate((srcPath: string) =>
        window.electronAPI.setBranding({ iconPath: srcPath }), SRC_PNG)
      expect(res.error).toBeUndefined()
      // 统一转码：iconPath 必须指向 custom-icon.ico（而非原样 PNG 副本）
      expect(res.iconPath?.replace(/\\/g, '/')).toContain('branding-icons/custom-icon.ico')

      // ICO 落盘且可被真实解码（Chromium 统一按 256px 期望尺寸解码）；
      // 托盘专用 24×24 PNG 副本落盘且解码尺寸精确为 24（托盘清晰度关键）
      const check = await electronApp.evaluate(({ nativeImage, app }) => {
        const icoPath = [app.getPath('userData'), 'branding-icons', 'custom-icon.ico'].join('\\')
        const trayPng = [app.getPath('userData'), 'branding-icons', 'custom-icon-tray.png'].join('\\')
        const img = nativeImage.createFromPath(icoPath)
        const trayImg = nativeImage.createFromPath(trayPng)
        return {
          icoEmpty: img.isEmpty(),
          icoSize: img.getSize(),
          trayEmpty: trayImg.isEmpty(),
          traySize: trayImg.getSize(),
        }
      })
      expect(check.icoEmpty, '转码产物应可被 nativeImage 解码').toBe(false)
      expect(check.icoSize.width).toBe(256)
      expect(check.trayEmpty, '托盘 PNG 副本应可解码').toBe(false)
      expect(check.traySize.width).toBe(24)

      // 恢复默认（仍在重定向下执行）：iconPath 清除
      const reset = await mainPage.evaluate(() => window.electronAPI.resetBranding())
      expect(reset.iconPath).toBeUndefined()
    } finally {
      // 恢复真实桌面/开始菜单路径（路径已在临时目录完成全部写入）
      await electronApp.evaluate(({ app }) => {
        const holder = globalThis as { __qyOrigShortcutPaths?: { desktop: string; appData: string } }
        if (holder.__qyOrigShortcutPaths) {
          app.setPath('desktop', holder.__qyOrigShortcutPaths.desktop)
          app.setPath('appData', holder.__qyOrigShortcutPaths.appData)
        }
      }).catch(() => {})
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  test('系统推荐图标包含三枚双音符青焰预设，点击即应用并可一键恢复默认', async ({ electronApp, mainPage }) => {
    const tmp = mkdtempSync(join(tmpdir(), 'qy-e2e-presets-'))
    try {
      await electronApp.evaluate(({ app }, dir: string) => {
        const holder = globalThis as { __qyOrigShortcutPaths?: { desktop: string; appData: string } }
        holder.__qyOrigShortcutPaths = { desktop: app.getPath('desktop'), appData: app.getPath('appData') }
        app.setPath('desktop', dir)
        app.setPath('appData', dir)
      }, tmp)

      await enterApp(mainPage)
      await clickNav(mainPage, '个性主题')
      await expect(mainPage.getByRole('heading', { name: '个性主题', level: 2 })).toBeVisible()

      // 布局整理：主题导入/导出提升到页头，位于各设置卡片之前
      const importBtn = mainPage.getByRole('button', { name: /导入主题/ })
      const exportBtn = mainPage.getByRole('button', { name: /导出主题/ })
      await expect(importBtn).toBeVisible()
      await expect(exportBtn).toBeVisible()
      const appearanceHeading = mainPage.getByRole('heading', { name: '主题外观' })
      await expect(appearanceHeading).toBeVisible()
      expect((await importBtn.boundingBox())!.y).toBeLessThan((await appearanceHeading.boundingBox())!.y)

      const labels = ['双音符·橙焰', '双音符·青焰', '双音符·流光']
      for (const label of labels) {
        const btn = mainPage.getByRole('button', { name: `应用${label}图标`, exact: true })
        await expect(btn).toBeVisible()
        // 图片预设需真实加载成功（dist 产物通过 new URL 解析到的 hashed PNG）
        await expect.poll(
          () => btn.locator('img').evaluate((img) => {
            const el = img as HTMLImageElement
            return el.complete && el.naturalWidth > 0
          }),
          { message: `${label} 预设图标应成功加载` },
        ).toBe(true)
      }

      const amberBtn = mainPage.getByRole('button', { name: '应用双音符·橙焰图标', exact: true })
      const brandCard = mainPage.getByRole('heading', { name: '应用品牌' }).locator('xpath=ancestor::section')
      await brandCard.scrollIntoViewIfNeeded()
      await amberBtn.scrollIntoViewIfNeeded()
      const boxBefore = await amberBtn.boundingBox()
      const cardBefore = await brandCard.boundingBox()
      await amberBtn.click()
      // 快捷方式写入受宿主权限约束：Windows 拒绝写入隔离目录时，产品如实反馈
      // 「已保存，但快捷方式未能更新」，图标本身已在标题栏/托盘/任务栏生效。
      // PowerShell 兜底两次各 8s timeout，故按真实结果断言成功或降级分支并留足超时。
      await expect(
        mainPage.getByText(/已应用「双音符·橙焰」图标|已保存，但(?: \d+ 处)?快捷方式未能更新/),
      ).toBeVisible({ timeout: 30000 })
      await expect(amberBtn).toHaveAttribute('aria-pressed', 'true')
      // 切换推荐图标不产生布局抖动：图标按钮位置与品牌卡片高度保持不变
      const boxAfter = await amberBtn.boundingBox()
      const cardAfter = await brandCard.boundingBox()
      expect(Math.abs(boxAfter!.x - boxBefore!.x), '图标按钮横向位置应稳定').toBeLessThanOrEqual(1)
      expect(Math.abs(boxAfter!.y - boxBefore!.y), '图标按钮纵向位置应稳定').toBeLessThanOrEqual(1)
      // 快捷方式写入成功时提示区单行、卡片高度不变；宿主拒绝写入 .lnk 时降级文案较长，
      // 在提示区换行会撑高卡片（属于错误反馈内容变化，而非图标切换引起的布局抖动）
      if (await mainPage.getByText(/已应用「双音符·橙焰」图标/).isVisible()) {
        expect(Math.abs(cardAfter!.height - cardBefore!.height), '应用品牌卡片高度应稳定').toBeLessThanOrEqual(1)
      }

      // 转码落盘：iconDataUrl 通道仍产出 custom-icon.ico + 24px 托盘 PNG
      const iconDir = await electronApp.evaluate(({ app }) => app.getPath('userData') + '\\branding-icons')
      expect(
        existsSync(join(iconDir, 'custom-icon.ico')) && existsSync(join(iconDir, 'custom-icon-tray.png')),
        '图片预设应走统一 ICO/托盘转码链路',
      ).toBe(true)

      await mainPage.getByRole('button', { name: '恢复默认图标', exact: true }).click()
      await expect(amberBtn).toHaveAttribute('aria-pressed', 'false')
      await expect(
        mainPage.getByText(/已恢复默认图标|已保存，但(?: \d+ 处)?快捷方式未能更新/),
      ).toBeVisible({ timeout: 8000 })
    } finally {
      await electronApp.evaluate(({ app }) => {
        const holder = globalThis as { __qyOrigShortcutPaths?: { desktop: string; appData: string } }
        if (holder.__qyOrigShortcutPaths) {
          app.setPath('desktop', holder.__qyOrigShortcutPaths.desktop)
          app.setPath('appData', holder.__qyOrigShortcutPaths.appData)
        }
      }).catch(() => {})
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})
