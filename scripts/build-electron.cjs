/**
 * electron-builder 构建脚本
 *
 * 流程：图标生成 → ESM→CJS 转换 → 资源校验 → electron-builder 打包
 *
 * 离线构建：使用 --config.electronDist 直接指向本地 electron zip，
 * 完全绕过 @electron/get 网络下载（实测 HTTP 镜像方式在 packaging 阶段卡住）。
 */

const { execSync } = require('child_process')
const path = require('path')
const fs = require('fs')

// 项目根目录（必须在引用它的所有代码之前定义）
const projectRoot = path.resolve(__dirname, '..')

// ESM→CJS 转换（与 E2E 启动前共用同一实现，见 scripts/lib/esm-to-cjs.cjs）
const { convertEsmToCjs } = require('./lib/esm-to-cjs.cjs')
// 版本纯函数（单一真源校验：构建前预检 + 构建后 embedded 一致性）
const { isVersionString } = require('./lib/version.cjs')

// 读取 electron 版本
const electronPkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'node_modules/electron/package.json'), 'utf8'))
const electronVersion = electronPkg.version

// A3（AUD-018）：平台与输出形态解析集中到 lib/build-target.cjs（纯函数，可单测）。
// 规则：--platform 显式优先；否则 --target=win|mac|linux 充当平台选择器
//（package.json build:mac/build:linux 即此用法）；缺省 win；非法平台立即失败。
// 修复回归：曾因 --platform 缺省 win 且优先于 --target，build:mac/linux 仍走 win。
const { resolveBuildTarget, electronDistZipName } = require('./lib/build-target.cjs')
const buildPlan = resolveBuildTarget(process.argv.slice(2))
if (!buildPlan.ok) {
  console.error(`\n✗ ${buildPlan.error}`)
  process.exit(1)
}
const { buildPlatform, outputForm, builderArgs, arch: targetArchArg } = buildPlan
// 目标架构：显式 --arch 优先，否则跟随当前宿主架构（保证暂存的 mpv 与产物一致）
const targetArch = targetArchArg || process.arch
// electron 缓存 zip 文件名按平台/架构映射（离线 electronDist 与 builder 平台旗标同源口径）
const ELECTRON_DIST_NAME = electronDistZipName(electronVersion, buildPlatform, targetArch)

// 定位本地 electron zip（用于 --config.electronDist 离线构建）
// 优先从 .electron-cache/mirror/{version}/ 取，其次从 AppData 缓存目录（仅 Windows 本机有）
const mirrorZipPath = path.join(projectRoot, '.electron-cache', 'mirror', electronVersion, ELECTRON_DIST_NAME)
let electronDist = null
if (fs.existsSync(mirrorZipPath)) {
  electronDist = mirrorZipPath
} else {
  // 回退到 AppData 缓存目录
  const appdataCache = path.join(process.env.LOCALAPPDATA || '', 'electron', 'Cache')
  if (fs.existsSync(appdataCache)) {
    // 缓存目录结构: Cache/{hash}/electron-v{ver}-win32-x64.zip
    for (const hashDir of fs.readdirSync(appdataCache)) {
      const hashPath = path.join(appdataCache, hashDir)
      if (fs.statSync(hashPath).isDirectory()) {
        const zipInHash = path.join(hashPath, ELECTRON_DIST_NAME)
        if (fs.existsSync(zipInHash)) {
          electronDist = zipInHash
          break
        }
      }
    }
  }
}

if (!electronDist) {
  // CI / 新机器没有离线 zip：不阻断构建，交给 electron-builder 走默认 Electron 下载
  console.log(`\n⚠ 未找到本地 Electron ${electronVersion} ${buildPlatform} zip（${ELECTRON_DIST_NAME}）`)
  console.log(`  已尝试: ${mirrorZipPath}`)
  console.log('  本次改为在线获取 Electron（electron-builder 默认行为）')
} else {
  console.log(`\n📦 Electron dist: ${electronDist}`)
}

// 0. 构建前版本预检：单一真源（package.json version）必须可解析，
//    否则 vite define 会把非法版本内嵌进产物、electron-builder 也会打包异常版本。
const pkgBefore = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'))
if (!isVersionString(pkgBefore.version)) {
  console.error(`\n✗ 版本不合法：${pkgBefore.version}（期望 X.Y.Z[-prerelease]）`)
  console.error('  请用 pnpm release set <版本> 修正后再构建')
  process.exit(1)
}
console.log(`\n✅ 版本预检通过：${pkgBefore.version}`)

