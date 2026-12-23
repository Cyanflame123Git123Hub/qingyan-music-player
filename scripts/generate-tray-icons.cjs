/**
 * 托盘图标生成脚本（canvas fallback）
 *
 * 使用 Canvas API 在 Node.js 环境下绘制托盘图标，
 * 输出 16/20/24/32/48/64px 的 PNG 文件。
 *
 * 造型与统一设计源保持一致（assets/tray/icon.svg 的小尺寸造型）：
 * 深空青黑圆角底 + 发光青色单音符（符头 / 符干 / 符尾）+ 暖橙余烬。
 * 无 sharp 时本脚本作为 fallback；有 sharp 时 generate-icons.cjs 已直接渲染 SVG。
 *
 * 用法：node scripts/generate-tray-icons.cjs
 */

const fs = require('fs')
const path = require('path')

// canvas 为可选依赖（原生模块可能安装失败），缺失时优雅降级，
// 避免 `pnpm icons` 因本脚本顶层 require 抛错而整体中断
let createCanvas
try {
  ({ createCanvas } = require('canvas'))
} catch {
  console.log('⚠ canvas 模块不可用，跳过托盘图标生成')
  process.exit(0)
}

// sharp 可用时 generate-icons.cjs 已从统一 SVG 渲染托盘图标，避免 canvas fallback 覆盖成不同观感
try {
  require.resolve('sharp')
  if (!process.env.QY_FORCE_CANVAS_TRAY) {
    console.log('ℹ sharp 可用：托盘图标已由 generate-icons.cjs 从 SVG 渲染，跳过 canvas fallback')
    process.exit(0)
  }
} catch {
  /* 无 sharp：继续使用 canvas fallback */
}

const OUTPUT_DIR = path.join(__dirname, '../assets/tray')
const SIZES = [16, 20, 24, 32, 48, 64]

// 品牌色（与新主图标「发光青色单音符」一致）
const BRAND = {
  bgFrom: '#0a343d',
  bgTo: '#03151b',
  noteLight: '#c8fffb',
  noteMid: '#2ff2e7',
  noteDeep: '#03bcbb',
  ember: '#ffb143',
  rim: 'rgba(83, 239, 231, 0.55)',
}

function roundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

function drawTrayIcon(size) {
  const k = size / 24 // 以 24px 设计源等比缩放
  const canvas = createCanvas(size, size)
  const ctx = canvas.getContext('2d')

  // 圆角矩形深空青黑底（与 logo-sm / tray SVG 同底）
  const r = 5 * k
  ctx.save()
  roundedRect(ctx, 0, 0, size, size, r)
  ctx.clip()
  const bgGrad = ctx.createLinearGradient(0, 0, size, size)
  bgGrad.addColorStop(0, BRAND.bgFrom)
  bgGrad.addColorStop(1, BRAND.bgTo)
  ctx.fillStyle = bgGrad
  ctx.fillRect(0, 0, size, size)

  // 内嵌细边框
  ctx.strokeStyle = BRAND.rim
  ctx.lineWidth = Math.max(0.6, 0.5 * k)
  roundedRect(ctx, 1 * k, 1 * k, 22 * k, 22 * k, 4.2 * k)
  ctx.stroke()

  // 音符渐变（上浅下深）
  const noteGrad = ctx.createLinearGradient(4 * k, 4 * k, 18 * k, 22 * k)
  noteGrad.addColorStop(0, BRAND.noteLight)
  noteGrad.addColorStop(0.32, BRAND.noteMid)
  noteGrad.addColorStop(1, BRAND.noteDeep)

  // 符干（圆角矩形）
  ctx.fillStyle = noteGrad
  roundedRect(ctx, 11.6 * k, 4.6 * k, 2.4 * k, 10.6 * k, 1.2 * k)
  ctx.fill()

  // 符尾（向右下舒展的厚弧）
  ctx.beginPath()
  ctx.moveTo(12.2 * k, 4.6 * k)
  ctx.bezierCurveTo(14.7 * k, 5.1 * k, 16.8 * k, 6.2 * k, 18.4 * k, 7.5 * k)
  ctx.bezierCurveTo(18.8 * k, 7.8 * k, 18.9 * k, 8.2 * k, 18.9 * k, 8.6 * k)
  ctx.lineTo(18.9 * k, 9.9 * k)
  ctx.bezierCurveTo(18.9 * k, 10.3 * k, 18.5 * k, 10.5 * k, 18.2 * k, 10.3 * k)
  ctx.bezierCurveTo(16.5 * k, 9.4 * k, 14.8 * k, 8.9 * k, 12.9 * k, 8.7 * k)
  ctx.closePath()
  ctx.fill()

  // 音符符头
  ctx.beginPath()
  ctx.arc(10.1 * k, 16.8 * k, 3.9 * k, 0, Math.PI * 2)
  ctx.fill()

  // 暖橙余烬（符头内部左下）
  const ember = ctx.createRadialGradient(9.2 * k, 17.4 * k, 0, 9.2 * k, 17.4 * k, 3 * k)
  ember.addColorStop(0, 'rgba(255, 177, 67, 0.92)')
  ember.addColorStop(0.55, 'rgba(255, 138, 42, 0.35)')
  ember.addColorStop(1, 'rgba(255, 138, 42, 0)')
  ctx.fillStyle = ember
  ctx.beginPath()
  ctx.arc(10.1 * k, 16.8 * k, 3.9 * k, 0, Math.PI * 2)
  ctx.fill()

  ctx.restore()
  return canvas.toBuffer('image/png')
}

function main() {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true })

  for (const size of SIZES) {
    const buffer = drawTrayIcon(size)
    const filepath = path.join(OUTPUT_DIR, `icon-${size}x${size}.png`)
    fs.writeFileSync(filepath, buffer)
    console.log(`✓ Generated: ${filepath} (${size}×${size})`)
  }

  // 同时生成默认 icon.png（24px 用于托盘）
  const defaultBuffer = drawTrayIcon(24)
  const defaultPath = path.join(OUTPUT_DIR, 'icon.png')
  fs.writeFileSync(defaultPath, defaultBuffer)
  console.log(`✓ Generated: ${defaultPath} (24×24 default)`)
}

main()
