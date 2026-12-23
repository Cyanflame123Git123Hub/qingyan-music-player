/**
 * 系统层图标统一生成脚本
 *
 * 设计源（全部来自同一造型语言：深空青黑底 + 发光青色单音符 + 暖橙余烬）：
 *   - assets/build/logo.svg        完整版（带光晕、余烬与火星），用于 >48px
 *   - assets/build/logo-sm.svg     小尺寸版（去光晕滤镜，放大音符），用于 ≤48px
 *   - assets/tray/icon.svg         托盘默认态（同小尺寸造型）
 *   - assets/tray/icon-playing.svg 托盘播放态（符头内嵌深色播放三角）
 *   - src/renderer/favicon.svg     favicon（同小尺寸造型）
 *   - assets/preset-icons/*.svg    自定义推荐图标（双音符系列，输出 256×256 PNG）
 *
 * 用法：node scripts/generate-icons.cjs
 */

const fs = require('fs')
const path = require('path')

// ── 图像引擎（优先 sharp → fallback 占位）───────────────────────────────────
let engine = null
try {
  const sharp = require('sharp')
  engine = { name: 'sharp', sharp }
} catch (e) {
  engine = { name: 'fallback' }
}
console.log(`Image engine: ${engine.name}`)

const ROOT = path.join(__dirname, '..')
const DIRS = {
  renderer: path.join(ROOT, 'src/renderer'),
  tray: path.join(ROOT, 'assets/tray'),
  build: path.join(ROOT, 'assets/build'),
}
const SVG = {
  logo: path.join(DIRS.build, 'logo.svg'),
  logoSm: path.join(DIRS.build, 'logo-sm.svg'),
  tray: path.join(DIRS.tray, 'icon.svg'),
  trayPlaying: path.join(DIRS.tray, 'icon-playing.svg'),
  favicon: path.join(DIRS.renderer, 'favicon.svg'),
}
// 自定义推荐图标：主文件在 assets/preset-icons，256×256 PNG 输出给渲染层打包
const PRESET_SRC_DIR = path.join(ROOT, 'assets/preset-icons')
const PRESET_OUT_DIR = path.join(DIRS.renderer, 'assets/preset-icons')
const PRESET_ICONS = [
  ['duo-flame-amber.svg', 'duo-flame-amber.png', 'Preset amber'],
  ['duo-flame-cyan.svg', 'duo-flame-cyan.png', 'Preset cyan'],
  ['duo-flame-ring.svg', 'duo-flame-ring.png', 'Preset ring'],
]

// 尺寸分级：≤48px 用小尺寸版，>48px 用完整版（同一造型，细节密度不同）
function sourceForSize(size) {
  return size <= 48 ? SVG.logoSm : SVG.logo
}

async function renderSVGToPNG(svgPath, size) {
  if (engine.name === 'sharp') {
    // 最高无损压缩：图标以渐变/光晕为主，高压缩等级可显著减小 1024px 等大图体积
    return engine.sharp(svgPath).resize(size, size).png({
      compressionLevel: 9,
      adaptiveFiltering: true,
      effort: 10,
    }).toBuffer()
  }
  return createPlaceholderPNG(size)
}

// ── fallback：纯色 PNG（无 sharp 时保证流程不中断）──────────────────────────
function createPlaceholderPNG(size) {
  const zlib = require('zlib')
  const rowBytes = size * 4
  const row = Buffer.alloc(rowBytes, 0)
  for (let x = 0; x < size; x++) {
    row[x * 4] = 47; row[x * 4 + 1] = 242; row[x * 4 + 2] = 231; row[x * 4 + 3] = 255
  }
  const rawImage = Buffer.concat([Buffer.from([0]), row])
  const deflated = zlib.deflateSync(rawImage, { level: 6 })
  const pngSig = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt16BE(size, 4)
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0)
    const t = Buffer.from(type, 'ascii')
    return Buffer.concat([len, t, data, crc32Buf(Buffer.concat([t, data]))])
  }
  return Buffer.concat([
    pngSig,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflated),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
function crc32(buf) {
  let crc = 0xFFFFFFFF
  const table = []
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1)
    table[n] = c
  }
  for (let i = 0; i < buf.length; i++) crc = table[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8)
  return (crc ^ 0xFFFFFFFF) >>> 0
}
function crc32Buf(buf) {
  const b = Buffer.alloc(4); b.writeUInt32BE(crc32(buf), 0); return b
}

