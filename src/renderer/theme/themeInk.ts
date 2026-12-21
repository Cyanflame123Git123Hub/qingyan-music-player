/**
 * themeInk - 主题感知的「中性墨色」（可视化引擎用）
 *
 * visualizerFx 引擎渲染在透明画布上（透出主题底色），其中性元素
 * （星星 / 粒子高光 / 火焰标题 / 雷达中心文字 / 时钟副标题）此前按深色背景
 * 硬编码为白/浅灰。切到亮色主题（浅底）后这些元素不可见。
 *
 * 本模块给出「随主题解析深浅」的中性墨色，让引擎在深/浅两套底色下都保持可读：
 * - 深色底 → 近白墨（#f3f1ff）
 * - 浅色底 → 近黑墨（#1c1830）
 *
 * system 主题解析口径与 index.html / App.tsx 一致（matchMedia prefers-color-scheme）。
 */

export type ResolvedTheme = 'dark' | 'light'

/** system → 跟随操作系统深浅；其余按字面量。无 matchMedia（SSR/受限环境）回落 dark。 */
export function resolveTheme(theme: string): ResolvedTheme {
  if (theme === 'light') return 'light'
  if (theme === 'dark') return 'dark'
  // system
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  return 'dark'
}

/** 该解析主题下的中性墨色（近白 / 近黑），与文字层级口径一致 */
export function themeInk(theme: string): string {
  return resolveTheme(theme) === 'light' ? '#1c1830' : '#f3f1ff'
}
