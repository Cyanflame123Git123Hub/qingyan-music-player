/**
 * 可视化页与个性主题分区布局守护
 *
 * 判别力：
 * - 可视化画布加高；诊断入口头部按钮化并与「帮助」并列
 * - 「把可视化作为任意页面背景」「全屏沉浸模式」唯一归属「个性主题 → 显示设置」
 * - 字体大小归属「主题外观」，原「字体与显示」更名为「显示设置」
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'

const viz = readFileSync(
  resolve(process.cwd(), 'src/renderer/components/views/VisualizerView.tsx'),
  'utf-8',
)
const theme = readFileSync(
  resolve(process.cwd(), 'src/renderer/components/views/ThemeView.tsx'),
  'utf-8',
)

describe('可视化页布局与诊断入口', () => {
  it('加高预览画布，且不因下方内容被压缩', () => {
    expect(viz).toContain('height="clamp(260px, 48vh, 520px)"')
    expect(viz).toContain('flexShrink: 0')
  })

  it('诊断收进页头按钮弹窗，与帮助并列，页面主体不再常驻诊断块', () => {
    expect(viz).toContain('const [diagOpen, setDiagOpen] = useState(false)')
    expect(viz).toContain('aria-label="打开画布渲染层诊断"')
    expect(viz).toContain('<Icon name="Activity" size="xs" /> 诊断')
    expect(viz).toContain('<Icon name="LifeBuoy" size="xs" /> 帮助')
    expect(viz).toContain('function CanvasDiagnosticDialog(')
    expect(viz).toContain('role="dialog"')
    expect(viz).toContain('aria-label="画布渲染层诊断"')
    expect(viz).toContain('{diagOpen && <CanvasDiagnosticDialog')
    expect(viz).not.toContain('canvasDiagDismissed')
    expect(viz).not.toContain('scrollIntoView')
  })

  it('不再在可视化页承载背景与沉浸模式开关，仅保留引导文案', () => {
    expect(viz).not.toContain('checked={spectrumBg}')
    expect(viz).not.toContain('spectrumImmersiveEnabled')
    expect(viz).toContain('个性主题 → 显示设置')
  })
})

describe('个性主题分区（主题外观 / 显示设置 / 背景与动效）', () => {
  it('字体大小移入主题外观，原「字体与显示」更名为「显示设置」', () => {
    expect(theme).toContain('主题外观')
    expect(theme).toContain('字体大小（{FONT_MIN}–{FONT_MAX}px')
    expect(theme).toContain('显示设置')
    expect(theme).not.toContain('字体与显示')
    expect(theme.indexOf('主题外观')).toBeLessThan(theme.indexOf('字体大小（{FONT_MIN}–{FONT_MAX}px'))
  })

  it('显示设置唯一承载可视化背景与全屏沉浸模式，背景与动效不重复', () => {
    expect(theme).toContain('把可视化作为任意页面背景')
    expect(theme).toContain('全屏沉浸模式')
    expect(theme).toContain('setSpectrumImmersiveEnabled')
    expect(theme.match(/checked=\{spectrumBackgroundEnabled\}/g)?.length).toBe(1)
    expect(theme).not.toContain('频谱背景（将实时频谱作为任意页面半透明背景')
  })
})
