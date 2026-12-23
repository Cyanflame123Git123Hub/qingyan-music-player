/**
 * ICO 图标生成脚本
 *
 * 生成多分辨率 Windows ICO 文件
 * 基于纯 JS 实现，无需外部依赖
 *
 * 用法：node scripts/generate-ico.cjs
 */

const fs = require('fs')
const path = require('path')
const zlib = require('zlib')

const OUTPUT_DIR = path.join(__dirname, '../assets/build')
const SIZES = [16, 20, 24, 32, 48, 64, 128, 256]
// 统一设计源（与 scripts/generate-icons.cjs 同一造型语言）：
//   ≤48px 用小尺寸版 logo-sm.svg（深空青黑底 + 发光青色单音符，避免小尺寸糊掉）
//   >48px 用完整版 logo.svg（带光晕、暖橙余烬与火星）
const BRAND = { primary: [47, 242, 231], accent: [255, 177, 67], bg: [3, 21, 27] }
let sharp = null
try { sharp = require('sharp') }
catch (e) { /* sharp 不可用，使用纯 JS fallback */ }

function sourceForSize(size) {
  return path.join(OUTPUT_DIR, size <= 48 ? 'logo-sm.svg' : 'logo.svg')
}

console.log(sharp ? 'Generating ICO (sharp mode, unified design)...' : 'Generating ICO (pure JS fallback mode)...')
console.log('Sizes:', SIZES.join(', '))

// ICO 文件头
const ICO_HEADER = Buffer.from([
  0x00, 0x00, // Reserved (2 bytes)
  0x01, 0x00, // Type: ICO (2 bytes)
])

// CRC32 table
const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1)
    t[i] = c
  }
  return t
})()

function crc32(buf) {
  let crc = 0xFFFFFFFF
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8)
  return (crc ^ 0xFFFFFFFF) >>> 0
}

function crc32_buf(buf) {
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(buf), 0)
  return crcBuf
}

/**
 * 用纯 JS 生成带品牌渐变的圆角方形 PNG（RGBA）
 */
function generateGradientPNG(size) {
  const BRAND = { primary: [47, 242, 231], accent: [255, 177, 67], bg: [3, 21, 27] }
  const rowBytes = size * 4
  const filterNone = Buffer.from([0])
  const rows = []

  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(rowBytes, 0)
    for (let x = 0; x < size; x++) {
      const cx = size / 2 - 0.5, cy = size / 2 - 0.5
      const rx = size / 2 - 2, ry = size / 2 - 2
      const dist = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2
      let r, g, b
      if (dist > 1.0) {
        r = BRAND.bg[0]; g = BRAND.bg[1]; b = BRAND.bg[2]
      } else {
        const t = (x + y) / Math.max(1, 2 * (size - 1))
        r = Math.round(BRAND.primary[0] * (1 - t) + BRAND.accent[0] * t)
        g = Math.round(BRAND.primary[1] * (1 - t) + BRAND.accent[1] * t)
        b = Math.round(BRAND.primary[2] * (1 - t) + BRAND.accent[2] * t)
      }
      row[x * 4] = r; row[x * 4 + 1] = g; row[x * 4 + 2] = b; row[x * 4 + 3] = 255
    }
    rows.push(Buffer.concat([filterNone, row]))
  }

  const rawImage = Buffer.concat(rows)
  const deflated = zlib.deflateSync(rawImage, { level: 6 })
  const pngSig = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt16BE(size, 4); ihdr[8] = 8; ihdr[9] = 6

  const parts = [pngSig]
  const ihdrLen = Buffer.alloc(4); ihdrLen.writeUInt32BE(13, 0)
  parts.push(ihdrLen, Buffer.from('IHDR', 'ascii'), ihdr, crc32_buf(Buffer.concat([Buffer.from('IHDR', 'ascii'), ihdr])))
  const idatLen = Buffer.alloc(4); idatLen.writeUInt32BE(deflated.length, 0)
  parts.push(idatLen, Buffer.from('IDAT', 'ascii'), deflated, crc32_buf(Buffer.concat([Buffer.from('IDAT', 'ascii'), deflated])))
  const iendLen = Buffer.alloc(4); iendLen.writeUInt32BE(0, 0)
  parts.push(iendLen, Buffer.from('IEND', 'ascii'), crc32_buf(Buffer.from('IEND', 'ascii')))
  return Buffer.concat(parts)
}

function assembleICO(pngBuffers, outputPath) {
  const entries = []
  let dataOffset = 6 + pngBuffers.length * 16
  for (let i = 0; i < pngBuffers.length; i++) {
    const size = SIZES[i]
    entries.push({ size: pngBuffers[i].length, offset: dataOffset, width: size === 256 ? 0 : size, height: size === 256 ? 0 : size })
    dataOffset += pngBuffers[i].length
  }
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
  fs.writeFileSync(outputPath, Buffer.concat(parts))
}

async function main() {
  const outputPath = path.join(OUTPUT_DIR, 'icon.ico')

  if (sharp) {
    const pngBuffers = []
    for (const size of SIZES) {
      try {
        // 按尺寸选择设计源（≤48 小尺寸版 / >48 完整版），与 generate-icons.cjs 保持一致
        const buf = await sharp(sourceForSize(size))
          .resize(size, size, { fit: 'cover' })
          .png({ compressionLevel: 9, adaptiveFiltering: true, effort: 10 })
          .toBuffer()
        pngBuffers.push(buf)
      } catch (err) {
        console.error(`  ✗ sharp ${size}px: ${err.message}`)
        pngBuffers.push(generateGradientPNG(size))
      }
    }
    assembleICO(pngBuffers, outputPath)
    console.log('  ✓ Generated from unified SVG design via sharp')
  } else {
    const pngBuffers = SIZES.map(size => generateGradientPNG(size))
    assembleICO(pngBuffers, outputPath)
    console.log('  ✓ Generated via JS fallback')
  }

  const stat = fs.statSync(outputPath)
  console.log(`✓ ${outputPath} (${(stat.size / 1024).toFixed(1)} KB, ${SIZES.length} resolutions)`)
}

main().catch(err => { console.error('ICO generation failed:', err); process.exit(1) })
