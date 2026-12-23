/**
 * 手动签名脚本 - 绕过沙箱对 Windows 证书存储的访问限制
 * 
 * 用法: node scripts/sign-build.cjs <build-dir>
 * 示例: node scripts/sign-build.cjs build-2026-10-19T17-05-47
 */

const { execSync } = require('child_process')
const path = require('path')
const fs = require('fs')

const projectRoot = path.resolve(__dirname, '..')
const buildDirName = process.argv[2]

if (!buildDirName) {
  console.error('用法: node scripts/sign-build.cjs <build-dir>')
  console.error('示例: node scripts/sign-build.cjs build-2026-10-19T17-05-47')
  process.exit(1)
}

const buildDir = path.join(projectRoot, buildDirName)
const winUnpacked = path.join(buildDir, 'win-unpacked')

if (!fs.existsSync(winUnpacked)) {
  console.error(`✗ win-unpacked 目录不存在: ${winUnpacked}`)
  process.exit(1)
}

const pfx = path.join(projectRoot, '.secrets', 'qingyan-selfsigned.pfx')
// 证书口令不写入源码（历史上曾硬编码并因此进入公开历史，见安全审核）：
// 从环境变量读取；本地可放在 .secrets/wincodesign.env（已被 .gitignore 忽略）。
const pfxPassword = process.env.CSC_KEY_PASSWORD || process.env.WIN_CSC_KEY_PASSWORD
if (!pfxPassword) {
  console.error('✗ 未设置证书口令：请先设置 CSC_KEY_PASSWORD（或 WIN_CSC_KEY_PASSWORD）环境变量')
  console.error('  口令不应写入源码；本地可从 .secrets/wincodesign.env 读取后注入环境变量')
  process.exit(1)
}

if (!fs.existsSync(pfx)) {
  console.error(`✗ 证书文件不存在: ${pfx}`)
  process.exit(1)
}

// 定位 signtool.exe
const signtoolPath = path.join(
  projectRoot,
  '.electron-builder-cache',
  'winCodeSign-2.6.0',
  'winCodeSign-2.6.0-5puky',
  'windows-10',
  'x64',
  'signtool.exe'
)

if (!fs.existsSync(signtoolPath)) {
  console.error(`✗ signtool.exe 不存在: ${signtoolPath}`)
  process.exit(1)
}

// 收集所有 .exe 文件
const exeFiles = []
function collectExes(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      collectExes(path.join(dir, entry.name))
    } else if (entry.name.endsWith('.exe')) {
      exeFiles.push(path.join(dir, entry.name))
    }
  }
}
collectExes(winUnpacked)

console.log(`\n🔐 开始签名 ${exeFiles.length} 个 exe 文件...`)
console.log(`   证书: ${pfx}`)
console.log(`   signtool: ${signtoolPath}\n`)

let success = 0
for (const exe of exeFiles) {
  const rel = path.relative(winUnpacked, exe)
  const cmd = `"${signtoolPath}" sign /fd sha256 /f "${pfx}" /p "${pfxPassword}" /d "青焰音乐日记" "${exe}"`
  console.log(`   签名: ${rel}`)
  try {
    execSync(cmd, { stdio: 'inherit', timeout: 120000 })
    success++
    console.log(`   ✓ ${rel}`)
  } catch (e) {
    console.error(`   ✗ ${rel}: ${e.message}`)
  }
}

console.log(`\n${success === exeFiles.length ? '✓ 全部签名成功' : `⚠ ${success}/${exeFiles.length} 签名成功`}`)

// 如果有 NSIS 7z 中间产物，重新打包
const nsis7z = path.join(buildDir, '*.nsis.7z')
try {
  const files = fs.readdirSync(buildDir).filter(f => f.endsWith('.nsis.7z'))
  if (files.length > 0) {
    console.log(`\n📦 检测到 NSIS 中间产物，重新打包安装程序...`)
    execSync(
      `pnpm exec electron-builder --win --config.directories.output=${buildDirName} ` +
      `--config.electronDist="${path.join(projectRoot, '.electron-cache', 'mirror', '44.9.0', 'electron-v44.9.0-win32-x64.zip')} ` +
      `--config.win.signExecutable=false --publish=never`,
      { cwd: projectRoot, stdio: 'inherit', timeout: 300000, env: { ...process.env, ELECTRON_BUILDER_CACHE: path.join(projectRoot, '.electron-builder-cache') } }
    )
    console.log(`✓ 安装程序已重新打包（未重新签名 exe，需手动签名后重新打包）`)
  }
} catch (e) {
  console.log(`⚠ NSIS 重新打包跳过: ${e.message}`)
}

if (success === exeFiles.length) {
  process.exit(0)
} else {
  process.exit(1)
}
