/**
 * layoutMode - 完整 / 极简 / 迷你三态布局的单一真源
 *
 * 主进程与渲染层共用：单个按钮单击按 LAYOUT_MODE_CYCLE 循环切换，
 * 右键菜单可一次直达任意态；窗口显隐由主进程 setWindowLayoutMode 统一编排。
 */
export type LayoutMode = 'full' | 'simple' | 'mini'

export const LAYOUT_MODE_CYCLE: readonly LayoutMode[] = ['full', 'simple', 'mini']

export const LAYOUT_MODE_LABELS: Readonly<Record<LayoutMode, string>> = {
  full: '完整版',
  simple: '极简版',
  mini: '迷你版',
}

export function isLayoutMode(value: unknown): value is LayoutMode {
  return value === 'full' || value === 'simple' || value === 'mini'
}

export function nextLayoutMode(current: LayoutMode): LayoutMode {
  const idx = LAYOUT_MODE_CYCLE.indexOf(current)
  return LAYOUT_MODE_CYCLE[(idx + 1) % LAYOUT_MODE_CYCLE.length]
}
