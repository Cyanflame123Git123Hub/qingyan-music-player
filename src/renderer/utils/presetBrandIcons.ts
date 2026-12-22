/**
 * presetBrandIcons - 系统内置推荐品牌图标
 *
 * 提供 🎵 ♬ ♪ ▷ ▶ ❤️ 等常用音乐符号，点击即在本地 canvas 渲染为 PNG dataURL，
 * 经 branding:set 的 iconDataUrl 通道交给主进程走与用户上传完全一致的
 * PNG→多尺寸 ICO + 24×24 托盘 PNG 转码链路，不新增额外持久化文件。
 */

export interface PresetBrandIcon {
  id: string
  emoji: string
  label: string
  bgFrom: string
  bgTo: string
}

export const PRESET_BRAND_ICONS: PresetBrandIcon[] = [
  { id: 'note', emoji: '🎵', label: '音符', bgFrom: '#7c6cf0', bgTo: '#fd79a8' },
  { id: 'beamed', emoji: '♬', label: '双音符', bgFrom: '#4b6cb7', bgTo: '#182848' },
  { id: 'single', emoji: '♪', label: '单音符', bgFrom: '#8e2de2', bgTo: '#4a00e0' },
  { id: 'play-outline', emoji: '▷', label: '播放', bgFrom: '#11998e', bgTo: '#38ef7d' },
  { id: 'play', emoji: '▶', label: '实心播放', bgFrom: '#f12711', bgTo: '#f5af19' },
  { id: 'heart', emoji: '❤️', label: '喜欢', bgFrom: '#ff416c', bgTo: '#ff4b2b' },
  { id: 'headphones', emoji: '🎧', label: '耳机', bgFrom: '#232526', bgTo: '#6c5ce7' },
  { id: 'vinyl', emoji: '💿', label: '唱片', bgFrom: '#141e30', bgTo: '#243b55' },
]

/** 按预设绘制圆角渐变底 + 符号，输出 256×256 PNG dataURL */
export function renderPresetIconDataUrl(preset: PresetBrandIcon, size = 256): string {
  if (typeof document === 'undefined') return ''
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''

  const bg = ctx.createLinearGradient(0, 0, size, size)
  bg.addColorStop(0, preset.bgFrom)
  bg.addColorStop(1, preset.bgTo)
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, size, size)

  // 轻微高光，提升小尺寸辨识度
  const glow = ctx.createRadialGradient(size * 0.25, size * 0.2, 0, size * 0.25, size * 0.2, size * 0.7)
  glow.addColorStop(0, 'rgba(255,255,255,0.28)')
  glow.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = glow
  ctx.fillRect(0, 0, size, size)

  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = `600 ${Math.round(size * 0.56)}px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", "Microsoft YaHei", sans-serif`
  ctx.fillStyle = '#ffffff'
  ctx.fillText(preset.emoji, size / 2, size / 2 + size * 0.03)
  return canvas.toDataURL('image/png')
}
