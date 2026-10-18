const { execSync } = require('child_process')
const path = require('path')
const fs = require('fs')

// 离线构建绕过（关键）：
// 实测证明真正的网络阻塞是 Electron 44.7.0 zip 下载（got@11.8.6 → connect ETIMEDOUT 20.205.243.166:443），
// 而非 winCodeSign。ElectronFramework.unpack 支持 electronDist 指向本地 zip/directory，
// 此时走 extractArchive 完全绕过 @electron/get 下载。
// 44.7.0 zip 已就位：C:\Users\123\AppData\Local\electron\Cache\7b9ec...\electron-v44.7.0-win32-x64.zip
const electronDist = 'C:\\Users\\123\\AppData\\Local\\electron\\Cache\\7b9ec2476b964051951985144a34b3d3fd26fbd052364055bb524725e04b5420\\electron-v44.7.0-win32-x64.zip'
if (!fs.existsSync(electronDist)) {
  console.error('✗ 本地 Electron zip 不存在:', electronDist)
  process.exit(1)
}

// 签名绕过（双保险，确保 NSIS 安装/卸载程序不触发 winCodeSign 下载）：
// 1. package.json build.win 已 signExecutable:false + signAndEditExecutable:false → signIf 直接 return false
// 2. USE_SYSTEM_SIGNCODE=true → getSignToolPath 第一行即返回 osslsigncode
const env = {
  ...process.env,
  USE_SYSTEM_SIGNCODE: 'true',
}

// 输出目录：优先 build-20261013，被占用无法删除时回退到 build-20261013b
let outDirName = 'build-20261013'
const outDirAbs = path.resolve(outDirName)
if (fs.existsSync(outDirAbs)) {
  try {
    fs.rmSync(outDirAbs, { recursive: true, force: true })
    console.log('已移除旧', outDirName)
  } catch (e) {
    outDirName = 'build-20261013b'
    console.log('⚠ 旧 build-20261013 无法删除（可能被占用），输出到 build-20261013b')
  }
}

const cmd = `npx electron-builder --win --config.directories.output=${outDirName} --config.electronDist=${electronDist} --publish=never`

try {
  execSync(cmd, {
    cwd: process.cwd(),
    stdio: 'inherit',
    env,
    timeout: 600000,
  })
  console.log('\n✓ BUILD SUCCESS →', outDirName)
} catch (e) {
  console.error('\n✗ BUILD FAILED:', e.message.slice(0, 2500))
  process.exit(1)
}
