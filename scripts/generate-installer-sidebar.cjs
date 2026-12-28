/**
 * NSIS 安装向导侧栏位图生成（T20 安装页美化）
 *
 * NSIS MUI2 向导左侧竖条（MUI_WELCOMEFINISHPAGE_BITMAP）标准尺寸 164×314。
 * electron-builder 通过 nsis.installerSidebar / nsis.uninstallerSidebar 消费这份 BMP，
 * 让「安装 / 卸载」向导左侧不再是默认空白，而是带品牌视觉（青焰渐变 + 音符 + 竖排应用名）。
 *
 * 纯 node-canvas 实现（devDependency），生成 BMP 落盘到 .build-sidebar/（构建产物，不入库）。
 * 侧栏竖排应用名属于品牌层，写入隔离目录可避免 --app-name 自定义构建污染 assets/build/ 跟踪资源。
 * 与 scripts/generate-ico.cjs 同一设计源（BRAND 色板），保证安装器与图标视觉一致。
 *
 * 用法：node scripts/generate-installer-sidebar.cjs
 * 本脚本只产资源，不改 NSIS 行为；真正生效需在 electron-builder 构建时（build-resources
 * 目录自动拾取），故「安装向导左侧显示品牌侧栏」的最终呈现以真机安装验证为准。
 */

const fs = require('fs')
const path = require('path')
const { createCanvas } = require('canvas')

// node-canvas 3.x 的 toBuffer 不支持 image/bmp；从 RGBA 像素手动编码 24-bit BMP
// （BI_RGB，无压缩，行末补 0 对齐到 4 字节，自下而上存储——NSIS MUI 侧栏 BMP 标准格式）
function encodeBmp(width, height, rgba) {
  const rowBytes = Math.ceil((width * 3) / 4) * 4
  const pixelDataLen = rowBytes * height
  // BITMAPFILEHEADER(14) + BITMAPINFOHEADER(40) + 像素数据（24-bit 无需调色板）
  const fileSize = 54 + pixelDataLen
  const buf = Buffer.alloc(fileSize)

  // BITMAPFILEHEADER (14 bytes)
  // 注意：必须按 ASCII 写入 'BM'；writeUInt16LE(0x424d) 会写成 4D 42（'MB'），
  // GDI+/NSIS 均无法解析，导致安装向导品牌侧栏不生效。
  buf.write('BM', 0, 'ascii')
  buf.writeUInt32LE(fileSize, 2)
  buf.writeUInt16LE(0, 6)
  buf.writeUInt16LE(0, 8)
  buf.writeUInt32LE(54, 10) // pixel offset

  // BITMAPINFOHEADER (40 bytes)
  buf.writeUInt32LE(40, 14)
  buf.writeInt32LE(width, 18)
  buf.writeInt32LE(height, 22)
  buf.writeUInt16LE(1, 26)
  buf.writeUInt16LE(24, 28)
  buf.writeUInt32LE(0, 30)
  buf.writeUInt32LE(pixelDataLen, 34)
  buf.writeInt32LE(0, 38)
  buf.writeInt32LE(0, 42)
  buf.writeInt32LE(0, 46)
  buf.writeInt32LE(0, 50)

  // 像素数据（BMP 自下而上；BGR 序）
  let p = 54
  for (let y = height - 1; y >= 0; y--) {
    for (let x = 0; x < width; x++) {
      const src = (y * width + x) * 4
      buf[p++] = rgba[src + 2] // B
      buf[p++] = rgba[src + 1] // G
      buf[p++] = rgba[src + 0] // R
    }
    // 行补零对齐到 4 字节
    for (let i = 0; i < rowBytes - width * 3; i++) buf[p++] = 0
  }
  return buf
}

// 统一品牌色（与新主图标「发光青色单音符」同源）
const BRAND = {
  primary: [53, 239, 231], // 发光青色音符
  accent: [255, 177, 67], // 暖橙余烬
  bgTop: [10, 46, 55],
  bgBottom: [2, 14, 20],
  ink: [232, 255, 253],
  inkDim: [146, 198, 198],
}

const W = 164
const H = 314

// 构建期临时产物目录（.gitignore 忽略）：品牌自定义只改这里的副本，不碰仓库跟踪素材
const OUT_DIR = path.join(__dirname, '../.build-sidebar')

