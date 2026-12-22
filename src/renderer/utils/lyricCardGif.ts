/**
 * lyricCardGif - 歌词动图卡 GIF89a 编码（纯 JS，零第三方依赖）
 *
 * 把若干帧 RGBA 像素编码成循环播放的 GIF dataURL。
 * - 调色板：按全部帧像素直方图做中位切分自适应 256 色（旧版固定 6×6×6 色立方只有 216 色，
 *   深色渐变与强调色过渡会出现明显色带）。
 * - 动图卡帧由 renderLyricCardCanvas 按目标宽度直接绘制（不再 1080 画布 → PNG → 解码 → 缩放），
 *   生成过程在帧间让出事件循环，界面可刷新进度且不整窗卡死。
 */

import { createFxState, type FxState } from '@/components/views/visualizerFx'

const PALETTE_SIZE = 256
/** 5bit/通道的颜色桶数量（32×32×32） */
const BUCKET_COUNT = 1 << 15

function colorKey(r: number, g: number, b: number): number {
  return ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)
}

interface ColorBucket {
  r: number
  g: number
  b: number
  count: number
}

interface ColorBox {
  entries: ColorBucket[]
  count: number
  maxRange: number
  maxAxis: 0 | 1 | 2
}

function makeBox(entries: ColorBucket[]): ColorBox {
  let rMin = 255
  let rMax = 0
  let gMin = 255
  let gMax = 0
  let bMin = 255
  let bMax = 0
  let count = 0
  for (const e of entries) {
    if (e.r < rMin) rMin = e.r
    if (e.r > rMax) rMax = e.r
    if (e.g < gMin) gMin = e.g
    if (e.g > gMax) gMax = e.g
    if (e.b < bMin) bMin = e.b
    if (e.b > bMax) bMax = e.b
    count += e.count
  }
  const ranges: [number, number, number] = [rMax - rMin, gMax - gMin, bMax - bMin]
  let maxAxis: 0 | 1 | 2 = 0
  if (ranges[1] > ranges[maxAxis]) maxAxis = 1
  if (ranges[2] > ranges[maxAxis]) maxAxis = 2
  return { entries, count, maxRange: ranges[maxAxis], maxAxis }
}

/**
 * 中位切分自适应调色板（最多 maxColors 色，返回 256×3 字节表，未用尾部补黑）。
 * 直方图按每通道 5bit 分桶，再按像素数中位切分色盒，盒内加权平均为最终颜色。
 */
