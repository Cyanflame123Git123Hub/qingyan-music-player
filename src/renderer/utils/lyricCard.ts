/**
 * lyricCard - 歌词金句分享卡片
 *
 * 把选中的歌词行 + 歌曲信息渲染成 PNG dataURL；纯 canvas 绘制，零第三方依赖。
 * 配色由调用方从主题/强调色传入，与当前外观一致。
 *
 * 支持常见社交分享比例（9:16 / 3:4 / 4:3 / 16:9 / 1:1），按画布短边等比缩放
 * 边距、字号与布局区间；横版自动切换为居中排版，长金句自动缩字号防溢出。
 * 可选 backgroundFx 复用可视化效果渲染一帧（animatedMs 可驱动动图卡逐帧），
 * 可选 coverAsBg 以歌曲封面作背景底图，两者可叠加为「封面底图 → 可视化 → 压暗蒙层/阅读带」三层。
 */

import { createFxState, renderFx, type FxMode, type FxState } from '@/components/views/visualizerFx'
import { resolveTheme } from '@/theme/themeInk'

/** 支持的卡片比例 */
export type LyricCardSizeId = '1:1' | '9:16' | '3:4' | '4:3' | '16:9'

export interface LyricCardDimension {
  label: string
  width: number
  height: number
}

export const LYRIC_CARD_SIZES: Record<LyricCardSizeId, LyricCardDimension> = {
  '1:1': { label: '1:1 方形', width: 1080, height: 1080 },
  '9:16': { label: '9:16 竖屏', width: 1080, height: 1920 },
  '3:4': { label: '3:4 竖版', width: 1080, height: 1440 },
  '4:3': { label: '4:3 横屏', width: 1440, height: 1080 },
  '16:9': { label: '16:9 宽屏', width: 1920, height: 1080 },
}

export const LYRIC_CARD_SIZE_IDS = Object.keys(LYRIC_CARD_SIZES) as LyricCardSizeId[]

export function getLyricCardDimensions(size?: string): LyricCardDimension {
  return LYRIC_CARD_SIZES[(size ?? '1:1') as LyricCardSizeId] ?? LYRIC_CARD_SIZES['1:1']
}

/** 卡片配色（按解析后的主题明暗取同款深/浅色板） */
export interface LyricCardColors {
  bgFrom: string
  bgTo: string
  textPrimary: string
  textSecondary: string
}

/**
 * 按主题给出的卡片背景与文本色（与深色/浅色外观口径一致）。
 * system 主题先解析为实际深浅，保证「跟随系统」下卡片不出现浅底白字。
 */
export function lyricCardColors(theme: string): LyricCardColors {
  if (resolveTheme(theme) === 'light') {
    return { bgFrom: '#f5f5fb', bgTo: '#e7e5f7', textPrimary: '#1c1830', textSecondary: '#6a6680' }
  }
  return { bgFrom: '#0f0e1a', bgTo: '#1b1830', textPrimary: '#f3f1ff', textSecondary: '#9a95b8' }
}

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
  /** 可选的可视化效果背景（用该效果渲染一帧作背景纹理）；缺省时用纯渐变背景 */
  backgroundFx?: FxMode
  /** 是否用歌曲封面作背景底图（需 env.coverImage 已预加载；无封面自动回落渐变） */
  coverAsBg?: boolean
  /** 可视化叠加在封面上的强度（0.15–1，默认 0.5）；仅封面+可视化同时启用时生效 */
  fxBlend?: number
  /** 卡片比例，默认 1:1 */
  size?: LyricCardSizeId
  /** 动图卡帧序号：>0 时推进可视化动画时间相位，静态卡保持默认 */
  animatedFrame?: number
}

/** 逐帧渲染环境（可选）：动图卡复用状态与降分辨率渲染 */
export interface LyricCardRenderEnv {
  /**
   * 复用的可视化状态。
   * 必须由调用方跨帧持有同一份——可视化引擎里的粒子/火焰/瀑布/星球等为有状态动画，
   * 每帧新建 state 会让它们每帧重置（表现为随机抖动或完全静止）。
   */
  fxState?: FxState
  /** 显式动画时间（ms）：逐帧渲染传单调递增时间，优先级高于 animatedFrame */
  animatedMs?: number
  /** 输出最大宽度（px）：预览 / 动图按此宽度输出，缺省按卡片原始尺寸 */
  maxWidth?: number
  /** 预加载完成的封面图片；同步逐帧渲染不能内部 new Image，必须由调用方持有并传入 */
  coverImage?: HTMLImageElement | null
}

/**
 * 封面「铺满裁切」绘制矩形（cover 语义，额外放大 4% 避免圆角/边缘露白）。
 * 返回源图目标绘制位置与尺寸，供 canvas.drawImage 使用。
 */
