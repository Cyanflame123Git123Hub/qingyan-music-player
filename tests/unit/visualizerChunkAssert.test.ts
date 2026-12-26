/**
 * 构建期可视化 chunk 断言守护
 *
 * 入口 chunk 在 Vite 产物中带 assets/ 前缀（assets/app-<hash>.js），
 * 断言必须实际执行：缺失可视化渲染链或未被入口引用时要报错。
 */
import { describe, it, expect, vi } from 'vitest'
import { assertVisualizerChunk, isRendererEntryFile, type BundleChunkLike } from '../../scripts/visualizerChunkAssert'

function chunk(fileName: string, overrides: Partial<BundleChunkLike> = {}): BundleChunkLike {
  return { type: 'chunk', fileName, code: '', imports: [], dynamicImports: [], ...overrides }
}

describe('assert-visualizer-chunk', () => {
  it('识别带 assets/ 前缀的渲染入口，排除 main/preload 入口', () => {
    expect(isRendererEntryFile('assets/app-1yuIdMRG.js')).toBe(true)
    expect(isRendererEntryFile('app.js')).toBe(true)
    expect(isRendererEntryFile('assets/index-CM28BmYU.js')).toBe(false)
    expect(isRendererEntryFile('index.cjs')).toBe(false)
    expect(isRendererEntryFile('preload.cjs')).toBe(false)
  })

  it('渲染入口存在但缺少可视化渲染链时报错', () => {
    const onError = vi.fn()
    assertVisualizerChunk({
      'assets/app-abc.js': chunk('assets/app-abc.js', { isEntry: true }),
    }, onError)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0][0]).toContain('缺失可视化渲染链')
  })

  it('可视化 chunk 未被入口引用时报错，被引用时通过', () => {
    const visualizer = chunk('assets/index-viz.js', { code: 'renderFx createFxState hasAudioSignal' })
    const unreferenced = vi.fn()
    assertVisualizerChunk({
      'assets/app-abc.js': chunk('assets/app-abc.js', { isEntry: true }),
      'assets/index-viz.js': visualizer,
    }, unreferenced)
    expect(unreferenced).toHaveBeenCalledTimes(1)
    expect(unreferenced.mock.calls[0][0]).toContain('未被入口引用')

    const referenced = vi.fn()
    assertVisualizerChunk({
      'assets/app-abc.js': chunk('assets/app-abc.js', { isEntry: true, imports: [visualizer.fileName] }),
      'assets/index-viz.js': visualizer,
    }, referenced)
    expect(referenced).not.toHaveBeenCalled()
  })

  it('main/preload 子构建（无 app-*.js 产物）跳过断言', () => {
    const onError = vi.fn()
    assertVisualizerChunk({
      'index.cjs': chunk('index.cjs', { isEntry: true }),
    }, onError)
    expect(onError).not.toHaveBeenCalled()
  })

  it('渲染入口非 Vite entry chunk 时仍执行断言', () => {
    const onError = vi.fn()
    assertVisualizerChunk({
      'assets/app-abc.js': chunk('assets/app-abc.js', { code: 'console.log(1)' }),
    }, onError)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0][0]).toContain('缺失可视化渲染链')
  })
})