export function buildAdaptivePalette(frames: GifFrame[], maxColors = PALETTE_SIZE): Uint8Array {
  const counts = new Float64Array(BUCKET_COUNT)
  const sumR = new Float64Array(BUCKET_COUNT)
  const sumG = new Float64Array(BUCKET_COUNT)
  const sumB = new Float64Array(BUCKET_COUNT)
  const totalPixels = frames.reduce((n, f) => n + f.width * f.height, 0)
  if (totalPixels === 0) return new Uint8Array(PALETTE_SIZE * 3)

  // 大帧序列按步长抽样统计直方图，控制生成耗时；小图逐像素精确统计
  const stride = Math.max(1, Math.floor(totalPixels / 200_000))
  let seen = 0
  for (const f of frames) {
    const d = f.rgba
    const pixels = f.width * f.height
    for (let p = 0; p < pixels; p++) {
      if (stride > 1 && (seen++ % stride) !== 0) continue
      const i = p * 4
      const r = d[i]
      const g = d[i + 1]
      const b = d[i + 2]
      const k = colorKey(r, g, b)
      counts[k]++
      sumR[k] += r
      sumG[k] += g
      sumB[k] += b
    }
  }

  const entries: ColorBucket[] = []
  for (let k = 0; k < BUCKET_COUNT; k++) {
    const c = counts[k]
    if (c > 0) {
      entries.push({ r: sumR[k] / c, g: sumG[k] / c, b: sumB[k] / c, count: c })
    }
  }
  if (entries.length === 0) return new Uint8Array(PALETTE_SIZE * 3)

  const boxes: ColorBox[] = [makeBox(entries)]
  const limit = Math.max(1, Math.min(PALETTE_SIZE, maxColors))
  while (boxes.length < limit) {
    let target = -1
    let bestScore = 0
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i]
      if (box.entries.length <= 1 || box.maxRange <= 0) continue
      // 兼顾色域跨度与像素占比：大面积渐变与少量强调色都能分到代表色
      const score = box.maxRange * Math.log2(box.count + 1)
      if (score > bestScore) {
        bestScore = score
        target = i
      }
    }
    if (target < 0) break
    const box = boxes[target]
    const field = box.maxAxis === 0 ? 'r' : box.maxAxis === 1 ? 'g' : 'b'
    box.entries.sort((a, b) => a[field] - b[field])
    const half = box.count / 2
    let acc = 0
    let cut = box.entries.length - 1
    for (let i = 0; i < box.entries.length - 1; i++) {
      acc += box.entries[i].count
      if (acc >= half) {
        cut = i + 1
        break
      }
    }
    boxes.splice(target, 1, makeBox(box.entries.slice(0, cut)), makeBox(box.entries.slice(cut)))
  }

  const palette = new Uint8Array(PALETTE_SIZE * 3)
  for (let i = 0; i < boxes.length && i < PALETTE_SIZE; i++) {
    let cr = 0
    let cg = 0
    let cb = 0
    let cn = 0
    for (const e of boxes[i].entries) {
      cr += e.r * e.count
      cg += e.g * e.count
      cb += e.b * e.count
      cn += e.count
    }
    if (cn === 0) continue
    palette[i * 3] = Math.round(cr / cn)
    palette[i * 3 + 1] = Math.round(cg / cn)
    palette[i * 3 + 2] = Math.round(cb / cn)
  }
  return palette
}

/** RGBA → 自适应调色板索引（忽略 alpha，卡片背景恒不透明）；近邻查找按 5bit 桶缓存 */
function toIndexedPixels(
  rgba: Uint8ClampedArray,
  palette: Uint8Array,
  cache: Int16Array,
): Uint8Array {
  const count = rgba.length / 4
  const out = new Uint8Array(count)
  for (let i = 0; i < count; i++) {
    const p = i * 4
    const r = rgba[p]
    const g = rgba[p + 1]
    const b = rgba[p + 2]
    const k = colorKey(r, g, b)
    let best = cache[k]
    if (best < 0) {
      let bestDist = Infinity
      best = 0
      for (let c = 0; c < PALETTE_SIZE; c++) {
        const dr = r - palette[c * 3]
        const dg = g - palette[c * 3 + 1]
        const db = b - palette[c * 3 + 2]
        const dist = dr * dr + dg * dg + db * db
        if (dist < bestDist) {
          bestDist = dist
          best = c
          if (dist === 0) break
        }
      }
      cache[k] = best
    }
    out[i] = best
  }
  return out
}

/** 标准 GIF LZW 压缩，输出子块（含长度前缀与 0 结束符） */
export function lzwEncode(indices: Uint8Array, minCodeSize = 8): Uint8Array {
  const clearCode = 1 << minCodeSize
  const endCode = clearCode + 1
  let codeSize = minCodeSize + 1
  let nextCode = endCode + 1
  const dict = new Map<number, number>()
  const bytes: number[] = []
  let bitBuf = 0
  let bitCount = 0

  const emit = (code: number) => {
    bitBuf |= code << bitCount
    bitCount += codeSize
    while (bitCount >= 8) {
      bytes.push(bitBuf & 0xff)
      bitBuf >>>= 8
      bitCount -= 8
    }
  }

  emit(clearCode)
  if (indices.length > 0) {
    let prefix = indices[0]
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i]
      const key = (prefix << 8) | k
      const found = dict.get(key)
      if (found !== undefined) {
        prefix = found
        continue
      }
      emit(prefix)
      if (nextCode < 4096) {
        dict.set(key, nextCode++)
        if (nextCode > (1 << codeSize) && codeSize < 12) codeSize++
      } else {
        emit(clearCode)
        dict.clear()
        nextCode = endCode + 1
        codeSize = minCodeSize + 1
      }
      prefix = k
    }
    emit(prefix)
  }
  emit(endCode)
  if (bitCount > 0) bytes.push(bitBuf & 0xff)

  const out: number[] = [minCodeSize]
  for (let i = 0; i < bytes.length; i += 255) {
    const len = Math.min(255, bytes.length - i)
    out.push(len)
    for (let j = 0; j < len; j++) out.push(bytes[i + j])
  }
  out.push(0)
  return new Uint8Array(out)
}

