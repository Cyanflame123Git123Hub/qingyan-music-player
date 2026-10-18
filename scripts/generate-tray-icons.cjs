/**
 * 托盘图标生成脚本
 *
 * 使用 Canvas API 在 Node.js 环境下绘制托盘图标，
 * 输出 16/20/24/32/48/64px 的 PNG 文件。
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
  const canvas = createCanvas(size, size)
  const ctx = canvas.getContext('2d')

  // 圆角矩形背景
  const radius = size * 0.2
  const padding = size * 0.12
  const w = size - padding * 2
  const h = size - padding * 2

  ctx.beginPath()
  ctx.moveTo(padding + radius, padding)
  ctx.lineTo(padding + w - radius, padding)
  ctx.quadraticCurveTo(padding + w, padding, padding + w, padding + radius)
  ctx.lineTo(padding + w, padding + h - radius)
  ctx.quadraticCurveTo(padding + w, padding + h, padding + w - radius, padding + h)
  ctx.lineTo(padding + radius, padding + h)
  ctx.quadraticCurveTo(padding, padding + h, padding, padding + h - radius)
  ctx.lineTo(padding, padding + radius)
  ctx.quadraticCurveTo(padding, padding, padding + radius, padding)
  ctx.closePath()

  // 渐变填充
  const grad = ctx.createLinearGradient(padding, padding, padding + w, padding + h)
  grad.addColorStop(0, BRAND.primary)
  grad.addColorStop(0.6, BRAND.secondary)
  grad.addColorStop(1, BRAND.accent)
  ctx.fillStyle = grad
  ctx.fill()

  // 音符符号（简化版）
  const fontSize = size * 0.5
  ctx.fillStyle = '#ffffff'
  ctx.font = `bold ${fontSize}px serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('♪', size / 2, size / 2 + size * 0.02)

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