// 1. 生成图标资源
console.log('\n🎨 Generating icon resources...')
try {
  execSync('node scripts/generate-icons.cjs', { cwd: projectRoot, stdio: 'inherit' })
  console.log('✓ Icon resources generated')
} catch (e) {
  console.log('⚠ Icon generation skipped (canvas not available)')
}

// 2. 生成 ICO
console.log('\n📦 Generating ICO...')
try {
  execSync('node scripts/generate-ico.cjs', { cwd: projectRoot, stdio: 'inherit' })
  console.log('✓ ICO generated')
} catch (e) {
  console.log('⚠ ICO generation skipped')
}

// 2.1 生成 NSIS 安装向导侧栏位图（T20 安装页美化：安装/卸载向导左侧品牌侧栏）
//     落盘 .build-sidebar/installerSidebar.bmp + uninstallerSidebar.bmp（隔离的构建产物），
//     electron-builder 构建时经 nsis.installerSidebar/uninstallerSidebar 消费；
//     --app-name 自定义品牌只改这里，不污染 assets/build/ 跟踪资源
console.log('\n🎨 Generating installer sidebar bitmaps...')
try {
  execSync('node scripts/generate-installer-sidebar.cjs', { cwd: projectRoot, stdio: 'inherit' })
  console.log('✓ Installer sidebar bitmaps generated')
} catch (e) {
  console.log('⚠ Installer sidebar generation skipped (canvas unavailable; NSIS falls back to default sidebar)')
}

// 2.5 全新检出（CI / 首次构建）没有 dist/：先构建一次，
//     否则后续 ESM→CJS 转换与出包前 dist 验收无输入可用（本地有 dist 时跳过）
if (!fs.existsSync(path.join(projectRoot, 'dist', 'electron'))) {
  console.log('\n🏗️ 未发现 dist/electron 产物，先执行 vite build...')
  execSync('pnpm exec vite build', { cwd: projectRoot, stdio: 'inherit', timeout: 300000 })
}

// 3. ESM → CJS 转换（Electron 主进程/preload 在 asar 内以 CJS 加载，
//    vite build 输出的产物却是 ESM 语法，必须先转换；实现见 scripts/lib/esm-to-cjs.cjs）
console.log('\n🔄 Converting ESM → CJS...')
convertEsmToCjs()

// 3.1 出包前 dist 级验收：先确认本地 dist/ 的可视化渲染链与音频同源链路完整，
//     避免把坏 dist 打进 asar（与出包后 verify-asar.cjs 的两道门分工）
console.log('\n🔎 出包前 dist 级可视化验收...')
try {
  execSync('node scripts/verify-dist.cjs', { cwd: projectRoot, stdio: 'inherit' })
  console.log('✓ 出包前 dist 级验收通过')
} catch (e) {
  console.error('\n✗ 出包前 dist 级可视化验收失败：请先修复 dist 产物，再执行 electron-builder')
  process.exit(1)
}

// 4. 验证关键图标文件
const requiredIcons = [
  'assets/build/icon.ico',
  'assets/build/icon-256x256.png',
  'assets/build/logo.svg',
  'assets/tray/icon.png',
  'assets/tray/icon-playing.png',
  'src/renderer/favicon.svg',
  'src/renderer/favicon.ico',
  'src/renderer/favicon-16x16.png',
  'src/renderer/favicon-32x32.png',
  'src/renderer/apple-touch-icon.png',
  'src/renderer/site.webmanifest',
]
console.log('\n🔍 Verifying icon resources...')
for (const icon of requiredIcons) {
  const iconPath = path.join(projectRoot, icon)
  if (fs.existsSync(iconPath)) {
    const stat = fs.statSync(iconPath)
    console.log(`  ✓ ${icon} (${(stat.size / 1024).toFixed(1)} KB)`)
  } else {
    console.error(`  ✗ MISSING: ${icon}`)
  }
}

// 构建目标解析（A3）：见 scripts/lib/build-target.cjs
// - --target=win|mac|linux → 平台选择器（package.json build:mac/build:linux 即此用法）；
// - --platform 显式优先于 --target；缺省 win；
// - --target=portable|dir|nsis → Windows 输出形态；mac=dmg / linux=AppImage；
// - 非法平台或非 Windows 使用 portable/dir 已在 resolveBuildTarget 中直接失败。
let extraBuilderArgs = builderArgs

