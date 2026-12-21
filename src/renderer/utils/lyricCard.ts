/**
 * lyricCard - 歌词金句分享卡片（T25）
 *
 * 把选中的歌词行 + 歌曲信息渲染成一张 1080×1080 的分享卡片（PNG dataURL）。
 * 纯 canvas 绘制，零第三方依赖；配色由调用方（LyricsView）从主题/强调色传入，
 * 让卡片与当前外观保持一致。
 *
 * T12 扩展：可选 backgroundFx —— 用当前选中的可视化效果渲染一帧（空闲律动帧）作为卡片
 * 背景纹理，再叠加暗色 scrim 保证金句可读。
 *
 * 卡片布局（1080 方图，84px 安全边距）：
 *   顶部：应用名「青焰音乐日记」+ accent 短线
 *   中部：大引号 + 金句正文（自动换行，居中排布）
 *   底部：标题 — 艺术家 · 专辑 + 应用水印
 */

import { createFxState, renderFx, type FxMode } from '@/components/views/visualizerFx'

export interface LyricCardOptions {
  /** 已挑选的金句行（不含时间戳，每行一句） */
  quoteLines: string[]
  title: string
  artist: string
  album?: string
  /** 强调色（十六进制，如 #6c5ce7） */
  accent: string
  /** 背景渐变起止色（十六进制） */
  bgFrom: string
  bgTo: string
  /** 主 / 次文本色（十六进制） */
  textPrimary: string
  textSecondary: string
  /** T12：可选的可视化效果背景（用该效果渲染一帧作背景纹理）；缺省时用纯渐变背景 */
  backgroundFx?: FxMode
}

const SIZE = 1080
const MARGIN = 84

/** 十六进制色 → rgba 字符串（alpha 0-1） */
function hexToRgba(hex: string, alpha: number): string {
  const m = hex.replace('#', '')
  const full = m.length === 3 ? m.split('').map((c) => c + c).join('') : m
  const num = parseInt(full, 16)
  const r = (num >> 16) & 255
  const g = (num >> 8) & 255
  const b = num & 255
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

/** 把一段文本按 canvas 宽度换行，返回行数组 */
function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, font: string): string[] {
  ctx.font = font
  const out: string[] = []
  let line = ''
  for (const ch of text) {
    const test = line + ch
    if (ctx.measureText(test).width > maxWidth && line !== '') {
      out.push(line)
      line = ch
    } else {
      line = test
    }
  }
  if (line !== '') out.push(line)
  return out
}

/** 从全部歌词行里启发式挑选「金句」：非空、长度适中、去重，取前 maxN 行 */
export function pickQuoteLines(lines: Array<{ text: string }>, maxN = 4): number[] {
  const picked: number[] = []
  const seen = new Set<string>()
  for (let i = 0; i < lines.length && picked.length < maxN; i++) {
    const t = lines[i].text.trim()
    // 金句特征：正文长度 4–40 字，排除过短（标点/语气词）与过长（整段念白）
    if (t.length < 4 || t.length > 40) continue
    if (seen.has(t)) continue
    seen.add(t)
    picked.push(i)
  }
  // 全被长度过滤掉时，退化为取前 maxN 行非空行（保证有内容可生成）
  if (picked.length === 0) {
    const nonEmpty: number[] = []
    for (let i = 0; i < lines.length && nonEmpty.length < maxN; i++) {
      if (lines[i].text.trim()) nonEmpty.push(i)
    }
    return nonEmpty
  }
  return picked
}

/**
 * 渲染歌词金句卡片为 PNG dataURL。
 * @returns 'data:image/png;base64,...'（供 saveLyricCard 保存或 <img> 预览）
 */