function drawSidebar(ctx, { uninst = false } = {}) {
  // 背景竖渐变（上深下更深，接近应用「动态背景」基调）
  const bg = ctx.createLinearGradient(0, 0, 0, H)
  bg.addColorStop(0, `rgb(${BRAND.bgTop.join(',')})`)
  bg.addColorStop(1, `rgb(${BRAND.bgBottom.join(',')})`)
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, W, H)

  // 左上强调光晕（品牌呼吸感）
  const glow = ctx.createRadialGradient(46, 64, 4, 46, 64, 150)
  const glowC = uninst ? BRAND.accent : BRAND.primary
  glow.addColorStop(0, `rgba(${glowC.join(',')},0.55)`)
  glow.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = glow
  ctx.fillRect(0, 0, W, H)

  // 发光青色单音符（与 logo.svg 造型语言一致：符干 + 符尾 + 符头 + 暖橙余烬）
  ctx.save()
  ctx.translate(W / 2, 96)
  const noteGrad = ctx.createLinearGradient(-22, -46, 28, 34)
  noteGrad.addColorStop(0, 'rgb(200,255,251)')
  noteGrad.addColorStop(0.32, 'rgb(47,242,231)')
  noteGrad.addColorStop(1, 'rgb(3,188,187)')
  // 符干
  ctx.strokeStyle = noteGrad
  ctx.lineWidth = 8
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.moveTo(6, 20)
  ctx.lineTo(6, -28)
  ctx.stroke()
  // 符尾（向右下舒展的厚弧）
  ctx.fillStyle = noteGrad
  ctx.beginPath()
  ctx.moveTo(6, -28)
  ctx.bezierCurveTo(16, -25, 26, -18, 32, -10)
  ctx.bezierCurveTo(34, -8, 34, -5, 34, -2)
  ctx.lineTo(34, 3)
  ctx.bezierCurveTo(34, 5, 32, 6, 30, 5)
  ctx.bezierCurveTo(24, 1, 17, -1, 10, -2)
  ctx.closePath()
  ctx.fill()
  // 符头
  ctx.beginPath()
  ctx.arc(-7, 20, 16, 0, Math.PI * 2)
  ctx.fill()
  // 暖橙余烬（符头内部左下）
  const ember = ctx.createRadialGradient(-12, 24, 0, -12, 24, 12)
  ember.addColorStop(0, 'rgba(255,177,67,0.9)')
  ember.addColorStop(0.6, 'rgba(255,138,42,0.3)')
  ember.addColorStop(1, 'rgba(255,138,42,0)')
  ctx.fillStyle = ember
  ctx.beginPath()
  ctx.arc(-7, 20, 16, 0, Math.PI * 2)
  ctx.fill()
  // 暖橙火星点缀
  ctx.fillStyle = 'rgba(255,177,67,0.75)'
  for (const [sx, sy, sr] of [[-30, 6, 2.2], [-26, 30, 1.8], [26, 22, 2]]) {
    ctx.beginPath()
    ctx.arc(sx, sy, sr, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()

  // 竖排应用名（卸载态改「卸载」提示；安装态跟随安装前 --app-name）
  ctx.fillStyle = uninst ? `rgba(${BRAND.accent.join(',')},0.9)` : `rgba(${BRAND.inkDim.join(',')},0.95)`
  const label = uninst ? '卸载' : (process.env.QY_APP_NAME || '').trim() || '青焰音乐日记'
  const chars = [...label]
  const fontPx = chars.length > 8 ? 12 : 15
  ctx.font = `600 ${fontPx}px "Microsoft YaHei","PingFang SC",sans-serif`
  ctx.textAlign = 'center'
  // 逐字竖排在音符下方与底部标语之间垂直居中：
  // 首字与符头保持安全间距，短名称（如「卸载」两字）也不会挤在顶部
  const startX = W / 2
  const areaTop = 156
  const areaBottom = H - 42
  const step = chars.length > 1 ? Math.min(22, (areaBottom - areaTop) / (chars.length - 1)) : 0
  const blockHeight = step * Math.max(0, chars.length - 1)
  const startY = Math.round(areaTop + (areaBottom - areaTop - blockHeight) / 2)
  let ly = startY
  for (const ch of chars) {
    ctx.fillText(ch, startX, ly)
    ly += step
  }

  // 底部版本/标语
  ctx.fillStyle = `rgba(${BRAND.inkDim.join(',')},0.7)`
  ctx.font = '400 11px "Microsoft YaHei","PingFang SC",sans-serif'
  ctx.fillText(uninst ? '移除应用' : '聆听每一天', W / 2, H - 22)
}

/** 构建期自检：文件头必须为 'BM'，尺寸/位深符合 NSIS MUI 侧栏要求，避免坏位图静默进包 */
function assertBmp(buf, name) {
  const magic = buf.subarray(0, 2).toString('ascii')
  const w = buf.readInt32LE(18)
  const h = buf.readInt32LE(22)
  const bpp = buf.readUInt16LE(28)
  if (magic !== 'BM' || w !== W || h !== H || bpp !== 24) {
    throw new Error(`${name} 自检失败：magic=${JSON.stringify(magic)} size=${w}x${h} bpp=${bpp}`)
  }
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const targets = [
    { file: 'installerSidebar.bmp', uninst: false, label: '安装向导侧栏' },
    { file: 'uninstallerSidebar.bmp', uninst: true, label: '卸载向导侧栏' },
  ]
  for (const t of targets) {
    const canvas = createCanvas(W, H)
    const ctx = canvas.getContext('2d')
    drawSidebar(ctx, { uninst: t.uninst })
    const { data } = ctx.getImageData(0, 0, W, H)
    const bmp = encodeBmp(W, H, data)
    const out = path.join(OUT_DIR, t.file)
    fs.writeFileSync(out, bmp)
    assertBmp(fs.readFileSync(out), t.file)
    console.log(`✓ ${t.label} → ${path.relative(path.join(__dirname, '..'), out)} (${(bmp.length / 1024).toFixed(1)} KB, ${W}×${H} 24-bit BMP，自检通过)`)
  }
}

try {
  main()
} catch (e) {
  // canvas 原生不可用时跳过（与 generate-ico 的降级口径一致），不影响构建
  console.warn(`⚠ installer sidebar generation skipped (${e.message})`)
  process.exit(0)
}
