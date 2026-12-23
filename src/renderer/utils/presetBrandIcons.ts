/**
 * presetBrandIcons - 系统内置推荐品牌图标
 *
 * 两套来源共用同一条 branding:set 通道（PNG dataURL → 多尺寸 ICO + 24×24 托盘 PNG）：
 * 1. 图片型推荐图标：assets/preset-icons 的 256×256 双音符系列（Vite 打包为静态资源 URL），
 *    加载后按目标尺寸重绘再导出，保证与默认主图标同一青焰视觉语言。
 * 2. 经典 emoji 预设：沿用 canvas 绘制圆角渐变底 + 符号，兼容既有 presetId。
 */

export interface PresetBrandIcon {
  id: string
  label: string
  /** 图片型推荐图标 URL（提供时优先于 emoji 绘制） */
  imageUrl?: string
  /** 经典 emoji 预设 */
  emoji?: string
  bgFrom?: string
  bgTo?: string
}

// Vite 静态资源：new URL 内必须是字面量路径，打包时会改写为相对 base 的产物地址
const DUO_AMBER_URL = new URL('../assets/preset-icons/duo-flame-amber.png', import.meta.url).href
const DUO_CYAN_URL = new URL('../assets/preset-icons/duo-flame-cyan.png', import.meta.url).href
const DUO_RING_URL = new URL('../assets/preset-icons/duo-flame-ring.png', import.meta.url).href

export const PRESET_BRAND_ICONS: PresetBrandIcon[] = [
  { id: 'duo-flame-amber', label: '双音符·橙焰', imageUrl: DUO_AMBER_URL },
  { id: 'duo-flame-cyan', label: '双音符·青焰', imageUrl: DUO_CYAN_URL },
  { id: 'duo-flame-ring', label: '双音符·流光', imageUrl: DUO_RING_URL },
  { id: 'note', emoji: '🎵', label: '音符', bgFrom: '#7c6cf0', bgTo: '#fd79a8' },
  { id: 'beamed', emoji: '♬', label: '双音符', bgFrom: '#4b6cb7', bgTo: '#182848' },
  { id: 'single', emoji: '♪', label: '单音符', bgFrom: '#8e2de2', bgTo: '#4a00e0' },
  { id: 'play-outline', emoji: '▷', label: '播放', bgFrom: '#11998e', bgTo: '#38ef7d' },
  { id: 'play', emoji: '▶', label: '实心播放', bgFrom: '#f12711', bgTo: '#f5af19' },
  { id: 'heart', emoji: '❤️', label: '喜欢', bgFrom: '#ff416c', bgTo: '#ff4b2b' },
  { id: 'headphones', emoji: '🎧', label: '耳机', bgFrom: '#232526', bgTo: '#6c5ce7' },
  { id: 'vinyl', emoji: '💿', label: '唱片', bgFrom: '#141e30', bgTo: '#243b55' },
]

/** 加载图片型预设资源（失败时由调用方提示并保持原品牌不变） */
function loadPresetImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error(`preset icon load failed: ${src}`))
    img.src = src
  })
}

/** 将推荐图标渲染为 256×256 PNG dataURL（emoji 预设走 canvas 绘制，图片预设按目标尺寸重采样） */
export async function renderPresetIconDataUrl(preset: PresetBrandIcon, size = 256): Promise<string> {
  if (typeof document === 'undefined') return ''
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''

  if (preset.imageUrl) {
    const img = await loadPresetImage(preset.imageUrl)
    ctx.drawImage(img, 0, 0, size, size)
    return canvas.toDataURL('image/png')
  }

  const bgFrom = preset.bgFrom ?? '#7c6cf0'
  const bgTo = preset.bgTo ?? '#fd79a8'
  const bg = ctx.createLinearGradient(0, 0, size, size)
  bg.addColorStop(0, bgFrom)
  bg.addColorStop(1, bgTo)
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
  ctx.fillText(preset.emoji ?? '♪', size / 2, size / 2 + size * 0.03)
  return canvas.toDataURL('image/png')
}