export function renderLyricCard(opts: LyricCardOptions): string {
  const canvas = document.createElement('canvas')
  canvas.width = SIZE
  canvas.height = SIZE
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''

  // ── 背景 ──
  if (opts.backgroundFx) {
    // T12：用当前可视化效果渲染一帧（空闲律动帧）作为背景纹理，再叠加暗色 scrim 保证文字可读
    const fxCanvas = document.createElement('canvas')
    fxCanvas.width = SIZE
    fxCanvas.height = SIZE
    const fxCtx = fxCanvas.getContext('2d')
    if (fxCtx) {
      const fxState = createFxState()
      // now=1000（t=1s）让 sin(t) 非零，纹理更“活”；data 空 + active=false → 空闲律动
      renderFx(fxCtx, SIZE, SIZE, opts.backgroundFx, opts.accent, new Uint8Array(0), false, 1000, fxState, { title: opts.title })
      ctx.drawImage(fxCanvas, 0, 0)
      const scrim = ctx.createLinearGradient(0, 0, 0, SIZE)
      scrim.addColorStop(0, hexToRgba(opts.bgTo, 0.78))
      scrim.addColorStop(0.45, 'rgba(0, 0, 0, 0.42)')
      scrim.addColorStop(1, hexToRgba(opts.bgTo, 0.78))
      ctx.fillStyle = scrim
      ctx.fillRect(0, 0, SIZE, SIZE)
    } else {
      // 极端情况：fxCtx 不可用时回落纯渐变
      const bg = ctx.createLinearGradient(0, 0, SIZE, SIZE)
      bg.addColorStop(0, opts.bgFrom)
      bg.addColorStop(1, opts.bgTo)
      ctx.fillStyle = bg
      ctx.fillRect(0, 0, SIZE, SIZE)
    }
  } else {
    // 纯渐变背景 + accent 光晕
    const bg = ctx.createLinearGradient(0, 0, SIZE, SIZE)
    bg.addColorStop(0, opts.bgFrom)
    bg.addColorStop(1, opts.bgTo)
    ctx.fillStyle = bg
    ctx.fillRect(0, 0, SIZE, SIZE)

    const glow = ctx.createRadialGradient(SIZE * 0.15, SIZE * 0.12, 0, SIZE * 0.15, SIZE * 0.12, SIZE * 0.75)
    glow.addColorStop(0, hexToRgba(opts.accent, 0.4))
    glow.addColorStop(1, 'rgba(0, 0, 0, 0)')
    ctx.fillStyle = glow
    ctx.fillRect(0, 0, SIZE, SIZE)
  }

  // ── 顶部：应用名 + accent 短线 ──
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = opts.accent
  ctx.font = '600 34px "Microsoft YaHei", "PingFang SC", sans-serif'
  ctx.fillText('青焰音乐日记', MARGIN, 96)
  ctx.fillRect(MARGIN, 122, 56, 6)

  // ── 中部：大引号 + 金句正文 ──
  ctx.fillStyle = hexToRgba(opts.accent, 0.45)
  ctx.font = '700 180px Georgia, "Times New Roman", serif'
  ctx.fillText('“', MARGIN - 20, 330)

  // 正文：把多行金句合排，按可用宽度换行，垂直居中于 360–820 区间
  const innerW = SIZE - MARGIN * 2
  const bodyFont = '400 46px "Microsoft YaHei", "PingFang SC", sans-serif'
  const joined = opts.quoteLines.join('\n')
  ctx.font = bodyFont
  const rawLines = joined.split('\n')
  const wrapped: string[][] = rawLines.map((l) =>
    l ? wrapText(ctx, l, innerW, bodyFont) : [''],
  )
  const allLines: string[] = wrapped.flat()
  const lineHeight = 78
  const totalH = allLines.length * lineHeight
  const bandTop = 380
  const bandBottom = 820
  let startY = Math.max(bandTop, Math.min(
    bandTop + ((bandBottom - bandTop) - totalH) / 2,
    bandBottom - totalH,
  ))
  ctx.fillStyle = opts.textPrimary
  ctx.font = bodyFont
  ctx.textAlign = 'left'
  allLines.forEach((l) => {
    // 空行（换句间隔）跳过绘制但占位
    if (l === '') {
      startY += lineHeight * 0.6
      return
    }
    ctx.fillText(l, MARGIN + 8, startY + lineHeight)
    startY += lineHeight
  })

  // ── 底部：标题 — 艺术家 · 专辑 ──
  ctx.textAlign = 'left'
  ctx.fillStyle = opts.textPrimary
  ctx.font = '600 40px "Microsoft YaHei", "PingFang SC", sans-serif'
  const subtitle = `${opts.title} — ${opts.artist}`
  ctx.fillText(subtitle, MARGIN, 930, innerW)

  ctx.fillStyle = opts.textSecondary
  ctx.font = '400 30px "Microsoft YaHei", "PingFang SC", sans-serif'
  const albumLine = opts.album && opts.album !== opts.title ? `专辑 · ${opts.album}` : '青焰音乐日记'
  ctx.fillText(albumLine, MARGIN, 978, innerW)

  // ── 底部水印（右下角小字）──
  ctx.textAlign = 'right'
  ctx.fillStyle = opts.textSecondary
  ctx.font = '400 24px "Microsoft YaHei", "PingFang SC", sans-serif'
  ctx.fillText('青焰音乐日记 · 聆听每一天', SIZE - MARGIN, 1040, innerW)

  return canvas.toDataURL('image/png')
}
