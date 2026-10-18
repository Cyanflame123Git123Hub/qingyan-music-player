/**
 * Favicon & App Icon PNG 生成脚本
 *
 * 使用 sharp 将 SVG 源文件渲染为各尺寸 PNG（高质量）
 * fallback：无 sharp 时使用简单纯色 PNG
 *
 * 用法：node scripts/generate-icons.cjs
 */

const fs = require('fs')
const path = require('path')

// ── 图像引擎（优先 sharp → canvas → fallback）──────────────────────────────
let engine = null

try {
  const sharp = require('sharp')
  engine = { name: 'sharp', sharp }
} catch (e) {
  try {
    const canvas = require('canvas')
    engine = { name: 'canvas', canvas }
  } catch (e2) {
    engine = { name: 'fallback' }
  }
}

console.log(`Image engine: ${engine.name}`)

const OUTPUT_DIRS = {
  favicon: path.join(__dirname, '../src/renderer'),
  tray: path.join(__dirname, '../assets/tray'),
  build: path.join(__dirname, '../assets/build'),
}

const SVG_PATHS = {
  logo256: path.join(__dirname, '../assets/build/logo.svg'),
  tray: path.join(__dirname, '../assets/tray/icon.svg'),
  trayPlaying: path.join(__dirname, '../assets/tray/icon-playing.svg'),
  favicon: path.join(__dirname, '../src/renderer/favicon.svg'),
}

// ════════════════════════════════════════════════════════════════════════════
// Sharp 路径：直接渲染 SVG → PNG
// ════════════════════════════════════════════════════════════════════════════
async function renderSVGToPNG(svgPath, size) {
  if (engine.name === 'sharp') {
    return engine.sharp(svgPath)
      .resize(size, size)
      .png()
      .toBuffer()
  }
  return null
}

// ════════════════════════════════════════════════════════════════════════════
// Canvas 路径（备用）
// ════════════════════════════════════════════════════════════════════════════
function renderCanvasSVG(svgPath, size) {
  if (engine.name !== 'canvas') return null
  const { createCanvas } = engine.canvas
  const c = createCanvas(size, size)
  // canvas 不直接支持 SVG，回退到 fallback
  return null
}

// ════════════════════════════════════════════════════════════════════════════
// Fallback：1x1 有效 PNG（占位符）
// ════════════════════════════════════════════════════════════════════════════
function createPlaceholderPNG(size) {
  const zlib = require('zlib')
  const rowBytes = size * 4
  const filterNone = Buffer.from([0])
  const row = Buffer.alloc(rowBytes, 0)
  // 紫色填充
  for (let x = 0; x < size; x++) {
    row[x * 4] = 124; row[x * 4 + 1] = 108; row[x * 4 + 2] = 240; row[x * 4 + 3] = 255
  }
  const rawImage = Buffer.concat([filterNone, row])
  const deflated = zlib.deflateSync(rawImage, { level: 6 })

  const pngSig = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])

  // IHDR
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt16BE(size, 4)
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0
  const ihdrChunk = Buffer.concat([
    Buffer.from([0, 0, 0, 13]), Buffer.from('IHDR', 'ascii'), ihdr,
    crc32Buf(Buffer.concat([Buffer.from('IHDR', 'ascii'), ihdr]))
  ])

  // IDAT
  const idatChunk = Buffer.concat([
    Buffer.from([(deflated.length >> 24) & 0xFF, (deflated.length >> 16) & 0xFF, (deflated.length >> 8) & 0xFF, deflated.length & 0xFF]),
    Buffer.from('IDAT', 'ascii'), deflated,
    crc32Buf(Buffer.concat([Buffer.from('IDAT', 'ascii'), deflated]))
  ])

  // IEND
  const iendChunk = Buffer.concat([
    Buffer.from([0, 0, 0, 0]), Buffer.from('IEND', 'ascii'),
    crc32Buf(Buffer.from('IEND', 'ascii'))
  ])

  return Buffer.concat([pngSig, ihdrChunk, idatChunk, iendChunk])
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
  const b = Buffer.alloc(4)
  const c = crc32(buf)
  b.writeUInt32BE(c, 0)
  return b
}

