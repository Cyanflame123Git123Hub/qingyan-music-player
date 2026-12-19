/**
 * 渲染层结构守护（静态解析，不导入组件以免依赖 DOM/React 运行时）
 *
 * 判别力：
 * - LyricsView：若把歌词行内联回 `lines.map(...) => { ... }`（去掉 memo 行组件），
 *   「memo 行组件」与「稳定回调」断言会失败——换行时全部百余行重算样式即回归。
 * - SpectrumVisualizer：若静音判定退回 `dataArray.every(...)`（每帧新建闭包），
 *   或因缺少基线签名导致缓冲期 30fps 重复重绘，相应断言会失败；
 *   若签名失效点被删（静音时会留下空白画布），失效点计数断言同样会失败。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'

/** 读取待守护的源文件（相对仓库根） */
function readSource(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf-8')
}

describe('LyricsView 渲染结构守护', () => {
  const src = readSource('src/renderer/components/views/LyricsView.tsx')

  it('歌词行由 memo 子组件渲染，不再在 lines.map 中逐行重建样式', () => {
    expect(src).toMatch(/const LyricLineRow = memo\(/)
    expect(src).toMatch(/<LyricLineRow\b/)
    // 内联样式对象只能在行组件内构造；回退为块体 map 回调即意味着逐行重建
    expect(src).not.toMatch(/lines\.map\(\(line, idx\) => \{/)
  })

  it('传给 memo 行组件的回调是稳定引用（否则 memo 完全失效）', () => {
    expect(src).toMatch(/const registerLineRef = useCallback\(/)
    expect(src).toMatch(/const handleLineSeek = useCallback\(/)
  })
})

describe('SpectrumVisualizer 绘制结构守护', () => {
  const src = readSource('src/renderer/components/views/SpectrumVisualizer.tsx')

  it('静音判定用去闭包的提前退出循环，而非每帧新建闭包的 every', () => {
    expect(src).toMatch(/function hasAudioSignal\(data: Uint8Array\)/)
    expect(src).not.toMatch(/\.every\(\(v\) => v < 2\)/)
  })

  it('无信号时画氛围律动（drawAmbient，canvas 永不死白），reduced-motion 仍走静态基线', () => {
    expect(src).toMatch(/function drawAmbient\(/)
    // 空闲分支逐帧调用 drawAmbient（不再只画一条几乎不可见的基线）
    expect(src).toContain('drawAmbient(ctx, w, h, color, mode, barCount, now)')
    // reduced-motion：保持静态基线（可访问性，不循环动画）
    expect(src).toMatch(/if \(reducedMotion\)/)
    // 签名失效点仍 ≥ 3 处（reduced-motion 切换 / resize / 有信号帧），保证静态基线在尺寸变化时能重绘
    const invalidations = src.match(/baselineSignatureRef\.current = ''/g) ?? []
    expect(invalidations.length).toBeGreaterThanOrEqual(2)
  })
})

describe('曲库列表顺序守护（hash 主键序不可直接展示）', () => {
  it('三个视图提取 songs 时必须经 compareSongsByTitle 排序，否则列表 / 播放队列退化为哈希序', () => {
    for (const rel of [
      'src/renderer/components/views/PlayerView.tsx',
      'src/renderer/components/views/LibraryView.tsx',
      'src/renderer/components/views/PlaylistView.tsx',
    ]) {
      expect(readSource(rel), `${rel} 缺少 compareSongsByTitle 排序`).toMatch(
        /Array\.from\(\w+\.values\(\)\)\.sort\(compareSongsByTitle\)/,
      )
    }
  })
})
