/**
 * 运行时二进制打包（E3）
 *
 * 把播放层依赖的两个外部二进制复制到 runtime/ 暂存目录，
 * 由 electron-builder 的 extraResources 映射到安装包 resources/：
 * - mpv      → resources/mpv/mpv(.exe)        （MpvController.resolveMpvBinary）
 * - ffmpeg   → resources/ffmpeg/ffmpeg(.exe)  （SpectrumBridge.resolveFfmpegBinary）
 *
 * 暂存目录不入库（.gitignore 的 /runtime/）；三平台文件名规则与运行时解析保持同源。
 */
const fs = require('fs')
const path = require('path')

/** electron-builder 目标平台 → Node process.platform 口径 */
const NODE_PLATFORM = { win: 'win32', mac: 'darwin', linux: 'linux' }

function mpvBinaryName(nodePlatform) {
  return nodePlatform === 'win32' ? 'mpv.exe' : 'mpv'
}

function ffmpegBinaryName(nodePlatform) {
  return nodePlatform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
}

/** 查找 mpv 源文件：Windows 额外附带 d3dcompiler_43.dll（老系统 D3D 解码依赖） */
function findMpvSources(projectRoot, nodePlatform) {
  const dir = path.join(projectRoot, 'tools', 'mpv')
  const main = path.join(dir, mpvBinaryName(nodePlatform))
  const sources = fs.existsSync(main) ? [main] : []
  if (nodePlatform === 'win32') {
    const dll = path.join(dir, 'd3dcompiler_43.dll')
    if (sources.length > 0 && fs.existsSync(dll)) sources.push(dll)
  }
  return sources
}

/** 查找 @ffmpeg-installer 的平台二进制（兼容 npm 提升布局与 pnpm .pnpm 布局） */
function findFfmpegSource(projectRoot, nodePlatform, arch) {
  const name = ffmpegBinaryName(nodePlatform)
  const pkgShort = `${nodePlatform}-${arch}`
  const candidates = [
    path.join(projectRoot, 'node_modules', '@ffmpeg-installer', 'ffmpeg', 'node_modules', '@ffmpeg-installer', pkgShort),
    path.join(projectRoot, 'node_modules', '@ffmpeg-installer', pkgShort),
  ]
  const pnpmRoot = path.join(projectRoot, 'node_modules', '.pnpm')
  if (fs.existsSync(pnpmRoot)) {
    for (const entry of fs.readdirSync(pnpmRoot)) {
      if (!entry.startsWith(`@ffmpeg-installer+${pkgShort}@`)) continue
      candidates.push(path.join(pnpmRoot, entry, 'node_modules', '@ffmpeg-installer', pkgShort))
    }
  }
  for (const dir of candidates) {
    const binary = path.join(dir, name)
    if (fs.existsSync(binary)) return binary
  }
  return null
}

function formatMb(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/**
 * 暂存 mpv / ffmpeg 到 runtime/<子目录>
 * @returns {{ mpv: string[], ffmpeg: string[], totalBytes: number }}
 * @throws 找不到必需二进制时抛出带处置指令的错误
 */
function stageRuntimeBinaries(projectRoot, options = {}) {
  const platform = options.platform || 'win'
  const nodePlatform = NODE_PLATFORM[platform]
  if (!nodePlatform) throw new Error(`不支持的打包平台：${platform}（期望 win|mac|linux）`)
  const arch = options.arch || process.arch
  const runtimeDir = options.runtimeDir || path.join(projectRoot, 'runtime')
  // CI 结构验证：不随包 mpv/ffmpeg（大二进制无法入库），正式包必须带运行时
  if (options.skip) {
    return { runtimeDir, mpv: [], ffmpeg: [], totalBytes: 0, skipped: true }
  }
  const mpvOut = path.join(runtimeDir, 'mpv')
  const ffmpegOut = path.join(runtimeDir, 'ffmpeg')
  fs.mkdirSync(mpvOut, { recursive: true })
  fs.mkdirSync(ffmpegOut, { recursive: true })

  const mpvSources = findMpvSources(projectRoot, nodePlatform)
  if (mpvSources.length === 0) {
    throw new Error(
      `未找到 ${nodePlatform} 版 mpv 二进制（期望 tools/mpv/${mpvBinaryName(nodePlatform)}）。\n` +
      '  请从 https://mpv.io/installation/ 获取对应平台构建放入 tools/mpv/ 后重试。'
    )
  }
  const mpvFiles = []
  let totalBytes = 0
  for (const src of mpvSources) {
    const dest = path.join(mpvOut, path.basename(src))
    fs.copyFileSync(src, dest)
    const size = fs.statSync(dest).size
    totalBytes += size
    mpvFiles.push(`${path.basename(dest)} (${formatMb(size)})`)
  }

  const ffmpegSrc = findFfmpegSource(projectRoot, nodePlatform, arch)
  if (!ffmpegSrc) {
    throw new Error(
      `未找到 @ffmpeg-installer/${nodePlatform}-${arch} 二进制（SpectrumBridge 依赖）。\n` +
      '  请在当前平台执行 pnpm install 拉取可选依赖 @ffmpeg-installer/ffmpeg 后重试。'
    )
  }
  const ffmpegDest = path.join(ffmpegOut, path.basename(ffmpegSrc))
  fs.copyFileSync(ffmpegSrc, ffmpegDest)
  const ffmpegSize = fs.statSync(ffmpegDest).size
  totalBytes += ffmpegSize

  return {
    runtimeDir,
    mpv: mpvFiles,
    ffmpeg: [`${path.basename(ffmpegDest)} (${formatMb(ffmpegSize)})`],
    totalBytes,
  }
}

module.exports = {
  NODE_PLATFORM,
  mpvBinaryName,
  ffmpegBinaryName,
  findMpvSources,
  findFfmpegSource,
  stageRuntimeBinaries,
}