// ── ICO 组装（PNG 内嵌，Windows 支持）───────────────────────────────────────
function buildICO(pngBuffers, sizes) {
  const entries = pngBuffers.map((buf, i) => ({ buf, size: sizes[i] }))
  let dataOffset = 6 + entries.length * 16
  const parts = [Buffer.from([0x00, 0x00, 0x01, 0x00, entries.length & 0xFF, Math.floor(entries.length / 256) & 0xFF])]
  for (const e of entries) {
    const entry = Buffer.alloc(16)
    entry[0] = e.size >= 256 ? 0 : e.size
    entry[1] = e.size >= 256 ? 0 : e.size
    entry[4] = 1; entry[6] = 32
    entry.writeUInt32LE(e.buf.length, 8)
    entry.writeUInt32LE(dataOffset, 12)
    parts.push(entry)
    dataOffset += e.buf.length
  }
  for (const e of entries) parts.push(e.buf)
  return Buffer.concat(parts)
}

async function emit(dir, filename, svgPath, size, label) {
  try {
    const buf = await renderSVGToPNG(svgPath, size)
    fs.writeFileSync(path.join(dir, filename), buf)
    console.log(`  ✓ ${label}: ${filename} (${size}×${size})`)
    return buf
  } catch (err) {
    console.error(`  ✗ ${label} ${size}px: ${err.message}`)
    return null
  }
}

async function generateAll() {
  console.log('\nGenerating unified system icons...\n')

  // 1. 托盘图标（统一小尺寸造型）：16/20/24/32/48/64 + 默认 24 + 播放态 24
  for (const size of [16, 20, 24, 32, 48, 64]) {
    await emit(DIRS.tray, `icon-${size}x${size}.png`, SVG.tray, size, 'Tray')
  }
  await emit(DIRS.tray, 'icon.png', SVG.tray, 24, 'Tray default')
  await emit(DIRS.tray, 'icon-playing.png', SVG.trayPlaying, 24, 'Tray playing')

  // 2. Favicon：16/32 PNG + ICO(16/32)
  await emit(DIRS.renderer, 'favicon-16x16.png', SVG.favicon, 16, 'Favicon')
  await emit(DIRS.renderer, 'favicon-32x32.png', SVG.favicon, 32, 'Favicon')
  try {
    const p16 = await renderSVGToPNG(SVG.favicon, 16)
    const p32 = await renderSVGToPNG(SVG.favicon, 32)
    fs.writeFileSync(path.join(DIRS.renderer, 'favicon.ico'), buildICO([p16, p32], [16, 32]))
    console.log('  ✓ Favicon: favicon.ico (16/32px)')
  } catch (err) {
    console.error(`  ✗ Favicon ICO: ${err.message}`)
  }

  // 3. Apple Touch Icon (180) + PWA 192/512：大尺寸用完整版造型
  await emit(DIRS.renderer, 'apple-touch-icon.png', SVG.logo, 180, 'Apple Touch')
  await emit(DIRS.renderer, 'icon-192x192.png', SVG.logo, 192, 'PWA icon')
  await emit(DIRS.renderer, 'icon-512x512.png', SVG.logo, 512, 'PWA icon')

  // 4. 应用图标（assets/build）：≤48 小尺寸版，>48 完整版
  // 1024 供 mac 打包（electron-builder 的 mac.icon 推荐 1024×1024 png）
  for (const size of [16, 22, 24, 32, 48, 64, 128, 256, 512, 1024]) {
    await emit(DIRS.build, `icon-${size}x${size}.png`, sourceForSize(size), size, 'App icon')
  }

  // 5. 自定义推荐图标（256×256 PNG，供关于页/主题页「系统推荐图标」与 branding:set 转码）
  fs.mkdirSync(PRESET_OUT_DIR, { recursive: true })
  for (const [srcName, outName, label] of PRESET_ICONS) {
    await emit(PRESET_OUT_DIR, outName, path.join(PRESET_SRC_DIR, srcName), 256, label)
  }

  console.log('\nIcon generation complete! (all sizes share one design language)')
}

generateAll().catch(err => {
  console.error('Icon generation failed:', err)
  process.exit(1)
})
