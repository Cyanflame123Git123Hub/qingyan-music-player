/**
 * 构建期可视化 chunk 断言（§10.2 顺序 7）
 *
 * 按内容签名识别可视化渲染链所在 chunk（renderFx / createFxState / hasAudioSignal），
 * 缺少渲染链或被入口遗漏时直接中断 vite build，不再等出包后 verify-dist 才发现。
 */

export interface BundleChunkLike {
  type: string
  fileName: string
  code?: string
  source?: unknown
  isEntry?: boolean
  imports?: string[]
  dynamicImports?: string[]
}

/** 渲染主构建入口 chunk：Vite 默认输出带 assets/ 前缀（如 assets/app-1yuIdMRG.js） */
export function isRendererEntryFile(fileName: string): boolean {
  return /(?:^|\/)app(?:-.*)?\.js$/.test(fileName)
}

export function assertVisualizerChunk(
  bundle: Record<string, unknown>,
  onError: (message: string) => unknown,
): void {
  const entries = Object.values(bundle) as BundleChunkLike[]
  const chunks = entries.filter((e) => e.type === 'chunk')
  // 仅断言渲染主构建（main / preload 子构建不含 app-*.js 产物）
  if (!entries.some((c) => isRendererEntryFile(c.fileName))) return
  const hasVisualizerSignature = (code = '') =>
    code.includes('renderFx') && code.includes('createFxState') && code.includes('hasAudioSignal')
  const visualizer = chunks.find((c) => hasVisualizerSignature(c.code))
  if (!visualizer) {
    onError('[assert-visualizer-chunk] 构建产物缺失可视化渲染链（renderFx / createFxState / hasAudioSignal）')
    return
  }
  const htmlSource = entries
    .filter((e) => e.type === 'asset' && /\.html$/.test(e.fileName))
    .map((e) => String(e.source ?? ''))
    .join('\n')
  const referenced = htmlSource.includes(visualizer.fileName)
    || chunks.some((c) => c !== visualizer && (
      (c.imports ?? []).includes(visualizer.fileName)
      || (c.dynamicImports ?? []).includes(visualizer.fileName)
    ))
  if (!referenced) {
    onError(`[assert-visualizer-chunk] 可视化 chunk ${visualizer.fileName} 未被入口引用`)
  }
}