// 安装前可选自定义：--app-name="自定义名称" --app-icon=path\to\icon.ico
// 品牌与系统层严格分离：
// - 品牌层：--app-name 经 QY_APP_NAME 注入 __BUILD_APP_NAME__（窗口标题 / 托盘 tooltip /
//   快捷方式显示名 / 安装侧栏竖排名），仅影响用户可见的品牌展示；
// - 系统层：productName / executableName / 安装目录 / 注册表 Capabilities 恒为 MusicPlayer，
//   绝不被 --app-name 覆盖，避免自定义品牌导致文件关联、默认应用列表与卸载项错乱。
//   图标需为 ≥256x256 的 .ico。仅校验存在性，规格问题由 electron-builder 报错。
const args = process.argv.slice(2)
const appNameArg = args.find((a) => a.startsWith('--app-name='))
const appIconArg = args.find((a) => a.startsWith('--app-icon='))
if (appNameArg) {
  const customName = appNameArg.split('=').slice(1).join('=').trim()
  if (customName) {
    process.env.QY_APP_NAME = customName
    console.log(`\n🏷️  自定义品牌名（安装前）: ${customName}（系统层仍为 MusicPlayer）`)
  }
}
if (appIconArg) {
  const iconPath = path.resolve(projectRoot, appIconArg.split('=').slice(1).join('='))
  if (fs.existsSync(iconPath)) {
    extraBuilderArgs += ` --config.icon="${iconPath}"`
    console.log(`\n🏷️  自定义应用图标（安装前）: ${iconPath}`)
  } else {
    console.error(`\n✗ 自定义图标不存在，忽略: ${iconPath}`)
    process.exitCode = 1
  }
}
const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
const outputDir =
  outputForm === 'portable' ? 'build-portable'
  : outputForm === 'dir' ? 'build-latest'
  : `build-${timestamp}`
if (outputForm !== 'nsis') {
  console.log(`\n🎯 Build target: ${buildPlatform}/${outputForm}（portable/dir 仅 Windows；mac=dmg / linux=AppImage）`)
}

// 4.5 E3 / F4：运行时二进制暂存（仅 mpv；频谱支路复用 mpv 编码模式输出 PCM）
//     electron-builder 的 extraResources 把 runtime/mpv 复制到安装包 resources/，
//     与 MpvController.resolveMpvBinary 的随包路径对齐。
const { stageRuntimeBinaries } = require('./lib/runtime-binaries.cjs')
console.log('\n🎵 准备运行时二进制 (mpv)...')
// CI 结构验证模式：大二进制（mpv 117MB）无法入库，跳过随包并跳过后续运行时验收；
// 正式安装包必须本地（带 tools/mpv）构建后发布
const skipRuntime = process.env.QY_SKIP_RUNTIME === '1'
let stagedRuntime
try {
  stagedRuntime = stageRuntimeBinaries(projectRoot, { platform: buildPlatform, skip: skipRuntime })
  if (stagedRuntime.skipped) {
    console.log('  ⚠ QY_SKIP_RUNTIME=1：CI 结构验证构建，不随包 mpv')
  } else {
    console.log(`  ✓ mpv: ${stagedRuntime.mpv.join(', ')}`)
    console.log(
      `  暂存目录：${path.relative(projectRoot, stagedRuntime.runtimeDir)}` +
      `（合计 ${(stagedRuntime.totalBytes / 1024 / 1024).toFixed(1)} MB，随包增量）`
    )
  }
} catch (e) {
  console.error(`\n✗ 运行时二进制准备失败：${e.message}`)
  process.exit(1)
}

// 5. electron-builder 打包（离线：electronDist 指向本地 zip，绕过网络下载）
//
// 签名策略：
// - 未提供证书：signExecutable=false（保留 icon/版本元数据编辑，仅跳过代码签名）
// - 提供 CSC_LINK / WIN_CSC_LINK / CSC_KEY_PASSWORD / Azure 凭据：
//   自动启用签名，并要求更新包校验签名
const signingConfigured = Boolean(
  process.env.CSC_LINK ||
    process.env.WIN_CSC_LINK ||
    process.env.CSC_KEY_PASSWORD ||
    process.env.WIN_CSC_KEY_PASSWORD ||
    process.env.AZURE_TENANT_ID
)
// 签名参数仅作用于 Windows 目标（win.signExecutable / verifyUpdateCodeSignature 是 win 专属配置；
// mac/linux 非 win 目标不追加，避免向其他平台构建传入无关选项）
const signingArgs =
  buildPlatform !== 'win'
    ? ''
    : signingConfigured
      ? '--config.win.signExecutable=true --config.win.verifyUpdateCodeSignature=true'
      : '--config.win.signExecutable=false'
if (signingConfigured) {
  console.log('\n🔐 检测到签名凭据：启用代码签名（安装包 + 主程序）')
  console.log('   证书来源：CSC_LINK / WIN_CSC_LINK / Azure Trusted Signing')
} else {
  console.log('\n⚠️  未配置代码签名证书：本次产物为未签名版本')
  console.log('   Windows SmartScreen 会显示“发布者未知”；发行前请配置 CSC_LINK 后重新构建')
}

