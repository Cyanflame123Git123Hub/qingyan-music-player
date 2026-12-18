/**
 * fontScale - 字体大小自定义常量（设置页 / App 全局应用 / 测试共用单一真源）
 *
 * 基准：--fs-md = 13px（正文）。全局缩放系数 --font-scale = baseFontSize / FONT_BASE，
 * index.css 中全部 --fs-* 令牌均乘以该系数，实现全站实时无刷新缩放。
 */

/** 正文基准字号（--fs-md 的设计值） */
export const FONT_BASE = 13
/** 最小基准字号 px */
export const FONT_MIN = 10
/** 最大基准字号 px */
export const FONT_MAX = 20
/** 步长按钮步进 px */
export const FONT_STEP = 2

/** 范围钳位（滑块/步进/持久化回读共用） */
export function clampFontSize(v: unknown): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : FONT_BASE
  return Math.max(FONT_MIN, Math.min(FONT_MAX, Math.round(n)))
}

/** 由基准字号换算全局缩放系数（保留 4 位小数避免 calc 精度噪声） */
export function fontScaleOf(baseFontSize: number): string {
  return (clampFontSize(baseFontSize) / FONT_BASE).toFixed(4)
}
