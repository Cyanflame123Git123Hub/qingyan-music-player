/**
 * 透明窗判定（R22 抗锯齿单一真源）
 *
 * 仅当窗口背后存在动态背景（封面模糊 / 频谱）且不在极简模式时，
 * 主内容区才透明；此时启用灰度抗锯齿避免中文小字发灰，
 * 其余场景保留 Windows ClearType 子像素渲染。
 */
export function isTransparentWindow(
  simpleMode: boolean,
  dynamicBg: boolean,
  spectrumBg: boolean,
): boolean {
  return !simpleMode && (dynamicBg || spectrumBg)
}