export function coverDrawRect(W: number, H: number, iw: number, ih: number) {
  const scale = Math.max(W / iw, H / ih) * 1.04
  const dw = iw * scale
  const dh = ih * scale
  return { dx: (W - dw) / 2, dy: (H - dh) / 2, dw, dh }
}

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

/** 十六进制色 → RGB 三元组 */
function hexToRgb(hex: string): [number, number, number] {
  const m = hex.replace('#', '')
  const full = m.length === 3 ? m.split('').map((c) => c + c).join('') : m
  const num = parseInt(full, 16)
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255]
}

/** WCAG 相对亮度（0–1）：用于判定卡片为浅色板还是深色板 */
function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/**
 * 绘制「文字阅读保护区」：用与卡片同色系的高不透明度蒙层托住文字区域，
 * 确保可视化背景（fxMode）出现高亮光束时，金句与底部信息仍满足对比度要求。
 * 浅色板用浅底、深色板用深底，不再对浅色主题叠加黑色半透明蒙层。
 */
function paintReadingBand(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  baseHex: string,
  radius: number,
  alpha: number,
): void {
  ctx.fillStyle = hexToRgba(baseHex, alpha)
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, radius)
  ctx.fill()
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

/** 按可用高度自动缩小字号，返回最终字体、行高与换行结果 */
function fitQuoteLines(
  ctx: CanvasRenderingContext2D,
  quoteLines: string[],
  maxWidth: number,
  maxHeight: number,
  baseFont: number,
) {
  const family = '"Microsoft YaHei", "PingFang SC", sans-serif'
  let fontSize = baseFont
  for (let attempt = 0; attempt < 7; attempt++) {
    const font = `400 ${Math.round(fontSize)}px ${family}`
    ctx.font = font
    const lines = quoteLines.join('\n').split('\n').flatMap((l) => (l ? wrapText(ctx, l, maxWidth, font) : ['']))
    const lineHeight = fontSize * 1.62
    if (lines.length * lineHeight <= maxHeight || fontSize <= baseFont * 0.5) {
      return { font, lineHeight, lines }
    }
    fontSize *= 0.86
  }
  return { font: `400 ${Math.round(baseFont * 0.5)}px ${family}`, lineHeight: baseFont * 0.81, lines: quoteLines }
}

/**
 * 在给定 2D 上下文上绘制整张卡片（尺寸任意，布局全部按 W/H 比例推导，
 * 因此可直接按低分辨率输出动图帧，无需 1080 画布 → PNG → 解码 → 缩放）。
 */