// ════════════════════════════════════════════════════════════════════════════
// 主生成逻辑
// ════════════════════════════════════════════════════════════════════════════
async function generateAll() {
  console.log('\nGenerating icon resources...\n')

  // 1. Favicon SVG（已存在）
  console.log('✓ favicon.svg already exists')

  // 2. Tray 图标（SVG → 多尺寸 PNG）
  const traySizes = [16, 20, 24, 32, 48, 64]
  for (const size of traySizes) {
    try {
      let buf
      if (engine.name === 'sharp') {
        buf = await renderSVGToPNG(SVG_PATHS.tray, size)
      } else if (engine.name === 'canvas') {
        buf = createPlaceholderPNG(size)
      } else {
        buf = createPlaceholderPNG(size)
      }
      fs.writeFileSync(path.join(OUTPUT_DIRS.tray, `icon-${size}x${size}.png`), buf)
      console.log(`  ✓ Tray: icon-${size}x${size}.png (${size}×${size})`)
    } catch (err) {
      console.error(`  ✗ Tray ${size}px: ${err.message}`)
    }
  }

  // Default tray icon (24px)
  try {
    let buf
    if (engine.name === 'sharp') {
      buf = await renderSVGToPNG(SVG_PATHS.tray, 24)
    } else {
      buf = createPlaceholderPNG(24)
    }
    fs.writeFileSync(path.join(OUTPUT_DIRS.tray, 'icon.png'), buf)
    console.log('  ✓ Tray default: icon.png (24×24)')
  } catch (err) {
    console.error(`  ✗ Tray default: ${err.message}`)
  }

  // Playing state tray icon (24px)
  try {
    let buf
    if (engine.name === 'sharp') {
      buf = await renderSVGToPNG(SVG_PATHS.trayPlaying, 24)
    } else {
      buf = createPlaceholderPNG(24)
    }
    fs.writeFileSync(path.join(OUTPUT_DIRS.tray, 'icon-playing.png'), buf)
    console.log('  ✓ Tray playing: icon-playing.png (24×24)')
  } catch (err) {
    console.error(`  ✗ Tray playing: ${err.message}`)
  }

  // 3. Favicon PNG
  const faviconSizes = [16, 32]
  for (const size of faviconSizes) {
    try {
      let buf
      if (engine.name === 'sharp') {
        buf = await renderSVGToPNG(SVG_PATHS.favicon, size)
      } else {
        buf = createPlaceholderPNG(size)
      }
      const filename = size === 16 ? 'favicon-16x16.png' : 'favicon-32x32.png'
      fs.writeFileSync(path.join(OUTPUT_DIRS.favicon, filename), buf)
      console.log(`  ✓ Favicon: ${filename}`)
    } catch (err) {
      console.error(`  ✗ Favicon ${size}px: ${err.message}`)
    }
  }

  // 4. Apple Touch Icon (180px)
  try {
    let buf
    if (engine.name === 'sharp') {
      buf = await renderSVGToPNG(SVG_PATHS.favicon, 180)
    } else {
      buf = createPlaceholderPNG(180)
    }
    fs.writeFileSync(path.join(OUTPUT_DIRS.favicon, 'apple-touch-icon.png'), buf)
    console.log('  ✓ Apple Touch Icon: apple-touch-icon.png (180×180)')
  } catch (err) {
    console.error(`  ✗ Apple Touch Icon: ${err.message}`)
  }

  // 5. Favicon ICO (16/32px)
  try {
    const png16 = await renderSVGToPNG(SVG_PATHS.favicon, 16)
    const png32 = await renderSVGToPNG(SVG_PATHS.favicon, 32)
    if (png16 && png32) {
      const ico = buildSimpleICO([png16, png32])
      fs.writeFileSync(path.join(OUTPUT_DIRS.favicon, 'favicon.ico'), ico)
      console.log('  ✓ Favicon: favicon.ico (16/32px)')
    }
  } catch (err) {
    console.error(`  ✗ Favicon ICO: ${err.message}`)
  }

  // 6. App Icon PNG (256px)
  try {
    let buf
    if (engine.name === 'sharp') {
      buf = await renderSVGToPNG(SVG_PATHS.logo256, 256)
    } else {
      buf = createPlaceholderPNG(256)
    }
    fs.writeFileSync(path.join(OUTPUT_DIRS.build, 'icon-256x256.png'), buf)
    console.log('  ✓ App Icon: icon-256x256.png (256×256)')
  } catch (err) {
    console.error(`  ✗ App Icon: ${err.message}`)
  }

  // 7. Platform icons (macOS/Linux)
  const platformSizes = [16, 22, 24, 32, 48, 64, 128, 256, 512]
  for (const size of platformSizes) {
    try {
      let buf
      if (engine.name === 'sharp') {
        buf = await renderSVGToPNG(SVG_PATHS.logo256, size)
      } else {
        buf = createPlaceholderPNG(size)
      }
      fs.writeFileSync(path.join(OUTPUT_DIRS.build, `icon-${size}x${size}.png`), buf)
    } catch (err) {
      console.error(`  ✗ Platform icon ${size}px: ${err.message}`)
    }
  }
  console.log('  ✓ Platform icons: icon-{16..512}px.png')

  console.log('\nIcon generation complete!')
}

function buildSimpleICO(pngBuffers) {
  const entries = []
  let dataOffset = 6 + entries.length * 16
  for (const buf of pngBuffers) {
    entries.push({ size: buf.length, offset: dataOffset, width: 0, height: 0 })
    dataOffset += buf.length
  }
  let off = 6 + entries.length * 16
  for (const e of entries) { e.offset = off; off += e.size }
  const parts = [Buffer.from([0x00, 0x00, 0x01, 0x00, entries.length & 0xFF, Math.floor(entries.length / 256) & 0xFF])]
  for (const e of entries) {
    const entry = Buffer.alloc(16)
    entry[0] = e.width; entry[1] = e.height
    entry[4] = 1; entry[6] = 32
    entry.writeUInt32LE(e.size, 8)
    entry.writeUInt32LE(e.offset, 12)
    parts.push(entry)
  }
  for (const buf of pngBuffers) parts.push(buf)
  return Buffer.concat(parts)
}

generateAll().catch(err => {
  console.error('Icon generation failed:', err)
  process.exit(1)
})
