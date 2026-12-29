/**
 * 3D 星球随节奏呼吸动态（§9.12 P2-A/B/C）运行时验证
 *
 * 直接用 mock Canvas 驱动 renderFx('planet')，检查：
 * - planetBreath 包络始终有界 [0, 1]
 * - 播放态随低频能量抬升，暂停态保留轻微空闲律动（不僵死）
 * - 大气外晕随呼吸伸缩、星球本体半径不变
 * - 独立外围散落陨石层（P2-C）：32 颗有界、径向 1.9–2.6、远/近侧分层遮挡、呼吸响应、零逐帧分配
 * - reduceMotion 下呼吸幅度收敛至 0.3 倍
 * - 深浅两套主题均无 NaN / alpha 越界
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createFxState, renderFx, type FxOptions, type FxState } from '@/components/views/visualizerFx'

// 固定粒子初相与尺寸随机源：createFxState 的 Math.random 会使 reduceMotion 收敛比例
// 断言随随机分布抖动（CI 偶发 0.48x > 0.35x），此处用确定性 LCG 保证可复现
let randomSpy: ReturnType<typeof vi.spyOn> | undefined
beforeEach(() => {
  let seed = 20261230
  randomSpy = vi.spyOn(Math, 'random').mockImplementation(() => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 0x100000000
  })
})
afterEach(() => {
  randomSpy?.mockRestore()
  randomSpy = undefined
})

interface ArcCall { x: number; y: number; r: number; alpha: number; fill: boolean }

function createMockCtx() {
  const arcs: ArcCall[] = []
  let pathStart = 0
  const ctx = {
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    clearRect: vi.fn(),
    beginPath: vi.fn(() => { pathStart = arcs.length }),
    arc: vi.fn((x: number, y: number, r: number) => {
      arcs.push({ x, y, r, alpha: ctx.globalAlpha, fill: false })
    }),
    fill: vi.fn(() => {
      for (let i = pathStart; i < arcs.length; i++) arcs[i].fill = true
    }),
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
const CX = W / 2
const CY = H / 2
const Y_SQUASH = 0.34

/** 外晕半径：R * (1.28 + breath * 0.05)，落在 [1.2R, 1.4R] 区间 */
function haloRadiusOf(arcs: ArcCall[]): number | undefined {
  return arcs.find((a) => a.r > R * 1.2 && a.r < R * 1.4)?.r
}

/** 还原椭圆投影后的径向倍率（主轨道恒为 1.9，散落层 > 1.93） */
function radialMultipleOf(a: ArcCall): number {
  return Math.hypot(a.x - CX, (a.y - CY) / Y_SQUASH) / R
}

/** 主轨道椭圆描边弧（作为星空与陨石绘制阶段的分界） */
function orbitOutlineIndex(arcs: ArcCall[]): number {
  return arcs.findIndex((a) => !a.fill && Math.abs(a.r - R * 1.9) < 1e-6 && a.x === 0 && a.y === 0)
}

/** 外围散落陨石填充弧索引：轨道椭圆描边之后、半径 < 4px、径向倍率落在 (1.93, 2.6) */
function debrisIndices(arcs: ArcCall[]): number[] {
  const start = orbitOutlineIndex(arcs)
  if (start < 0) return []
  const out: number[] = []
  for (let i = start + 1; i < arcs.length; i++) {
    const a = arcs[i]
    const rm = radialMultipleOf(a)
    if (a.fill && a.r < 4 && rm > 1.93 && rm < 2.6) out.push(i)
  }
  return out
}

function debrisArcs(arcs: ArcCall[]): ArcCall[] {
  return debrisIndices(arcs).map((i) => arcs[i])
}

/** 跑若干帧，返回每帧的呼吸包络、外晕半径与散落层平均半径/亮度 */
function runFrames(opts: {
  data: Uint8Array
  active: boolean
  frames: number
  options?: FxOptions
  /** 每 4 帧交替强 / 弱低频能量，模拟约 7.5Hz 节拍脉冲（给平滑包络留出响应窗口） */
  pulse?: boolean
  /** 注入相同初始状态，消除随机分布对收敛比例断言的抖动 */
  state?: FxState
}) {
  const state = opts.state ?? createFxState()
  const breathes: number[] = []
  const halos: number[] = []
  const debrisStats: { r: number; alpha: number }[] = []
  for (let i = 1; i <= opts.frames; i++) {
    if (opts.pulse) {
      opts.data.fill(0)
      opts.data.fill(Math.floor((i - 1) / 4) % 2 === 0 ? 250 : 10, 0, 16)
    }
    const { ctx, arcs } = createMockCtx()
    renderFx(ctx, W, H, 'planet', '#7c6cf0', opts.data, opts.active, i * 33, state, opts.options ?? {})
    breathes.push(state.planetBreath)
    const halo = haloRadiusOf(arcs)
    if (halo !== undefined) halos.push(halo)
    const dArcs = debrisArcs(arcs)
    if (dArcs.length) {
      debrisStats.push({
        r: dArcs.reduce((s, a) => s + a.r, 0) / dArcs.length,
        alpha: dArcs.reduce((s, a) => s + a.alpha, 0) / dArcs.length,
      })
    }
    expect(arcs.every((a) => Number.isFinite(a.r))).toBe(true)
    expect(arcs.every((a) => a.alpha >= 0 && a.alpha <= 1)).toBe(true)
  }
  return { breathes, halos, debrisStats, state }
}