function paintLyricCard(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  opts: LyricCardOptions,
  env: LyricCardRenderEnv,
): void {
  const short = Math.min(W, H)
  const margin = Math.round(short * 0.077)
  const innerW = W - margin * 2
  const isWide = W > H

  // 主题明暗：用背景亮度判定，不依赖调用方传 theme 字段
  const isLight = relativeLuminance(opts.bgFrom) > 0.45
  const readBandColor = isLight ? opts.bgFrom : opts.bgTo
  // 动图时间相位（ms）：仅显式传入 animatedMs 时视为动图帧
  const animated = env.animatedMs !== undefined
  const phase = animated ? env.animatedMs! / 1000 : null
  // 三层背景：封面底图 → 透明可视化叠加 → 压暗蒙层 / 阅读带
  const coverImg = opts.coverAsBg && env.coverImage?.complete && env.coverImage.naturalWidth > 0
    ? env.coverImage
    : null
  const hasFx = Boolean(opts.backgroundFx)
  // 封面纹理比纯渐变更易抢文字，蒙层相应提高；无封面时保持原口径
  const scrimAlpha = coverImg ? (isLight ? 0.72 : 0.66) : (isLight ? 0.58 : 0.54)

  // ── 层 1：封面底图（无封面 / 未加载完成时回落主题渐变）──
  if (coverImg) {
    const { dx, dy, dw, dh } = coverDrawRect(W, H, coverImg.naturalWidth, coverImg.naturalHeight)
    ctx.drawImage(coverImg, dx, dy, dw, dh)
  } else {
    const bg = ctx.createLinearGradient(0, 0, W, H)
    bg.addColorStop(0, opts.bgFrom)
    bg.addColorStop(1, opts.bgTo)
    ctx.fillStyle = bg
    ctx.fillRect(0, 0, W, H)
  }

  // ── 层 2：可视化透明叠加（renderFx 只 clearRect 不填底色，可直接叠在封面上）──
  if (hasFx) {
    const fxCanvas = document.createElement('canvas')
    fxCanvas.width = W
    fxCanvas.height = H
    const fxCtx = fxCanvas.getContext('2d')
    if (fxCtx) {
      // 复用可视化效果渲染一帧（空闲律动帧）；逐帧渲染时复用调用方传入的 fxState
      const fxState = env.fxState ?? createFxState()
      const now = env.animatedMs ?? (1000 + (opts.animatedFrame ?? 0) * 90)
      renderFx(fxCtx, W, H, opts.backgroundFx!, opts.accent, new Uint8Array(0), false, now, fxState, {
        title: opts.title,
        ink: opts.textPrimary,
      })
      ctx.save()
      // 封面作底时按强度半透明叠加，避免特效盖住封面；纯渐变背景维持原全强度
      ctx.globalAlpha = coverImg ? Math.max(0.15, Math.min(1, opts.fxBlend ?? 0.5)) : 1
      ctx.drawImage(fxCanvas, 0, 0)
      ctx.restore()
    }
  }

  // ── 层 3：统一同色系压暗蒙层 + 动图呼吸光晕 ──
  if (hasFx || coverImg) {
    ctx.fillStyle = hexToRgba(readBandColor, scrimAlpha)
    ctx.fillRect(0, 0, W, H)
    // 动图卡叠加缓慢游走的强调色呼吸光晕：整体有节律，不再只有底层纹理在动
    if (phase !== null) {
      const gx = W * (0.5 + 0.32 * Math.cos(phase * 1.05))
      const gy = H * (0.36 + 0.2 * Math.sin(phase * 0.85))
      const glow = ctx.createRadialGradient(gx, gy, 0, gx, gy, short * 0.58)
      const glowAlpha = (isLight ? 0.08 : 0.14) + (isLight ? 0.04 : 0.07) * (0.5 + 0.5 * Math.sin(phase * 1.55))
      glow.addColorStop(0, hexToRgba(opts.accent, glowAlpha))
      glow.addColorStop(1, hexToRgba(opts.accent, 0))
      ctx.fillStyle = glow
      ctx.fillRect(0, 0, W, H)
    }
  } else {
    // 柔光压低透明度，避免高亮强调色（浅色主题下尤其明显）冲淡正文；
    // 动图卡让光晕中心缓慢游走并呼吸（纯渐变背景也有轻微生命感）
    const glowX = W * (0.15 + (phase !== null ? 0.06 * Math.sin(phase * 0.9) : 0))
    const glowY = H * (0.12 + (phase !== null ? 0.05 * Math.cos(phase * 0.7) : 0))
    const baseGlowAlpha = isLight ? 0.16 : 0.24
    const glowAlpha = phase !== null ? baseGlowAlpha * (0.82 + 0.18 * Math.sin(phase * 1.4)) : baseGlowAlpha
    const glow = ctx.createRadialGradient(glowX, glowY, 0, glowX, glowY, short * 0.75)
    glow.addColorStop(0, hexToRgba(opts.accent, glowAlpha))
    glow.addColorStop(1, hexToRgba(opts.bgFrom, 0))
    ctx.fillStyle = glow
    ctx.fillRect(0, 0, W, H)
  }

  const bandTop = Math.round(H * (isWide ? 0.20 : 0.24))
  const bandBottom = Math.round(H * 0.80)
  const bandHeight = bandBottom - bandTop

  // 文字阅读保护区：叠加半实色圆角托底，任何可视化效果/封面下都保证文字可读
  if (hasFx || coverImg) {
    const pad = Math.round(short * 0.035)
    paintReadingBand(
      ctx,
      margin - pad,
      bandTop - pad,
      innerW + pad * 2,
      bandHeight + pad * 2,
      readBandColor,
      Math.round(short * 0.036),
      coverImg ? (isLight ? 0.78 : 0.74) : (isLight ? 0.72 : 0.68),
    )
    paintReadingBand(
      ctx,
      margin - pad,
      H - Math.round(margin * 2.15),
      innerW + pad * 2,
      Math.round(margin * 1.7),
      readBandColor,
      Math.round(short * 0.028),
      coverImg ? (isLight ? 0.72 : 0.68) : (isLight ? 0.66 : 0.62),
    )
  }

  // ── 顶部：应用名（固定用 textPrimary，避免浅色强调色导致品牌字看不清）+ accent 短线 ──
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  const brandFont = Math.round(short * 0.031)
  ctx.fillStyle = opts.textPrimary
  ctx.font = `600 ${brandFont}px "Microsoft YaHei", "PingFang SC", sans-serif`
  const brandY = Math.round(margin + short * 0.018)
  ctx.fillText('青焰音乐日记', margin, brandY)
  ctx.fillStyle = opts.accent
  ctx.fillRect(margin, brandY + short * 0.024, short * 0.052, Math.max(4, short * 0.0055))

  // ── 中部：大引号 + 金句正文 ──
  const quoteFont = Math.round(short * (isWide ? 0.115 : 0.16))
  ctx.fillStyle = hexToRgba(opts.accent, 0.35)
  ctx.font = `700 ${quoteFont}px Georgia, "Times New Roman", serif`
  ctx.fillText('“', margin - short * 0.018, bandTop + quoteFont * 0.72)

  const textMaxW = isWide ? innerW * 0.84 : innerW
  const textX = isWide ? (W - textMaxW) / 2 : margin + short * 0.008
  const fitted = fitQuoteLines(ctx, opts.quoteLines, textMaxW, bandHeight - quoteFont * 0.2, short * 0.044)
  const totalH = fitted.lines.length * fitted.lineHeight
  let curY = bandTop + Math.max(0, (bandHeight - totalH) / 2)
  ctx.fillStyle = opts.textPrimary
  ctx.font = fitted.font
  ctx.textAlign = isWide ? 'center' : 'left'
  for (const l of fitted.lines) {
    if (l !== '') {
      ctx.fillText(l, isWide ? W / 2 : textX, curY + fitted.lineHeight * 0.82)
    }
    curY += l === '' ? fitted.lineHeight * 0.6 : fitted.lineHeight
  }

  // ── 底部：标题 — 艺术家 · 专辑 + 水印 ──
  ctx.textAlign = 'left'
  ctx.fillStyle = opts.textPrimary
  ctx.font = `600 ${Math.round(short * 0.037)}px "Microsoft YaHei", "PingFang SC", sans-serif`
  const subtitleY = H - Math.round(margin * 1.55)
  ctx.fillText(`${opts.title} — ${opts.artist}`, margin, subtitleY, innerW)

  ctx.fillStyle = opts.textSecondary
  ctx.font = `400 ${Math.round(short * 0.027)}px "Microsoft YaHei", "PingFang SC", sans-serif`
  const albumLine = opts.album && opts.album !== opts.title ? `专辑 · ${opts.album}` : '青焰音乐日记'
  ctx.fillText(albumLine, margin, subtitleY + Math.round(short * 0.044), innerW)

  ctx.textAlign = 'right'
  ctx.font = `400 ${Math.round(short * 0.022)}px "Microsoft YaHei", "PingFang SC", sans-serif`
  ctx.fillText('青焰音乐日记 · 聆听每一天', W - margin, H - Math.round(margin * 0.5), innerW)
}


