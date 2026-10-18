/**
 * 虚拟滚动工具（纯函数，供 LibraryView / PlaylistView 共享）。
 *
 * 不变式：topPad + (end - start) * rowHeight + bottomPad === total * rowHeight，
 * 保证滚动条长度与真实内容一致；start=0 时 topPad=0，end=total 时 bottomPad=0。
 */

/** 虚拟滚动固定行高（px）。必须约束在 <tr> 上：td 上的 height 会把 padding 叠加成更高值 */
export const ROW_HEIGHT = 45
/** 可视区上下额外渲染的行数，抵消快速滚动时的空白 */
export const OVERSCAN = 6

export function computeVirtualWindow(
  scrollTop: number,
  viewportHeight: number,
  total: number,
  rowHeight: number = ROW_HEIGHT,
  overscan: number = OVERSCAN
): { start: number; end: number; topPad: number; bottomPad: number } {
  const visibleCount = Math.ceil(viewportHeight / rowHeight) + 1
  const maxFirstVisible = Math.max(0, total - visibleCount)
  const firstVisible = Math.min(Math.max(0, Math.floor(scrollTop / rowHeight)), maxFirstVisible)
  const start = Math.max(0, firstVisible - overscan)
  const end = Math.min(total, start + visibleCount + overscan * 2)
  return {
    start,
    end,
    topPad: start * rowHeight,
    bottomPad: Math.max(0, (total - end) * rowHeight),
  }
}