/** 同一初始态克隆（重置呼吸包络），用于 normal / reduced 对照消除随机抖动 */
function cloneState(s: FxState): FxState {
  return {
    ...s,
    planetBreath: 0.5,
    debris: s.debris.map((d) => ({ ...d })),
    asteroids: s.asteroids.map((o) => ({ ...o })),
  }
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
    const base = createFxState()
    const normal = runFrames({
      data: new Uint8Array(128), active: true, frames: 30, pulse: true,
      options: { reduceMotion: false }, state: cloneState(base),
    })
    const reduced = runFrames({
      data: new Uint8Array(128), active: true, frames: 30, pulse: true,
      options: { reduceMotion: true }, state: cloneState(base),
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
      expect(debrisArcs(arcs).length).toBe(32)
      expect(arcs.every((a) => Number.isFinite(a.r) && a.alpha >= 0 && a.alpha <= 1)).toBe(true)
    }
  })
})

describe('独立外围散落陨石层（§9.12 P2-C）', () => {
  it('32 颗有界散落陨石位于主轨道外侧，径向倍率 1.9–2.6，零逐帧分配', () => {
    const state = createFxState()
    const poolRef = state.debris
    const firstRef = state.debris[0]
    const data = new Uint8Array(128)
    data.fill(200, 0, 16)
    for (let i = 1; i <= 10; i++) {
      const { ctx, arcs } = createMockCtx()
      renderFx(ctx, W, H, 'planet', '#7c6cf0', data, true, i * 33, state, {})
      const dArcs = debrisArcs(arcs)
      expect(dArcs.length).toBe(32)
      for (const a of dArcs) {
        const rm = radialMultipleOf(a)
        expect(rm).toBeGreaterThanOrEqual(1.9)
        expect(rm).toBeLessThanOrEqual(2.6)
      }
    }
    expect(state.debris).toBe(poolRef)
    expect(state.debris[0]).toBe(firstRef)
  })

  it('复用远/近侧分层遮挡：星球本体前后均有散落陨石绘制', () => {
    const state = createFxState()
    const { ctx, arcs } = createMockCtx()
    renderFx(ctx, W, H, 'planet', '#7c6cf0', new Uint8Array(128), false, 1200, state, {})
    const planetIdx = arcs.findIndex((a) => a.fill && Math.abs(a.r - R) < 1e-6 && radialMultipleOf(a) < 0.1)
    expect(planetIdx).toBeGreaterThan(0)
    const indices = debrisIndices(arcs)
    expect(indices.length).toBe(32)
    expect(indices.some((i) => i < planetIdx)).toBe(true)
    expect(indices.some((i) => i > planetIdx)).toBe(true)
  })

  it('散落层随呼吸缩放/亮度响应，reduceMotion 下幅度收敛至 0.3 倍', () => {
    const base = createFxState()
    const normal = runFrames({
      data: new Uint8Array(128), active: true, frames: 30, pulse: true,
      options: { reduceMotion: false }, state: cloneState(base),
    })
    const reduced = runFrames({
      data: new Uint8Array(128), active: true, frames: 30, pulse: true,
      options: { reduceMotion: true }, state: cloneState(base),
    })
    expect(normal.debrisStats.length).toBe(30)
    expect(reduced.debrisStats.length).toBe(30)
    const span = (xs: number[]) => Math.max(...xs) - Math.min(...xs)
    const alphaSpan = span(normal.debrisStats.map((s) => s.alpha))
    const radiusSpan = span(normal.debrisStats.map((s) => s.r))
    expect(alphaSpan).toBeGreaterThan(0.01)
    expect(radiusSpan).toBeGreaterThan(0.005)
    expect(span(reduced.debrisStats.map((s) => s.alpha))).toBeLessThan(alphaSpan * 0.35 + 1e-6)
    expect(span(reduced.debrisStats.map((s) => s.r))).toBeLessThan(radiusSpan * 0.35 + 1e-6)
  })
})