/**
 * 渲染歌词金句卡片为 canvas。
 * 指定 env.maxWidth 时按该宽度等比输出（低分辨率输出内部先 2× 超采样再缩回，保证小字平滑）。
 * 无可用 canvas 上下文时返回 null。
 */
export function renderLyricCardCanvas(
  opts: LyricCardOptions,
  env: LyricCardRenderEnv = {},
): HTMLCanvasElement | null {
  const full = getLyricCardDimensions(opts.size)
  const outputScale = env.maxWidth ? Math.min(1, env.maxWidth / full.width) : 1
  // 低分辨率输出：先高分辨率绘制（至多 2×）再高质量缩回，避免小字号文字发虚
  const superScale = outputScale < 1 ? Math.min(2, 1 / outputScale) : 1
  const drawW = Math.max(1, Math.round(full.width * outputScale * superScale))
  const drawH = Math.max(1, Math.round(full.height * outputScale * superScale))

  const drawCanvas = document.createElement('canvas')
  drawCanvas.width = drawW
  drawCanvas.height = drawH
  const drawCtx = drawCanvas.getContext('2d')
  if (!drawCtx) return null
  paintLyricCard(drawCtx, drawW, drawH, opts, env)

  if (superScale === 1) return drawCanvas

  const outW = Math.max(1, Math.round(full.width * outputScale))
  const outH = Math.max(1, Math.round(full.height * outputScale))
  const out = document.createElement('canvas')
  out.width = outW
  out.height = outH
  const outCtx = out.getContext('2d')
  if (!outCtx) return null
  outCtx.imageSmoothingEnabled = true
  outCtx.imageSmoothingQuality = 'high'
  outCtx.drawImage(drawCanvas, 0, 0, outW, outH)
  return out
}

/**
 * 渲染歌词金句卡片为 PNG dataURL。
 * @returns 'data:image/png;base64,...'（供 card:save 保存或 <img> 预览）
 */
export function renderLyricCard(opts: LyricCardOptions, env: LyricCardRenderEnv = {}): string {
  const canvas = renderLyricCardCanvas(opts, env)
  return canvas ? canvas.toDataURL('image/png') : ''
}