export interface GifFrame {
  width: number
  height: number
  rgba: Uint8ClampedArray
}

/** 将 RGBA 帧序列编码为无限循环 GIF89a dataURL（自适应 256 色全局调色板） */
export function encodeGif(frames: GifFrame[], delayCs = 10): string {
  if (frames.length === 0) return ''
  const { width, height } = frames[0]
  if (width <= 0 || height <= 0 || width > 65535 || height > 65535) return ''
  const valid = frames.filter((f) => f.width === width && f.height === height)
  if (valid.length === 0) return ''
  const palette = buildAdaptivePalette(valid)
  const cache = new Int16Array(BUCKET_COUNT).fill(-1)
  const chunks: Uint8Array[] = []

  // Header + Logical Screen Descriptor（全局色表 256 项）
  chunks.push(new Uint8Array([
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, // GIF89a
    width & 0xff, (width >> 8) & 0xff,
    height & 0xff, (height >> 8) & 0xff,
    0xf7, 0, 0, // GCT flag=1, color res=7, size=7(256)
  ]))
  chunks.push(palette)
  // Netscape 2.0 循环扩展（loop count = 0 表示无限循环）
  chunks.push(new Uint8Array([
    0x21, 0xff, 0x0b,
    0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30,
    0x03, 0x01, 0x00, 0x00, 0x00,
  ]))

  for (const frame of valid) {
    // Graphic Control Extension：disposal=2（恢复背景），delay 单位 1/100s
    chunks.push(new Uint8Array([
      0x21, 0xf9, 0x04, 0x08,
      delayCs & 0xff, (delayCs >> 8) & 0xff,
      0x00, 0x00,
    ]))
    // Image Descriptor
    chunks.push(new Uint8Array([
      0x2c,
      0, 0, 0, 0,
      width & 0xff, (width >> 8) & 0xff,
      height & 0xff, (height >> 8) & 0xff,
      0x00,
    ]))
    chunks.push(lzwEncode(toIndexedPixels(frame.rgba, palette, cache), 8))
  }
  chunks.push(new Uint8Array([0x3b]))

  const total = chunks.reduce((n, c) => n + c.length, 0)
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    bytes.set(c, offset)
    offset += c.length
  }
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return `data:image/gif;base64,${btoa(bin)}`
}

/**
 * 正放 + 倒放的无缝循环帧序（不重复首尾帧）。
 * 有状态可视化动画（粒子/火焰/瀑布）无法保证首尾状态闭合，倒放回起点可完全消除循环跳变。
 */
export function loopFrameOrder(frameCount: number, pingPong = true): number[] {
  if (frameCount <= 0) return []
  const order: number[] = []
  for (let i = 0; i < frameCount; i++) order.push(i)
  if (pingPong && frameCount > 2) {
    for (let i = frameCount - 2; i >= 1; i--) order.push(i)
  }
  return order
}

/** 单帧渲染器：返回目标画布（推荐，零 PNG 编解码）或 PNG dataURL（兼容旧接口） */
export type LyricCardFrameRenderer = (
  now: number,
  fxState: FxState,
) => HTMLCanvasElement | string | null

