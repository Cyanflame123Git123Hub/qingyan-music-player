/**
 * popoverPosition - 锚定浮层的视口定位纯函数
 *
 * 用于挂载到 body（position: fixed）的下拉/菜单浮层：
 * - 水平：默认右边缘对齐锚点（适合头部右侧按钮的下拉），并夹紧在视口内
 * - 垂直：默认向下展开；下方空间不足且上方更宽裕时向上翻折；最终夹紧不越界
 */

export interface AnchorRect {
  left: number
  right: number
  top: number
  bottom: number
}

export interface FloatingSize {
  width: number
  height: number
}

export interface ViewportSize {
  width: number
  height: number
}

export interface AnchoredPosition {
  left: number
  top: number
  /** bottom = 向下展开（浮层在锚点下方）；top = 向上翻折（浮层在锚点上方） */
  placement: 'bottom' | 'top'
}

export interface AnchoredOptions {
  /** 浮层与锚点的间距，默认 6 */
  gap?: number
  /** 浮层与视口边缘的最小留白，默认 8 */
  margin?: number
}

export function computeAnchoredPosition(
  anchor: AnchorRect,
  floating: FloatingSize,
  viewport: ViewportSize,
  options: AnchoredOptions = {},
): AnchoredPosition {
  const gap = options.gap ?? 6
  const margin = options.margin ?? 8

  // 水平：右对齐锚点右边缘，夹紧到 [margin, viewport.width - width - margin]
  const maxLeft = Math.max(margin, viewport.width - floating.width - margin)
  const left = Math.min(Math.max(margin, anchor.right - floating.width), maxLeft)

  // 垂直：向下优先；下方放不下且上方更宽裕时向上翻折
  const spaceBelow = viewport.height - anchor.bottom - gap - margin
  const spaceAbove = anchor.top - gap - margin
  let placement: 'bottom' | 'top' = 'bottom'
  let top = anchor.bottom + gap
  if (floating.height > spaceBelow && spaceAbove > spaceBelow) {
    placement = 'top'
    top = anchor.top - gap - floating.height
  }

  // 最终夹紧：浮层高于视口时贴顶（不产生负坐标 / 越界）
  const maxTop = Math.max(margin, viewport.height - floating.height - margin)
  top = Math.min(Math.max(margin, top), maxTop)

  return { left, top, placement }
}
