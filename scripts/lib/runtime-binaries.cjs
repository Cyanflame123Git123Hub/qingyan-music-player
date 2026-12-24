/**
 * 运行时二进制打包（E3 / F4）
 *
 * 把播放层依赖的 mpv 复制到 runtime/ 暂存目录，
 * 由 electron-builder 的 extraResources 映射到安装包 resources/mpv：
 * - mpv → resources/mpv/mpv(.exe)（MpvController.resolveMpvBinary 的随包路径）
 *
 * F4 起频谱支路改由 mpv 编码模式输出 PCM（SpectrumBridge），
 * 不再随包独立 ffmpeg，安装包减少约 61.5MB。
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

/**
 * macOS 官方 mpv 为 app bundle（主程序 5MB，动态框架在 Contents/Frameworks）：
 * 仅复制主程序无法独立运行，必须整包复制。
 */
function findMpvAppBundle(projectRoot, nodePlatform) {
  if (nodePlatform !== 'darwin') return null
  const appDir = path.join(projectRoot, 'tools', 'mpv', 'mpv.app')
  return fs.existsSync(path.join(appDir, 'Contents', 'MacOS', 'mpv')) ? appDir : null
}

/** 递归统计目录字节数（macOS mpv.app 整包体积校验） */
function dirSize(dir) {
  let total = 0
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) total += dirSize(full)
    else if (entry.isFile()) total += fs.statSync(full).size
  }
  return total
}

function formatMb(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/**
 * 暂存 mpv 到 runtime/mpv
 * @returns {{ runtimeDir: string, mpv: string[], totalBytes: number, skipped?: boolean }}
 * @throws 找不到必需二进制时抛出带处置指令的错误
 */
function stageRuntimeBinaries(projectRoot, options = {}) {
  const platform = options.platform || 'win'
  const nodePlatform = NODE_PLATFORM[platform]
  if (!nodePlatform) throw new Error(`不支持的打包平台：${platform}（期望 win|mac|linux）`)
  const runtimeDir = options.runtimeDir || path.join(projectRoot, 'runtime')
  // CI 结构验证：不随包 mpv（大二进制无法入库），正式包必须带运行时
  if (options.skip) {
    return { runtimeDir, mpv: [], totalBytes: 0, skipped: true }
  }
  const mpvOut = path.join(runtimeDir, 'mpv')
  fs.mkdirSync(mpvOut, { recursive: true })

  const mpvFiles = []
  let totalBytes = 0
  const mpvBundleSrc = findMpvAppBundle(projectRoot, nodePlatform)
  if (mpvBundleSrc) {
    const dest = path.join(mpvOut, 'mpv.app')
    fs.cpSync(mpvBundleSrc, dest, { recursive: true })
    const bundleSize = dirSize(dest)
    totalBytes += bundleSize
    mpvFiles.push(`mpv.app (${formatMb(bundleSize)})`)
  } else {
    const mpvSources = findMpvSources(projectRoot, nodePlatform)
    if (mpvSources.length === 0) {
      throw new Error(
        `未找到 ${nodePlatform} 版 mpv 二进制（期望 tools/mpv/${mpvBinaryName(nodePlatform)}` +
        `${nodePlatform === 'darwin' ? ' 或 tools/mpv/mpv.app' : ''}）。\n` +
        '  请从 https://mpv.io/installation/ 获取对应平台构建放入 tools/mpv/ 后重试。'
      )
    }
    for (const src of mpvSources) {
      const dest = path.join(mpvOut, path.basename(src))
      fs.copyFileSync(src, dest)
      const size = fs.statSync(dest).size
      totalBytes += size
      mpvFiles.push(`${path.basename(dest)} (${formatMb(size)})`)
    }
  }

  return { runtimeDir, mpv: mpvFiles, totalBytes }
}

module.exports = {
  NODE_PLATFORM,
  mpvBinaryName,
  findMpvSources,
  findMpvAppBundle,
  stageRuntimeBinaries,
}
