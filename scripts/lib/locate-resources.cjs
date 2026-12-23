/**
 * 定位 Electron 打包产物中的 resources 目录（含 app.asar）
 *
 * 覆盖三平台 electron-builder 输出结构：
 * - Windows：<build>/win-unpacked/resources
 * - Linux：<build>/linux-unpacked/resources
 * - macOS：<build>/mac/<name>.app/Contents/Resources（或 mac-arm64 / mac-universal 等）
 * 找不到时返回 null。
 */
const fs = require('fs')
const path = require('path')

function locateResourcesDir(root) {
  const direct = [
    path.join(root, 'win-unpacked', 'resources'),
    path.join(root, 'linux-unpacked', 'resources'),
  ]
  for (const dir of direct) {
    if (fs.existsSync(path.join(dir, 'app.asar'))) return dir
  }
  const stack = [{ dir: root, depth: 0 }]
  while (stack.length > 0) {
    const { dir, depth } = stack.pop()
    let entries = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const full = path.join(dir, entry.name)
      if ((entry.name === 'resources' || entry.name === 'Resources') && depth >= 1) {
        if (fs.existsSync(path.join(full, 'app.asar'))) return full
      }
      if (depth < 5) stack.push({ dir: full, depth: depth + 1 })
    }
  }
  return null
}

module.exports = { locateResourcesDir }
