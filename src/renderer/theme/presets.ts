/**
 * 主题预设元数据
 *
 * 预设 = 暗色背景三元组（index.css [data-preset] 块）+ accent 强调色。
 * 选择预设时同步写入 accentColor 设置（App.tsx 内联 --accent 机制），
 * 因此此处只需声明 accent 色板与暗色背景参数，亮色主题复用默认背景。
 */

import type { ThemePreset } from '@/types'

export interface ThemePresetMeta {
  id: ThemePreset
  /** 展示名（中文） */
  name: string
  /** 预设 accent 色（选择预设时写入 accentColor） */
  accent: string
}

export const THEME_PRESETS: ThemePresetMeta[] = [
  { id: 'default', name: '紫夜空', accent: '#6c5ce7' },
  { id: 'midnight', name: '午夜蓝', accent: '#4f8cff' },
  { id: 'forest', name: '森林绿', accent: '#34c77b' },
  { id: 'sunset', name: '落日橙', accent: '#ff8a5c' },
]

/** accent 色板（设置页快捷选择，独立于预设） */
export const ACCENT_SWATCHES: string[] = [
  '#6c5ce7', '#4f8cff', '#34c77b', '#ff8a5c',
  '#e84393', '#f5b942', '#22b8cf', '#94a3b8',
]
