/**
 * 3D 星球随节奏呼吸动态（§9.12 P2-A/B）运行时验证
 *
 * 直接用 mock Canvas 驱动 renderFx('planet')，检查：
 * - planetBreath 包络始终有界 [0, 1]
 * - 播放态随低频能量抬升，暂停态保留轻微空闲律动（不僵死）
 * - 大气外晕随呼吸伸缩、星球本体半径不变
 * - reduceMotion 下呼吸幅度收敛至 0.3 倍
 * - 深浅两套主题均无 NaN / alpha 越界
 */

import { describe, it, expect, vi } from 'vitest'
import { createFxState, renderFx, type FxOptions } from '@/components/views/visualizerFx'

interface ArcCall { r: number; alpha: number }

function createMockCtx() {
  const arcs: ArcCall[] = []
  const ctx = {
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn((_x: number, _y: number, r: number) => {
      arcs.push({ r, alpha: ctx.globalAlpha })
    }),
    fill: vi.fn(),
    stroke: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    ellipse: vi.fn(),
    clip: vi.fn(),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
  }
  return { ctx: ctx as unknown as CanvasRenderingContext2D, arcs }
}

const W = 600
const H = 400
const R = Math.min(W, H) * 0.22 // 88

/** 外晕半径：R * (1.28 + breath * 0.05)，落在 [1.2R, 1.4R] 区间 */
function haloRadiusOf(arcs: ArcCall[]): number | undefined {
  return arcs.find((a) => a.r > R * 1.2 && a.r < R * 1.4)?.r
}

/** 跑若干帧，返回每帧的呼吸包络与外晕半径 */
function runFrames(opts: {
  data: Uint8Array
  active: boolean
  frames: number
  options?: FxOptions
  /** 交替强 / 弱低频能量，模拟节拍脉冲 */
  pulse?: boolean
}) {
  const state = createFxState()
  const breathes: number[] = []
  const halos: number[] = []
  for (let i = 1; i <= opts.frames; i++) {
    if (opts.pulse) {
      opts.data.fill(0)
      opts.data.fill(i % 2 === 0 ? 250 : 10, 0, 16)
    }
    const { ctx, arcs } = createMockCtx()
    renderFx(ctx, W, H, 'planet', '#7c6cf0', opts.data, opts.active, i * 33, state, opts.options ?? {})
    breathes.push(state.planetBreath)
    const halo = haloRadiusOf(arcs)
    if (halo !== undefined) halos.push(halo)
    expect(arcs.every((a) => Number.isFinite(a.r))).toBe(true)
    expect(arcs.every((a) => a.alpha >= 0 && a.alpha <= 1)).toBe(true)
  }
  return { breathes, halos, state }
}

describe('3D 星球呼吸动态（§9.12 P2-A/B）', () => {
  it('播放态呼吸包络有界且随低频能量抬升', () => {
    const data = new Uint8Array(128)
    data.fill(220, 0, 16) // 低频能量 ≈ 0.86
    const { breathes, halos, state } = runFrames({ data, active: true, frames: 40 })
    expect(breathes.every((b) => b >= 0 && b <= 1)).toBe(true)
    expect(state.planetBreath).toBeGreaterThan(0.7)
    expect(halos.length).toBe(40)
    // 大气外晕随呼吸伸缩 4–6%，星球本体半径 R 不变
    expect(Math.min(...halos)).toBeGreaterThanOrEqual(R * 1.28 - 1e-6)
    expect(Math.max(...halos)).toBeLessThanOrEqual(R * 1.33 + 1e-6)
  })

  it('暂停态保持轻微空闲正弦律动，不僵死也不超界', () => {
    const { breathes } = runFrames({ data: new Uint8Array(128), active: false, frames: 60 })
    expect(breathes.every((b) => b >= 0 && b <= 1)).toBe(true)
    expect(Math.max(...breathes) - Math.min(...breathes)).toBeGreaterThan(0.01)
  })

  it('reduceMotion 下呼吸幅度收敛至 0.3 倍', () => {
    const normal = runFrames({
      data: new Uint8Array(128), active: true, frames: 30, pulse: true, options: { reduceMotion: false },
    })
    const reduced = runFrames({
      data: new Uint8Array(128), active: true, frames: 30, pulse: true, options: { reduceMotion: true },
    })
    const span = (xs: number[]) => Math.max(...xs) - Math.min(...xs)
    expect(span(normal.halos)).toBeGreaterThan(0.5)
    expect(span(reduced.halos)).toBeLessThan(span(normal.halos) * 0.35 + 1e-6)
  })

  it('深浅两套主题均无越界 alpha 与 NaN', () => {
    const data = new Uint8Array(128)
    data.fill(180, 0, 16)
    for (const dark of [true, false]) {
      const { arcs } = (() => {
        const state = createFxState()
        const { ctx, arcs } = createMockCtx()
        renderFx(ctx, W, H, 'planet', '#7c6cf0', data, true, 500, state, { dark, ink: '#f3f1ff' })
        return { arcs }
      })()
      expect(arcs.every((a) => Number.isFinite(a.r) && a.alpha >= 0 && a.alpha <= 1)).toBe(true)
    }
  })
})