try {
  // P1-2：正式发行包摘除周期性诊断探针。在 electron-builder 之前重新出一次 dist，
  // 注入 QY_ENABLE_INSPECT（默认 0）使主进程 bundle 内 __QY_ENABLE_INSPECT__ 冻结为 false，
  // inspection.startInspection() 据此跳过 30min 定时器与 inspect:* 处理器注册。
  // 若调用方显式设了 QY_ENABLE_INSPECT（排查用），则尊重该值不覆盖。
  const inspectGate = process.env.QY_ENABLE_INSPECT ?? '0'
  console.log(`\n🔎 出包前重跑 vite build（QY_ENABLE_INSPECT=${inspectGate}，正式包默认摘除巡检探针）...`)
  execSync('pnpm exec vite build', {
    cwd: projectRoot,
    env: { ...process.env, QY_ENABLE_INSPECT: inspectGate },
    stdio: 'inherit',
    timeout: 300000,
  })
  convertEsmToCjs()

  // 平台旗标已并入 extraBuilderArgs（见 lib/build-target.cjs），此处不能再写死 --win，
  // 否则会拼出 `--win--win` 被 electron-builder 判为未知参数（平台化改造遗留）
  const cmd = `pnpm exec electron-builder ${extraBuilderArgs} --config.directories.output=${outputDir} ${electronDist ? `--config.electronDist="${electronDist}" ` : ''}${signingArgs} --publish=never`
  console.log(`\n🔨 Building to: ${path.join(projectRoot, outputDir)}`)
  execSync(cmd, {
    cwd: projectRoot,
    env: process.env,
    stdio: 'inherit',
    timeout: 600000,
  })

  // 复制最新构建到 release（如果未被锁定）
  const releaseDir = path.join(projectRoot, 'release')
  try {
    if (fs.existsSync(releaseDir)) {
      fs.rmSync(releaseDir, { recursive: true, force: true })
    }
    fs.cpSync(path.join(projectRoot, outputDir), releaseDir, { recursive: true })
    console.log(`\n✓ Build complete! Output: ${releaseDir}`)
  } catch (e) {
    console.log(`\n✓ Build complete! Output: ${path.join(projectRoot, outputDir)}`)
    console.log(`  (Could not sync to release/ due to file lock - this is normal in sandboxed environments)`)
  }

  // 构建产物带版本号：vite build 已把 __APP_VERSION__ 内嵌进 dist/electron/index.cjs，
  // 构建成功后校验 embedded 版本与 package.json 一致（漂移 = 产物过期）。
  try {
    console.log('\n🔎 校验构建产物内嵌版本一致性 (embedded)...')
    execSync('node scripts/verify-version.cjs', { cwd: projectRoot, stdio: 'inherit' })
    console.log('✓ 构建产物内嵌版本与 package.json 一致')
  } catch (e) {
    console.error('\n✗ 构建产物版本校验失败：dist 内嵌版本与 package.json 不一致（产物可能过期）')
    console.error('  请确认 package.json version 后重新 vite build / 重试')
    process.exit(1)
  }

  // 生产 unpacked/asar 级可视化验收：检查最终 win-unpacked/resources/app.asar
  // 是否包含可视化 chunk、关键渲染函数与音频同源链路，防止“安装包旧/坏”导致生产不可见。
  try {
    console.log('\n🔎 生产 unpacked/asar 可视化验收...')
    execSync(`node scripts/verify-asar.cjs ${outputDir}`, { cwd: projectRoot, stdio: 'inherit' })
    console.log('✓ 最终 app.asar 可视化渲染链路验收通过')
  } catch (e) {
    console.error('\n✗ 生产 unpacked/asar 可视化验收失败：请检查构建产物或重新打包')
    process.exit(1)
  }

  // E3 / F4：随包二进制验收（resources/mpv、licenses 必须真实落盘，且不得再带 ffmpeg）
  if (skipRuntime) {
    console.log('\n· 已跳过随包运行时二进制验收（QY_SKIP_RUNTIME=1）')
  } else {
    try {
      console.log('\n🔎 随包运行时二进制验收...')
      execSync(`node scripts/verify-runtime.cjs ${outputDir}`, { cwd: projectRoot, stdio: 'inherit' })
      console.log('✓ mpv / 许可文件随包验收通过（无随包 ffmpeg）')
    } catch (e) {
      console.error('\n✗ 随包运行时二进制验收失败：请确认 extraResources 与 runtime/ 暂存步骤')
      process.exit(1)
    }
  }
} catch (error) {
  console.error('\n✗ Build failed:', error.message)
  process.exit(1)
}
