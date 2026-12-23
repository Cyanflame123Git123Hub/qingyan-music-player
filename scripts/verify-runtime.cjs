/**
 * E3 随包运行时二进制验收
 *
 * 检查安装包输出目录中的 resources/ 是否真实包含：
 * - mpv（MpvController.resolveMpvBinary 的随包路径 resources/mpv/mpv[.exe]）
 * - ffmpeg（SpectrumBridge.resolveFfmpegBinary 的随包路径 resources/ffmpeg/ffmpeg[.exe]）
 * - licenses/ 第三方许可与声明
 *
 * 用法：node scripts/verify-runtime.cjs <构建目录名>
 */
const fs = require('fs')
const path = require('path')

const projectRoot = path.resolve(__dirname, '..')
const buildDirName = process.argv[2]
if (!buildDirName) {
  console.error('用法：node scripts/verify-runtime.cjs <构建目录名>')
  process.exit(1)
}
const buildDir = path.join(projectRoot, buildDirName)
if (!fs.existsSync(buildDir)) {
  console.error(`ERROR: 构建目录不存在：${buildDir}`)
  process.exit(1)
}

const { locateResourcesDir } = require('./lib/locate-resources.cjs')

const resourcesDir = locateResourcesDir(buildDir)
if (!resourcesDir) {
  console.error(`ERROR: 在 ${buildDirName} 下找不到含 app.asar 的 resources 目录`)
  process.exit(1)
}
console.log('验证 resources 目录:', path.relative(projectRoot, resourcesDir))

const MB = 1024 * 1024
const firstExisting = (paths) => paths.find((p) => fs.existsSync(p)) || null
const sizeOf = (p) => fs.statSync(p).size

const checks = []

// 1. mpv 可执行文件：
//    - Windows / Linux：单文件 resources/mpv/mpv(.exe)
//    - macOS：官方构建为 mpv.app（主程序仅 ~5MB，依赖 Contents/Frameworks 动态库），
//      按整包目录体积校验（>= 20MB 防止空壳/坏拷贝）
const mpvBundleDir = path.join(resourcesDir, 'mpv', 'mpv.app')
const mpvBundleExe = path.join(mpvBundleDir, 'Contents', 'MacOS', 'mpv')
const mpvPlainPath = firstExisting([
  path.join(resourcesDir, 'mpv', 'mpv.exe'),
  path.join(resourcesDir, 'mpv', 'mpv'),
])
const mpvPath = fs.existsSync(mpvBundleExe) ? mpvBundleExe : mpvPlainPath
function dirSize(dir) {
  let total = 0
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) total += dirSize(full)
    else if (entry.isFile()) total += fs.statSync(full).size
  }
  return total
}
const mpvSize = mpvPath ? (mpvPath === mpvBundleExe ? dirSize(mpvBundleDir) : sizeOf(mpvPath)) : 0
checks.push(['resources/mpv 可执行文件存在', Boolean(mpvPath)])
if (mpvPath) {
  const label = mpvPath === mpvBundleExe ? 'mpv.app 整包体积合理' : 'mpv 体积合理'
  checks.push([`${label}（${(mpvSize / MB).toFixed(1)} MB >= 20 MB）`, mpvSize >= 20 * MB])
  if (mpvSize >= 20 * MB && process.platform === 'win32') {
    const head = Buffer.alloc(2)
    const fd = fs.openSync(mpvPath, 'r')
    fs.readSync(fd, head, 0, 2, 0)
    fs.closeSync(fd)
    checks.push(['mpv 为 PE 可执行文件（MZ 头）', head.toString('ascii') === 'MZ'])
  }
}

// 2. ffmpeg 可执行文件（>= 10MB）
const ffmpegPath = firstExisting([
  path.join(resourcesDir, 'ffmpeg', 'ffmpeg.exe'),
  path.join(resourcesDir, 'ffmpeg', 'ffmpeg'),
])
checks.push(['resources/ffmpeg 可执行文件存在', Boolean(ffmpegPath)])
if (ffmpegPath) {
  const size = sizeOf(ffmpegPath)
  checks.push([`ffmpeg 体积合理（${(size / MB).toFixed(1)} MB >= 10 MB）`, size >= 10 * MB])
}

// 3. 许可与声明
const requiredLicenses = ['THIRD_PARTY_NOTICES.md', 'GPL-2.0.TXT', 'GPL-3.0.TXT', 'LGPL-2.1.TXT']
for (const name of requiredLicenses) {
  checks.push([`resources/licenses/${name} 存在`, fs.existsSync(path.join(resourcesDir, 'licenses', name))])
}

let ok = true
for (const [label, pass] of checks) {
  if (!pass) ok = false
  console.log(`${pass ? '✓' : '✗'} ${label}`)
}
if (mpvPath && ffmpegPath) {
  const added = mpvSize + sizeOf(ffmpegPath)
  console.log(`\n随包二进制合计：${(added / MB).toFixed(1)} MB（mpv ${(mpvSize / MB).toFixed(1)} MB + ffmpeg ${(sizeOf(ffmpegPath) / MB).toFixed(1)} MB）`)
}
if (!ok) {
  console.error('\nERROR: 随包运行时二进制验收未通过')
  process.exit(1)
}
console.log('\n✓ 随包运行时二进制验收通过')
