/**
 * 安装前（构建期）自定义图标 → 全量构建资源同步
 *
 * --app-icon 只传给 electron-builder 会留下「EXE/安装器变了，但托盘、任务栏回落、
 * 页面 favicon 仍是默认图标」的不一致。本脚本在图标生成步骤之后运行，把源图标
 * （.png 或 .ico）统一转码并覆盖所有随包分发的图标资源，使安装前通道全部入口同源。
 *
 * 用法：node scripts/apply-build-brand.cjs <iconPath>
 * 也导出 applyBrandIconToAssets(iconPath, root) 供 build-electron.cjs 调用。
 */

const fs = require('fs')
const path = require('path')
const sharp = require('sharp')
const { extractLargestPngFromIco } = require('./lib/ico-extract.cjs')

const ROOT = path.resolve(__dirname, '..')
const ICO_SIZES = [16, 20, 24, 32, 48, 64, 128, 256]

/** 将多尺寸 PNG buffer 打包为 PNG-in-ICO（与 scripts/generate-ico.cjs 同格式） */
function assembleIco(pngBuffers) {
  const entries = []
  let offset = 6 + pngBuffers.length * 16
  for (let i = 0; i < pngBuffers.length; i++) {
    const size = ICO_SIZES[i]
    entries.push({
      size: pngBuffers[i].length,
      offset,
      width: size === 256 ? 0 : size,
      height: size === 256 ? 0 : size,
    })
    offset += pngBuffers[i].length
  }
  const parts = [
    Buffer.from([0x00, 0x00, 0x01, 0x00, entries.length & 0xff, (entries.length >> 8) & 0xff]),
  ]
  for (const e of entries) {
    const entry = Buffer.alloc(16)
    entry[0] = e.width
    entry[1] = e.height
    entry[4] = 1
    entry[6] = 32
    entry.writeUInt32LE(e.size, 8)
    entry.writeUInt32LE(e.offset, 12)
    parts.push(entry)
  }
  for (const buf of pngBuffers) parts.push(buf)
  return Buffer.concat(parts)
}

/**
 * 把自定义图标写入全部构建资源；返回覆盖的文件相对路径列表。
 * @param {string} iconPath 源图标绝对路径（.png / .ico）
 * @param {string} [projectRoot]
 * @returns {Promise<string[]>}
 */
async function applyBrandIconToAssets(iconPath, projectRoot = ROOT) {
  const ext = path.extname(iconPath).toLowerCase()
  const basePng = ext === '.ico'
    ? await extractLargestPngFromIco(iconPath, sharp)
    : await sharp(iconPath).png().toBuffer()

  // 放大到至少 256px 作为统一母版，避免小图标在大尺寸档位糊掉
  const meta = await sharp(basePng).metadata()
  const master = (meta.width || 0) >= 256 && (meta.height || 0) >= 256
    ? basePng
    : await sharp(basePng).resize(256, 256, { fit: 'cover' }).png().toBuffer()

  const pngBySize = new Map()
  for (const size of ICO_SIZES) {
    pngBySize.set(size, await sharp(master).resize(size, size, { fit: 'cover' }).png().toBuffer())
  }
  const ico = assembleIco(ICO_SIZES.map((s) => pngBySize.get(s)))

  const outputs = [
    // 主 EXE / 任务栏回落 / 快捷方式默认图标（asarUnpack 消费）
    ['assets/build/icon.ico', ico],
    ['assets/build/icon-256x256.png', pngBySize.get(256)],
    ['assets/build/icon-1024x1024.png', await sharp(master).resize(1024, 1024, { fit: 'cover' }).png().toBuffer()],
    // 托盘默认态与播放态（运行时自定义图标播放/暂停恒定，保持一致）
    ['assets/tray/icon.png', pngBySize.get(24)],
    ['assets/tray/icon-playing.png', pngBySize.get(24)],
    // 页面 favicon / PWA 图标
    ['src/renderer/favicon.ico', ico],
    ['src/renderer/favicon-16x16.png', pngBySize.get(16)],
    ['src/renderer/favicon-32x32.png', pngBySize.get(32)],
    ['src/renderer/apple-touch-icon.png', await sharp(master).resize(180, 180, { fit: 'cover' }).png().toBuffer()],
  ]

  const written = []
  for (const [rel, data] of outputs) {
    const abs = path.join(projectRoot, rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, data)
    written.push(rel)
  }
  return written
}

if (require.main === module) {
  const iconArg = process.argv[2]
  if (!iconArg) {
    console.error('用法：node scripts/apply-build-brand.cjs <iconPath>')
    process.exit(1)
  }
  applyBrandIconToAssets(path.resolve(process.cwd(), iconArg))
    .then((files) => {
      console.log(`✓ 自定义图标已同步到 ${files.length} 项构建资源：`)
      for (const f of files) console.log(`  - ${f}`)
    })
    .catch((e) => {
      console.error(`✗ 自定义图标转码失败：${e.message}`)
      process.exit(1)
    })
}

module.exports = { applyBrandIconToAssets, assembleIco }
