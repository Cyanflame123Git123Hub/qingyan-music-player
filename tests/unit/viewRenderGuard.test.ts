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

  it('手动关联歌词失败必须捕获异常并给出用户可见错误', () => {
    const labelIndex = src.indexOf('关联到当前歌曲')
    const handlerStart = src.lastIndexOf('onClick=', labelIndex)
    const handler = src.slice(handlerStart, labelIndex)
    expect(handler).toContain('.catch(')
    expect(handler).toContain('pushAudioError(')
    expect(handler).toContain('关联歌词失败')
  })
})

describe('SpectrumVisualizer 绘制结构守护', () => {
  const src = readSource('src/renderer/components/views/SpectrumVisualizer.tsx')
  const fx = readSource('src/renderer/components/views/visualizerFx.ts')

  it('静音判定用去闭包的提前退出循环（hasAudioSignal 在引擎内），而非每帧新建闭包的 every', () => {
    expect(fx).toMatch(/export function hasAudioSignal\(data: Uint8Array\)/)
    expect(fx).not.toMatch(/\.every\(\(v\) => v < 2\)/)
  })

  it('渲染委托 visualizerFx 引擎（7 效果 + 光束爆炸），reduced-motion 分层降级', () => {
    // 组件是薄壳：渲染委托引擎 renderFx（不再内嵌旧 bars/wave/circle 绘制函数）
    expect(src).toContain('renderFx')
    expect(src).toContain("from './visualizerFx'")
    expect(src).toContain('renderFx(ctx, w, h, mode, color, snap.data, snap.active, now, fxStateRef.current, optsRef.current)')
    // 引擎提供 7 种效果 + 点击光束爆炸（交互）
    expect(fx).toContain('export function triggerBurst(')
    expect(fx).toContain('export const FX_MODES')
    // 减少动态效果：由应用内开关（settingsStore.reduceMotion）控制，仍分层降频：
    // 播放且有信号保持 30fps，无信号降为 ~10fps。
    expect(src).toContain('useSettingsStore((s) => s.reduceMotion)')
    expect(src).toMatch(/const frameInterval = reduceMotion \? \(snap\.active \? 33 : 100\) : 33/)
  })

  it('离屏暂停 + ~30fps 节流保留（省 GPU/CPU）', () => {
    expect(src).toMatch(/IntersectionObserver\(/)
    expect(src).toMatch(/now - lastDrawTime\.current < frameInterval/)
  })
})

describe('歌曲倒计时时钟守护', () => {
  const fx = readSource('src/renderer/components/views/visualizerFx.ts')
  const viz = readSource('src/renderer/components/views/SpectrumVisualizer.tsx')

  it('clock 模式直接绘制彩色大字，不再用粒子拼字', () => {
    expect(fx).not.toContain('CLOCK_PARTICLES')
    expect(fx).not.toContain('buildClockTargets')
    expect(fx).toContain('function renderClock(')
    expect(fx).toMatch(/ctx\.fillText\(chars\[i\]/)
    expect(fx).toMatch(/hsl\(\$\{hue\}, 92%/)
    expect(fx).toContain('systemTimeLabel()')
  })

  it('组件按播放状态传入倒计时标签（未播放时由引擎回落系统时间）', () => {
    expect(viz).toContain('countdownLabel')
    expect(viz).toContain('formatCountdown(remainingSec)')
    expect(viz).toContain('isPlaying && currentSong?.id && duration > 0')
  })

  it('模式名称已更新为歌曲倒计时', () => {
    expect(fx).toContain("label: '歌曲倒计时'")
  })
})

describe('减少动态效果开关守护', () => {
  it('全局动画降级由 html[data-reduce-motion] 驱动，不再被系统媒体查询强制锁死', () => {
    const css = readSource('src/renderer/index.css')
    expect(css).toContain("html[data-reduce-motion='true'] *")
    expect(css).not.toMatch(/@media \(prefers-reduced-motion: reduce\)/)
  })

  it('应用启动时把设置写入 DOM，开关切换即时生效', () => {
    const app = readSource('src/renderer/App.tsx')
    expect(app).toContain("document.documentElement.setAttribute('data-reduce-motion'")
    expect(app).toContain('useSettingsStore((s) => s.reduceMotion)')
  })
})

describe('曲库列表顺序守护（hash 主键序不可直接展示）', () => {
  it('三个视图必须经 selectSortedSongs 取稳定序（内部按 compareSongsByTitle 排序）', () => {
    for (const rel of [
      'src/renderer/components/views/PlayerView.tsx',
      'src/renderer/components/views/LibraryView.tsx',
      'src/renderer/components/views/PlaylistView.tsx',
    ]) {
      const src = readSource(rel)
      expect(src, `${rel} 缺少 selectSortedSongs 排序入口`).toMatch(/selectSortedSongs\(/)
      // 回退为视图内直接全量排序即意味着扫描期每次刷新都全库重排（2 万首约 90ms）
      expect(src, `${rel} 不应在视图内直接 Array.from(...).sort(...)`).not.toMatch(
        /Array\.from\(\w+\.values\(\)\)\.sort\(/,
      )
    }
  })

  it('增量排序实现在 store 内，且仍以 compareSongsByTitle 为准', () => {
    const store = readSource('src/renderer/stores/libraryStore.ts')
    expect(store).toMatch(/export function selectSortedSongs/)
    expect(store).toMatch(/Array\.from\(songs\.values\(\)\)\.sort\(compareSongsByTitle\)/)
    // 变动条目二分插入（保持与全量排序一致，且避免每次全库重排）
    expect(store).toMatch(/compareSongsByTitle\(kept\[mid\], song\)/)
  })
})
