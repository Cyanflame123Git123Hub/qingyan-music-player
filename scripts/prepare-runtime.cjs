/**
 * 独立暂存运行时二进制（供直接调用 electron-builder 的 electron:build* 脚本前置使用）
 * 用法：node scripts/prepare-runtime.cjs [--platform=win|mac|linux] [--arch=x64|arm64]
 */
const path = require('path')
const { stageRuntimeBinaries } = require('./lib/runtime-binaries.cjs')

const args = process.argv.slice(2)
const argValue = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.split('=').slice(1).join('=') : fallback
}
const platform = argValue('platform', process.platform === 'darwin' ? 'mac' : process.platform === 'linux' ? 'linux' : 'win')
const arch = argValue('arch', process.arch)

try {
  const result = stageRuntimeBinaries(path.resolve(__dirname, '..'), { platform, arch })
  console.log(`✓ 运行时二进制已暂存：${path.relative(process.cwd(), result.runtimeDir)}`)
  console.log(`  mpv: ${result.mpv.join(', ')}`)
  console.log(`  ffmpeg: ${result.ffmpeg.join(', ')}`)
  console.log(`  合计增量：${(result.totalBytes / 1024 / 1024).toFixed(1)} MB`)
} catch (e) {
  console.error(`✗ 运行时二进制准备失败：${e.message}`)
  process.exit(1)
}
