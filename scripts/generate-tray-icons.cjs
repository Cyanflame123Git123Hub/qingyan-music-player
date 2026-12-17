/**
 * 托盘图标生成脚本（canvas fallback）
 *
 * 使用 Canvas API 在 Node.js 环境下绘制托盘图标，
 * 输出 16/20/24/32/48/64px 的 PNG 文件。
 *
 * 造型与统一设计源保持一致（assets/tray/icon.svg 的小尺寸造型）：
 * 深色圆角底 + 渐变火焰（泪滴顶 + 半圆底）+ 实心音符符头。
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

const OUTPUT_DIR = path.join(__dirname, '../assets/tray')
const SIZES = [16, 20, 24, 32, 48, 64]

// 品牌色
const BRAND = {
  primary: '#7c6cf0',
  secondary: '#a29bfe',
  accent: '#fd79a8',
}

function drawTrayIcon(size) {
  const k = size / 24 // 以 24px 设计源等比缩放
  const canvas = createCanvas(size, size)
  const ctx = canvas.getContext('2d')

  // 圆角矩形深色底（与 logo-sm / tray SVG 同底）
  const r = 5 * k
  ctx.beginPath()
  ctx.moveTo(r, 0)
  ctx.arcTo(size, 0, size, size, r)
  ctx.arcTo(size, size, 0, size, r)
  ctx.arcTo(0, size, 0, 0, r)
  ctx.arcTo(0, 0, size, 0, r)
  ctx.closePath()
  ctx.fillStyle = '#08081a'
  ctx.fill()
  ctx.save()
  ctx.clip()

  // 火焰：泪滴顶 + 半圆底（24 设计坐标：M12 3 C8.5 7.5 7 10 7 13 A5 5 0 0 0 17 13 C17 10 15.5 7.5 12 3）
  ctx.beginPath()
  ctx.moveTo(12 * k, 3 * k)
  ctx.bezierCurveTo(8.5 * k, 7.5 * k, 7 * k, 10 * k, 7 * k, 13 * k)
  ctx.arc(12 * k, 13 * k, 5 * k, Math.PI, Math.PI * 2, false)
  ctx.bezierCurveTo(17 * k, 10 * k, 15.5 * k, 7.5 * k, 12 * k, 3 * k)
  ctx.closePath()
  const flameGrad = ctx.createLinearGradient(0, 0, size, size)
  flameGrad.addColorStop(0, BRAND.primary)
  flameGrad.addColorStop(0.55, BRAND.secondary)
  flameGrad.addColorStop(1, BRAND.accent)
  ctx.fillStyle = flameGrad
  ctx.fill()

  // 实心音符符头（与火焰右下弧相切）
  ctx.beginPath()
  ctx.arc(15.5 * k, 17 * k, 3 * k, 0, Math.PI * 2)
  const noteGrad = ctx.createLinearGradient(0, (14) * k, 0, (20) * k)
  noteGrad.addColorStop(0, BRAND.secondary)
  noteGrad.addColorStop(1, BRAND.primary)
  ctx.fillStyle = noteGrad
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