export interface LyricCardGifOptions {
  /** 正向捕获帧数（默认 14）；ping-pong 后总帧数 = 2n-2 */
  frameCount?: number
  /** 捕获帧率（默认 20fps → 每帧推进 50ms，与可视化引擎 dt 上限一致） */
  fps?: number
  /** 预演帧数（默认 45）：让火焰/瀑布/粒子等有状态效果先进入稳态，首帧即完整画面 */
  warmupFrames?: number
  /** 输出最大宽度（默认 400） */
  maxWidth?: number
  /** 帧延迟（1/100s）；缺省按 fps 推算 */
  delayCs?: number
  /** 正放+倒放无缝循环（默认 true） */
  pingPong?: boolean
  /** 捕获进度回调（已捕获帧 / 正向总帧数） */
  onProgress?: (done: number, total: number) => void
}

async function decodeDataUrlToCanvas(url: string): Promise<HTMLCanvasElement | null> {
  if (typeof Image === 'undefined') return null
  const img = new Image()
  const ok = await new Promise<boolean>((resolve) => {
    img.onload = () => resolve(true)
    img.onerror = () => resolve(false)
    img.src = url
  })
  if (!ok || img.width <= 0 || img.height <= 0) return null
  const canvas = document.createElement('canvas')
  canvas.width = img.width
  canvas.height = img.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.drawImage(img, 0, 0)
  return canvas
}

/**
 * 逐帧构建歌词动图卡 GIF。
 *
 * 调用方在 renderFrame 内复用传入的 fxState（同一份状态跨帧演进），
 * 并用 now 作为动画时间（单调递增，每帧 +1000/fps ms），使有状态可视化效果连贯运动。
 */
export async function buildLyricCardGif(
  renderFrame: LyricCardFrameRenderer,
  options: LyricCardGifOptions = {},
): Promise<string> {
  const forwardFrames = Math.max(1, Math.floor(options.frameCount ?? 14))
  const fps = Math.max(5, Math.min(50, options.fps ?? 20))
  const stepMs = 1000 / fps
  const warmupFrames = Math.max(0, Math.floor(options.warmupFrames ?? 45))
  const maxWidth = Math.max(16, options.maxWidth ?? 400)
  const delayCs = options.delayCs ?? Math.max(2, Math.round(stepMs / 10))
  const pingPong = options.pingPong !== false

  const fxState = createFxState()
  let now = 1000
  // 预演：只推进状态不收集，保证捕获首帧时火焰/瀑布/粒子已进入稳态（旧版每帧新建状态导致闪烁）
  for (let i = 0; i < warmupFrames; i++) {
    now += stepMs
    renderFrame(now, fxState)
  }

  const frames: GifFrame[] = []
  let outW = 0
  let outH = 0
  let outCanvas: HTMLCanvasElement | null = null
  let outCtx: CanvasRenderingContext2D | null = null

  for (let f = 0; f < forwardFrames; f++) {
    now += stepMs
    const rendered = renderFrame(now, fxState)
    if (!rendered) return ''
    const source = typeof rendered === 'string' ? await decodeDataUrlToCanvas(rendered) : rendered
    if (!source || source.width <= 0 || source.height <= 0) return ''
    if (!outCanvas) {
      const scale = Math.min(1, maxWidth / source.width)
      outW = Math.max(1, Math.round(source.width * scale))
      outH = Math.max(1, Math.round(source.height * scale))
      outCanvas = document.createElement('canvas')
      outCanvas.width = outW
      outCanvas.height = outH
      outCtx = outCanvas.getContext('2d', { willReadFrequently: true })
      if (!outCtx) return ''
    }
    const ctx = outCtx!
    ctx.clearRect(0, 0, outW, outH)
    ctx.drawImage(source, 0, 0, outW, outH)
    frames.push({ width: outW, height: outH, rgba: ctx.getImageData(0, 0, outW, outH).data })
    options.onProgress?.(f + 1, forwardFrames)
    // 让出事件循环：逐帧渲染/量化期间界面可刷新进度、不整窗卡死
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  }

  const order = loopFrameOrder(frames.length, pingPong)
  return encodeGif(order.map((i) => frames[i]), delayCs)
}
