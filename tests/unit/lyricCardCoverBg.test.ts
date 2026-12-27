/**
 * 歌词卡三层背景单测：封面底图 → 透明可视化叠加 → 压暗蒙层 / 阅读带
 * 用轻量 canvas mock 校验绘制顺序与叠加强度，不依赖真实像素。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { coverDrawRect, renderLyricCardCanvas, type LyricCardOptions } from '@/utils/lyricCard'
import { renderFx } from '@/components/views/visualizerFx'

vi.mock('@/components/views/visualizerFx', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/views/visualizerFx')>()
  return { ...actual, renderFx: vi.fn() }
})

interface DrawOp {
  op: string
  args: unknown[]
  alpha: number
  fillStyle: unknown
}

function makeOpsCtx(ops: DrawOp[]) {
  const ctx: Record<string, unknown> = {
    globalAlpha: 1,
    fillStyle: '',
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    imageSmoothingEnabled: true,
    imageSmoothingQuality: 'low',
    save: () => ops.push({ op: 'save', args: [], alpha: ctx.globalAlpha as number, fillStyle: ctx.fillStyle }),
    restore: () => {
      ctx.globalAlpha = 1
      ops.push({ op: 'restore', args: [], alpha: 1, fillStyle: ctx.fillStyle })
    },
    drawImage: (...args: unknown[]) => ops.push({ op: 'drawImage', args, alpha: ctx.globalAlpha as number, fillStyle: ctx.fillStyle }),
    fillRect: (...args: unknown[]) => ops.push({ op: 'fillRect', args, alpha: ctx.globalAlpha as number, fillStyle: ctx.fillStyle }),
    clearRect: () => {},
    beginPath: () => {},
    roundRect: (...args: unknown[]) => ops.push({ op: 'roundRect', args, alpha: ctx.globalAlpha as number, fillStyle: ctx.fillStyle }),
    fill: () => {},
    fillText: (...args: unknown[]) => ops.push({ op: 'fillText', args, alpha: ctx.globalAlpha as number, fillStyle: ctx.fillStyle }),
    createLinearGradient: () => {
      ops.push({ op: 'gradient', args: [], alpha: 1, fillStyle: 'linear' })
      return { addColorStop: () => {} }
    },
    createRadialGradient: () => ({ addColorStop: () => {} }),
    measureText: (t: string) => ({ width: t.length * 20 }),
  }
  return ctx
}

const baseOpts: LyricCardOptions = {
  quoteLines: ['测试金句一行'],
  title: '歌曲',
  artist: '歌手',
  accent: '#6c5ce7',
  bgFrom: '#0f0e1a',
  bgTo: '#1b1830',
  textPrimary: '#f3f1ff',
  textSecondary: '#9a95b8',
  size: '1:1',
}

function fakeCover(w = 400, h = 400): HTMLImageElement {
  return { complete: true, naturalWidth: w, naturalHeight: h } as unknown as HTMLImageElement
}

describe('封面铺满裁切计算', () => {
  it('方图 / 横图 / 竖图均完全覆盖目标画布且居中', () => {
    for (const [W, H, iw, ih] of [[1080, 1080, 400, 400], [1080, 1920, 800, 400], [1920, 1080, 400, 800]]) {
      const r = coverDrawRect(W, H, iw, ih)
      expect(r.dw).toBeGreaterThanOrEqual(W)
      expect(r.dh).toBeGreaterThanOrEqual(H)
      expect(r.dx + r.dw / 2).toBeCloseTo(W / 2, 5)
      expect(r.dy + r.dh / 2).toBeCloseTo(H / 2, 5)
    }
  })
})

describe('歌词卡三层背景', () => {
  let ops: DrawOp[]
  let spy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    ops = []
    spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(() => makeOpsCtx(ops) as unknown as CanvasRenderingContext2D)
    vi.mocked(renderFx).mockClear()
  })

  afterEach(() => {
    spy.mockRestore()
  })

  it('封面与可视化同时启用时按「封面 → 可视化(强度) → 压暗蒙层 → 阅读带」顺序绘制', () => {
    const cover = fakeCover()
    renderLyricCardCanvas({ ...baseOpts, coverAsBg: true, backgroundFx: 'particles', fxBlend: 0.35 }, { coverImage: cover })

    const coverIdx = ops.findIndex((o) => o.op === 'drawImage' && o.args[0] === cover)
    const draws = ops.filter((o) => o.op === 'drawImage')
    const fxIdx = ops.findIndex((o) => o.op === 'drawImage' && o.args[0] !== cover)
    const scrimIdx = ops.findIndex((o) => o.op === 'fillRect' && String(o.fillStyle).startsWith('rgba('))
    const bandIdx = ops.findIndex((o) => o.op === 'roundRect')

    expect(coverIdx).toBeGreaterThanOrEqual(0)
    expect(fxIdx).toBeGreaterThan(coverIdx)
    expect(scrimIdx).toBeGreaterThan(fxIdx)
    expect(bandIdx).toBeGreaterThan(scrimIdx)
    expect(draws[1]?.alpha).toBeCloseTo(0.35, 5)
    expect(vi.mocked(renderFx)).toHaveBeenCalledTimes(1)
  })

  it('勾选封面但封面未加载完成时回落渐变，可视化保持全强度', () => {
    renderLyricCardCanvas({ ...baseOpts, coverAsBg: true, backgroundFx: 'particles' }, { coverImage: null })
    expect(ops.some((o) => o.op === 'gradient')).toBe(true)
    expect(ops.some((o) => o.op === 'drawImage')).toBe(true)
    expect(ops.find((o) => o.op === 'drawImage')?.alpha).toBe(1)
  })

  it('未勾选封面时不绘制封面底图', () => {
    renderLyricCardCanvas({ ...baseOpts, coverAsBg: false, backgroundFx: 'particles' }, { coverImage: fakeCover() })
    expect(ops.filter((o) => o.op === 'drawImage')).toHaveLength(1)
    expect(ops.some((o) => o.op === 'gradient')).toBe(true)
  })

  it('可视化强度钳位在 0.15–1', () => {
    const cover = fakeCover()
    renderLyricCardCanvas({ ...baseOpts, coverAsBg: true, backgroundFx: 'particles', fxBlend: 0 }, { coverImage: cover })
    const low = ops.find((o) => o.op === 'drawImage' && o.args[0] !== cover)
    expect(low?.alpha).toBeCloseTo(0.15, 5)

    ops = []
    renderLyricCardCanvas({ ...baseOpts, coverAsBg: true, backgroundFx: 'particles', fxBlend: 3 }, { coverImage: cover })
    const high = ops.find((o) => o.op === 'drawImage' && o.args[0] !== cover)
    expect(high?.alpha).toBeCloseTo(1, 5)
  })
})
