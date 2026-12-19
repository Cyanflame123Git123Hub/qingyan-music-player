/**
 * visualizerFx - 可视化页 Canvas 动画引擎（重新设计版）
 *
 * 7 种音乐反应式效果，全部由 AnalyserNode 频域数据驱动（data 为空时自动进入
 * 「空闲律动」慢速动画，保证任何时刻画布都有生命感、永不死白）：
 * - particles  粒子律动：粒子自由漂流，节拍时向外迸发加速、带拖尾
 * - waterfall  瀑布流光：光流列向下坠落，速度与亮度跟随频谱（适合背景装饰）
 * - planet     3D 星球：自转星球 + 陨石轨道 + 闪烁星空，转速随节拍加快
 * - fire       火焰标题：歌曲标题上方冒出火焰，闪烁随音乐
 * - butterfly  蝴蝶飞舞：蝴蝶振翅游走，播放时振翅加快
 * - radar      3D 雷达：立体扫描 + 频谱光点，中心显示当前曲目
 * - clock      粒子时钟：粒子拼出播放时间（无播放时显示系统时间）
 *
 * 交互：点击画布 → 光束爆炸（triggerBurst，颜色随机切换，16 光束 + 扩散环 + 核心闪光）。
 * 性能：渲染由组件层 requestAnimationFrame 节流至 ~30fps；全部粒子数量有界
 * （≤320），无逐帧对象分配热点（实体池常驻 FxState）。
 * 本模块纯 canvas 逻辑（仅 clock 目标重建用 document.createElement），零 React / 零 IPC。
 */

// ── 类型 ──────────────────────────────────────────────────────

export type FxMode =
  | 'particles'
  | 'waterfall'
  | 'planet'
  | 'fire'
  | 'butterfly'
  | 'radar'
  | 'clock'

/** 运行期效果清单（单一真源：可视化页效果卡片 / 循环切换共用） */
export const FX_MODES: FxMode[] = [
  'particles', 'waterfall', 'planet', 'fire', 'butterfly', 'radar', 'clock',
]

export interface FxOptions {
  /** 歌曲标题（火焰标题 / 雷达中心信息） */
  title?: string
  /** 播放时间标签 mm:ss（驱动粒子时钟；缺省用系统时间） */
  timeLabel?: string
  /** 瀑布列密度提示（可选） */
  barCount?: number
}

interface PParticle { xn: number; yn: number; vx: number; vy: number; r: number; ph: number; white: boolean }
interface PStar { x: number; y: number; r: number; tw: number; ph: number }
interface PAsteroid { a: number; s: number }
interface PFire { xn: number; yn: number; vx: number; vy: number; life: number; age: number; size: number; ph: number }
interface PButterfly { xn: number; yn: number; heading: number; seed: number; phase: number; size: number }
interface PClock { xn: number; yn: number; tx: number; ty: number; ph: number }
interface PBurst { x: number; y: number; hue: number; t0: number }

export interface FxState {
  /** 上一帧时间戳（dt 计算） */
  lastNow: number
  // ① 粒子
  particles: PParticle[]
  // ② 瀑布
  cols: number
  colY: number[]
  // ③ 星球
  stars: PStar[]
  asteroids: PAsteroid[]
  planetAngle: number
  // ④ 火焰
  fire: PFire[]
  fireAcc: number
  // ⑤ 蝴蝶
  butterflies: PButterfly[]
  // ⑥ 雷达
  sweep: number
  // ⑦ 粒子时钟
  clock: { off: HTMLCanvasElement | null; label: string; w: number; h: number; particles: PClock[] }
  // 光束爆炸
  bursts: PBurst[]
}

export function createFxState(): FxState {
  return {
    lastNow: 0,
    particles: Array.from({ length: 130 }, (_, i) => ({
      xn: Math.random(),
      yn: Math.random(),
      vx: (Math.random() - 0.5) * 0.00012,
      vy: (Math.random() - 0.5) * 0.00012,
      r: 1.2 + Math.random() * 2.2,
      ph: Math.random() * Math.PI * 2,
      white: i % 6 === 0, // 约 1/6 粒子用白色提亮层次
    })),
    cols: 0,
    colY: [],
    stars: Array.from({ length: 60 }, () => ({
      x: Math.random(), y: Math.random(),
      r: 0.6 + Math.random() * 1.4,
      tw: 0.5 + Math.random() * 2,
      ph: Math.random() * Math.PI * 2,
    })),
    asteroids: Array.from({ length: 80 }, () => ({
      a: Math.random() * Math.PI * 2,
      s: 0.8 + Math.random() * 1.8,
    })),
    planetAngle: 0,
    fire: [],
    fireAcc: 0,
    butterflies: Array.from({ length: 7 }, (_, i) => ({
      xn: 0.15 + Math.random() * 0.7,
      yn: 0.15 + Math.random() * 0.7,
      heading: Math.random() * Math.PI * 2,
      seed: i + 1,
      phase: Math.random() * Math.PI * 2,
      size: 10 + Math.random() * 8,
    })),
    sweep: 0,
    clock: { off: null, label: '', w: 0, h: 0, particles: [] },
    bursts: [],
  }
}

/** 点击画布 → 光束爆炸（颜色随机切换；最多同屏 5 组，超出最旧淘汰） */
export function triggerBurst(state: FxState, x: number, y: number): void {
  state.bursts.push({ x, y, hue: Math.floor(Math.random() * 360), t0: performance.now() })
  if (state.bursts.length > 5) state.bursts.shift()
}

/**
 * 判断分析器是否有有效信号：任一频点 ≥ 2 即视为有声。
 * 无信号（未播放 / 暂停 / 跨源 taint 分析器无数据）时画布进入「空闲律动」。
 */
export function hasAudioSignal(data: Uint8Array): boolean {
  for (let i = 0; i < data.length; i++) {
    if (data[i] >= 2) return true
  }
  return false
}

/** 低频能量（0-1）：取前 16 个频点均值（低频 = 节拍）；无数据返回 0 */
function lowEnergy(data: Uint8Array): number {
  if (data.length === 0) return 0
  const n = Math.min(16, data.length)
  let s = 0
  for (let i = 0; i < n; i++) s += data[i]
  return s / (n * 255)
}

// ── ① 粒子律动 ───────────────────────────────────────────────

function renderParticles(
  ctx: CanvasRenderingContext2D, w: number, h: number, color: string,
  dt: number, t: number, active: boolean, e: number, state: FxState,
): void {
  const boost = active ? 0.4 + e * 2.6 : 0.5
  for (const p of state.particles) {
    p.xn += p.vx * dt * boost
    p.yn += p.vy * dt * boost
    if (active && e > 0.05) {
      // 节拍向外迸发（相对画布中心）
      const dx = p.xn * w - w / 2
      const dy = p.yn * h - h / 2
      const d = Math.hypot(dx, dy) + 0.001
      const push = e * 0.000024 * dt
      p.xn += (dx / d) * push
      p.yn += (dy / d) * push
    }
    if (p.xn < -0.02) p.xn = 1.02
    else if (p.xn > 1.02) p.xn = -0.02
    if (p.yn < -0.02) p.yn = 1.02
    else if (p.yn > 1.02) p.yn = -0.02

    const x = p.xn * w
    const y = p.yn * h
    const pulse = active ? 1 + e * 1.8 : 1 + 0.18 * Math.sin(t * 1.4 + p.ph)
    const r = p.r * pulse
    // 拖尾（上一位置 → 当前位置）
    // 拖尾（本帧位移 px = 归一化速度 × dt × w/h）：上一位置 → 当前位置
    const dxx = p.vx * dt * boost * w
    const dyy = p.vy * dt * boost * h
    ctx.strokeStyle = p.white ? 'rgba(255,255,255,0.5)' : color
    ctx.globalAlpha = p.white ? 0.45 : 0.4
    ctx.lineWidth = Math.max(1, r * 0.7)
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(x - dxx * 6, y - dyy * 6)
    ctx.lineTo(x, y)
    ctx.stroke()
    // 粒子本体
    ctx.fillStyle = p.white ? '#ffffff' : color
    ctx.globalAlpha = p.white ? 0.9 : 0.7 + e * 0.3
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.globalAlpha = 1
}

// ── ② 瀑布流光 ───────────────────────────────────────────────

function renderWaterfall(
  ctx: CanvasRenderingContext2D, w: number, h: number, color: string,
  dt: number, t: number, data: Uint8Array, active: boolean, e: number,
  state: FxState, opts: FxOptions,
): void {
  // 列数随宽度自适应（opts.barCount 可加宽密度上限）
  let target = Math.max(28, Math.min(90, Math.round(w / 14)))
  if (opts.barCount) target = Math.max(16, Math.min(target, opts.barCount + 16))
  if (state.cols !== target || state.colY.length !== target) {
    state.cols = target
    state.colY = Array.from({ length: target }, () => Math.random() * h)
  }
  const cw = w / target
  const binCount = data.length
  const HEAD = 14
  // 帧因子：30fps 基准下 dt≈33.3ms → f≈1；粒子速度单位为 px/帧，跨帧率一致
  const f = dt / 33.3
  for (let i = 0; i < target; i++) {
    const bin = binCount > 0 ? data[Math.floor((i / target) * binCount)] / 255 : 0
    // 有信号：速度/亮度跟随该列对应频点；空闲：均匀慢速 + 正弦起伏
    const speed = active
      ? 1.5 + bin * 38
      : 4 + 2 * Math.sin(t * 0.6 + i * 0.7)
    state.colY[i] += speed * f
    const x = i * cw + cw * 0.5 - 1.5
    for (let s = 0; s < HEAD; s++) {
      const y = state.colY[i] - s * 3.2
      if (y < -4) continue
      const k = 1 - s / HEAD
      ctx.globalAlpha = (active ? 0.12 + bin * 0.88 : 0.32) * k
      ctx.fillStyle = color
      ctx.fillRect(x, y, 3, 2.6)
    }
    if (state.colY[i] - HEAD * 3.2 > h) state.colY[i] = -Math.random() * h * 0.4
  }
  ctx.globalAlpha = 1
  void e
}

// ── ③ 3D 星球运动 ───────────────────────────────────────────

function renderPlanet(
  ctx: CanvasRenderingContext2D, w: number, h: number, color: string,
  t: number, active: boolean, e: number, state: FxState,
): void {
  const cx = w / 2
  const cy = h / 2
  const R = Math.min(w, h) * 0.22
  // 自转：播放时转速随低频加快（每帧小增量，30fps 下条纹滑移适中）
  state.planetAngle += active ? 0.004 + e * 0.04 : 0.0015
  // 星空（闪烁）
  for (const s of state.stars) {
    const a = 0.25 + 0.55 * (0.5 + 0.5 * Math.sin(t * s.tw + s.ph))
    ctx.globalAlpha = a
    ctx.fillStyle = '#ffffff'
    ctx.beginPath()
    ctx.arc(s.x * w, s.y * h, s.r, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.globalAlpha = 1
  // 陨石的轨道椭圆（3D 透视：y 向压扁）
  ctx.save()
  ctx.translate(cx, cy)
  ctx.scale(1, 0.34)
  ctx.strokeStyle = 'rgba(255,255,255,0.18)'
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.arc(0, 0, R * 1.9, 0, Math.PI * 2)
  ctx.stroke()
  ctx.restore()
  // 陨石（沿轨道运动，播放时加速；每帧增量，30fps 下完整周期 ≈ 30s）
  const oSpeed = active ? 0.004 * (1 + e * 3) : 0.0018
  for (const o of state.asteroids) {
    o.a += oSpeed
    const or_ = R * 1.9
    const ox = cx + Math.cos(o.a) * or_
    const oy = cy + Math.sin(o.a) * or_ * 0.34
    const depth = (Math.sin(o.a) + 1) / 2 // 0(远)→1(近)
    ctx.globalAlpha = 0.3 + depth * 0.7
    ctx.fillStyle = '#cbd5e1'
    ctx.beginPath()
    ctx.arc(ox, oy, 0.8 + depth * 2, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.globalAlpha = 1
  // 星球本体（径向渐变 + 自转暗面）
  const grad = ctx.createRadialGradient(cx - R * 0.35, cy - R * 0.35, R * 0.1, cx, cy, R)
  grad.addColorStop(0, shade(color, 46))
  grad.addColorStop(0.55, color)
  grad.addColorStop(1, shade(color, -120))
  ctx.fillStyle = grad
  ctx.beginPath()
  ctx.arc(cx, cy, R, 0, Math.PI * 2)
  ctx.fill()
  // 表面条纹（随 planetAngle 移动，伪 3D 自转）
  ctx.save()
  ctx.beginPath()
  ctx.arc(cx, cy, R, 0, Math.PI * 2)
  ctx.clip()
  ctx.globalAlpha = 0.18
  ctx.fillStyle = '#000000'
  for (let i = 0; i < 5; i++) {
    const off = ((state.planetAngle * 40 + i * 37) % (R * 2.6)) - R * 1.3
    ctx.fillRect(cx - R + off * 0.6, cy - R * (0.75 - i * 0.28), R * 1.5, R * 0.13)
  }
  ctx.restore()
  // 夜侧阴影
  const shade2 = ctx.createRadialGradient(cx + R * 0.55, cy + R * 0.15, R * 0.2, cx + R * 0.35, cy, R * 1.15)
  shade2.addColorStop(0, 'rgba(0,0,0,0)')
  shade2.addColorStop(1, 'rgba(0,0,0,0.6)')
  ctx.fillStyle = shade2
  ctx.beginPath()
  ctx.arc(cx, cy, R, 0, Math.PI * 2)
  ctx.fill()
}

/** 颜色明暗调整（hex ± 亮度，非 hex 输入原样返回） */
function shade(hex: string, delta: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex)
  if (!m) return hex
  const n = parseInt(m[1], 16)
  const r = Math.max(0, Math.min(255, (n >> 16) + delta))
  const g = Math.max(0, Math.min(255, ((n >> 8) & 0xff) + delta))
  const b = Math.max(0, Math.min(255, (n & 0xff) + delta))
  return `rgb(${r},${g},${b})`
}

// ── ④ 火焰文字 ────────────────────────────────────────────────

function renderFire(
  ctx: CanvasRenderingContext2D, w: number, h: number, color: string,
  dt: number, t: number, active: boolean, e: number, state: FxState, opts: FxOptions,
): void {
  const title = (opts.title || '').trim() || '青焰音乐日记'
  const titleY = h * 0.72
  // 标题（先量宽再画：measureText 必须用标题字体，否则火焰冒出范围过窄）
  const titleFont = `600 ${Math.min(28, w * 0.045)}px "Segoe UI", "Microsoft YaHei", sans-serif`
  ctx.save()
  ctx.textAlign = 'center'
  ctx.textBaseline = 'alphabetic'
  ctx.font = titleFont
  const tw = ctx.measureText(title).width * 0.9
  ctx.fillStyle = 'rgba(255,255,255,0.92)'
  ctx.fillText(title, w / 2, titleY)
  ctx.restore()

  // 火焰粒子池（有界 ≤ 220）：生成速率（颗/秒）= 基础 + 低频能量加权；速度为归一化单位/秒，
  // 按 dt 缩放 → 帧率无关
  const FIRE_MAX = 220
  const boost = active ? 1 + e * 1.8 : 1
  state.fireAcc += (active ? 5 + e * 18 : 2.5) * boost * (dt / 1000) * 8
  while (state.fireAcc > 1 && state.fire.length < FIRE_MAX) {
    state.fireAcc -= 1
    // 从标题基线左右两侧向上冒出
    const sx = w / 2 + (Math.random() - 0.5) * tw
    state.fire.push({
      xn: sx / Math.max(1, w),
      yn: titleY / Math.max(1, h),
      vx: (Math.random() - 0.5) * 0.25, // 归一化/秒
      vy: -(0.12 + Math.random() * 0.28), // 归一化/秒（向上；标题位于 0.72h，2–4s 内升出画布顶部）
      life: 50 + Math.random() * 80, // 帧数
      age: 0,
      size: 3 + Math.random() * 4,
      ph: Math.random() * Math.PI * 2,
    })
  }
  const fdt = dt / 1000
  for (let i = state.fire.length - 1; i >= 0; i--) {
    const f = state.fire[i]
    f.yn += f.vy * boost * fdt
    f.xn += (f.vx + Math.sin(t * 3 + f.ph) * 0.04) * fdt
    f.age++
    if (f.age > f.life || f.yn < 0) {
      state.fire.splice(i, 1)
      continue
    }
    const k = f.age / f.life
    const x = f.xn * w
    const y = f.yn * h
    const size = f.size * (1 - k * 0.6)
    // 外焰→内核：红/橙→黄白（颜色随主题 accent 偏移）
    ctx.globalAlpha = (1 - k) * (active ? 0.5 + e * 0.5 : 0.4)
    ctx.fillStyle = k < 0.25 ? '#ffd977' : k < 0.55 ? color : '#ff5e3a'
    ctx.beginPath()
    ctx.arc(x, y, size, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.globalAlpha = 1
}

// ── ⑤ 蝴蝶飞舞 ───────────────────────────────────────────────

function drawButterfly(
  ctx: CanvasRenderingContext2D, x: number, y: number, size: number,
  flap: number, angle: number, color: string, ph: number,
): void {
  const span = size * (0.35 + 0.65 * Math.abs(Math.sin(flap + ph))) // 翅幅
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(angle)
  const wing = (dir: 1 | -1) => {
    ctx.fillStyle = color
    ctx.globalAlpha = 0.85
    ctx.beginPath()
    ctx.ellipse(dir * span * 0.55, -size * 0.12, span * 0.55, size * 0.34, dir * 0.5, 0, Math.PI * 2)
    ctx.fill()
    ctx.globalAlpha = 0.6
    ctx.beginPath()
    ctx.ellipse(dir * span * 0.5, size * 0.22, span * 0.4, size * 0.26, dir * 0.9, 0, Math.PI * 2)
    ctx.fill()
  }
  wing(1)
  wing(-1)
  ctx.globalAlpha = 1
  ctx.fillStyle = '#1e293b'
  ctx.beginPath()
  ctx.ellipse(0, 0, size * 0.08, size * 0.5, 0, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}

function renderButterfly(
  ctx: CanvasRenderingContext2D, w: number, h: number, color: string,
  dt: number, t: number, active: boolean, e: number, state: FxState,
): void {
  const flapSpeed = active ? 0.05 + e * 0.16 : 0.028
  for (const b of state.butterflies) {
    b.heading += (Math.sin(t * 0.35 + b.seed) * 0.02) * dt * 0.06
    const speed = active ? 0.00008 * (1 + e * 1.6) : 0.00004
    b.xn += Math.cos(b.heading) * speed * dt
    b.yn += Math.sin(b.heading) * speed * dt
    // 边界柔性反弹
    if (b.xn < 0.05) { b.heading = Math.PI - b.heading; b.xn = 0.05 }
    if (b.xn > 0.95) { b.heading = Math.PI - b.heading; b.xn = 0.95 }
    if (b.yn < 0.05) { b.heading = -b.heading; b.yn = 0.05 }
    if (b.yn > 0.95) { b.heading = -b.heading; b.yn = 0.95 }
    const flap = t * flapSpeed * 60 / b.seed * 2 + b.phase
    drawButterfly(ctx, b.xn * w, b.yn * h, b.size, flap, b.heading + Math.PI / 2, color, b.phase)
  }
}

// ── ⑥ 3D 雷达扫描 ───────────────────────────────────────────

function renderRadar(
  ctx: CanvasRenderingContext2D, w: number, h: number, color: string,
  t: number, active: boolean, e: number, state: FxState, opts: FxOptions, data: Uint8Array,
): void {
  const cx = w / 2
  const cy = h / 2 - 8
  const R = Math.min(w, h) * 0.42
  const squash = 0.52 // 3D 透视压扁（y 向），模拟斜视雷达盘面

  // 盘面（3D 斜视椭圆 + 同心环 + 十字线）
  const disc = ctx.createRadialGradient(cx, cy, 0, cx, cy, R)
  disc.addColorStop(0, 'rgba(16,185,129,0.16)')
  disc.addColorStop(0.8, 'rgba(16,185,129,0.05)')
  disc.addColorStop(1, 'rgba(16,185,129,0)')
  ctx.fillStyle = disc
  ctx.save()
  ctx.translate(cx, cy)
  ctx.scale(1, squash)
  ctx.beginPath()
  ctx.arc(0, 0, R, 0, Math.PI * 2)
  ctx.fill()
  ctx.strokeStyle = 'rgba(16,185,129,0.35)'
  ctx.lineWidth = 1
  for (let i = 1; i <= 3; i++) {
    ctx.beginPath()
    ctx.arc(0, 0, (R * i) / 3, 0, Math.PI * 2)
    ctx.stroke()
  }
  // 十字线
  ctx.beginPath()
  ctx.moveTo(-R, 0); ctx.lineTo(R, 0)
  ctx.moveTo(0, -R); ctx.lineTo(0, R)
  ctx.stroke()
  ctx.restore()

  // 旋转扫描（拖尾渐隐扇面）
  state.sweep += active ? 0.028 + e * 0.03 : 0.012
  const sweep = state.sweep % (Math.PI * 2)
  const trail = 0.9
  ctx.save()
  ctx.translate(cx, cy)
  ctx.scale(1, squash)
  for (let i = 0; i < 22; i++) {
    const a = sweep - i * (trail / 22)
    ctx.fillStyle = color
    ctx.globalAlpha = (1 - i / 22) * 0.22
    ctx.beginPath()
    ctx.moveTo(0, 0)
    ctx.arc(0, 0, R, a - trail / 44, a)
    ctx.closePath()
    ctx.fill()
  }
  ctx.globalAlpha = 0.9
  ctx.strokeStyle = color
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.moveTo(0, 0)
  ctx.lineTo(Math.cos(sweep) * R, Math.sin(sweep) * R)
  ctx.stroke()
  // 频谱光点：频点按角度环形分布，高度随能量（无数据时走待机慢闪）
  const binCount = Math.min(data.length, 48)
  if (binCount > 0) {
    for (let i = 0; i < binCount; i++) {
      const va = (i / binCount) * Math.PI * 2
      const v = active ? data[i] / 255 : 0.12 + 0.1 * Math.sin(t * 0.8 + i * 0.6)
      const rr = R * (0.25 + v * 0.7)
      ctx.globalAlpha = 0.25 + v * 0.75
      ctx.fillStyle = color
      ctx.beginPath()
      ctx.arc(Math.cos(va) * rr, Math.sin(va) * rr, 1.6 + v * 3, 0, Math.PI * 2)
      ctx.fill()
    }
  }
  ctx.globalAlpha = 1
  ctx.restore()

  // 中心信息：曲目 + 播放状态（点击画布时组件层把信息传入 opts.title）
  ctx.save()
  ctx.textAlign = 'center'
  ctx.font = '600 12px "Segoe UI", "Microsoft YaHei", sans-serif'
  ctx.fillStyle = 'rgba(255,255,255,0.85)'
  const label = (opts.title || '').slice(0, 20)
  ctx.fillText(active ? label : '未播放', cx, cy - 4)
  ctx.font = '10px "Segoe UI", "Microsoft YaHei", sans-serif'
  ctx.fillStyle = 'rgba(148,163,184,0.9)'
  ctx.fillText(active ? '扫描中 · 点击触发光束' : '待机 · 点击触发光束', cx, cy + 12)
  ctx.restore()
}

// ── ⑦ 粒子数字时钟 ───────────────────────────────────────────

const CLOCK_W = 240
const CLOCK_H = 72
const CLOCK_PARTICLES = 240

/** 把时间标签烧进离屏画布，采样出粒子目标点（label / 尺寸变化时重建） */
function buildClockTargets(state: FxState, label: string): void {
  let off = state.clock.off
  if (!off) {
    off = document.createElement('canvas')
    state.clock.off = off
  }
  off.width = CLOCK_W
  off.height = CLOCK_H
  const octx = off.getContext('2d')
  if (!octx) return
  octx.clearRect(0, 0, CLOCK_W, CLOCK_H)
  octx.fillStyle = '#ffffff'
  octx.font = '700 52px "Consolas", "SF Mono", monospace'
  octx.textAlign = 'center'
  octx.textBaseline = 'middle'
  octx.fillText(label, CLOCK_W / 2, CLOCK_H / 2 + 2)
  const img = octx.getImageData(0, 0, CLOCK_W, CLOCK_H).data
  const targets: Array<{ x: number; y: number }> = []
  for (let y = 0; y < CLOCK_H; y += 2) {
    for (let x = 0; x < CLOCK_W; x += 2) {
      if (img[(y * CLOCK_W + x) * 4 + 3] > 128) targets.push({ x: x / CLOCK_W, y: y / CLOCK_H })
    }
  }
  // 均匀采样出最多 CLOCK_PARTICLES 个目标点（步长 = ceil(len/N)）；
  // 直接重建 state.clock.particles（旧粒子丢弃，从四周随机位置重新汇聚）
  const step = Math.max(1, Math.ceil(targets.length / CLOCK_PARTICLES))
  const rebuilt: PClock[] = []
  for (let i = 0; i < targets.length && rebuilt.length < CLOCK_PARTICLES; i += step) {
    const tg = targets[i]
    // 复用已有粒子（若有）的位置作为起点，否则随机汇聚
    const prev = state.clock.particles[rebuilt.length]
    rebuilt.push({
      xn: prev ? prev.xn : Math.random(),
      yn: prev ? prev.yn : Math.random(),
      tx: tg.x, ty: tg.y,
      ph: Math.random() * Math.PI * 2,
    })
  }
  state.clock.particles = rebuilt
  state.clock.label = label
}

function renderClock(
  ctx: CanvasRenderingContext2D, w: number, h: number, color: string,
  t: number, active: boolean, state: FxState, opts: FxOptions,
): void {
  // 无播放时显示系统时间（分钟粒度）；播放中用传入的 timeLabel
  let label = opts.timeLabel?.trim() || ''
  if (!label) {
    const d = new Date()
    label = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
  }
  if (state.clock.label !== label || state.clock.w !== w || state.clock.h !== h) {
    buildClockTargets(state, label)
    state.clock.w = w
    state.clock.h = h
  }
  // 粒子在画布中央区域活动
  const ox = (w - Math.min(CLOCK_W, w * 0.8)) / 2
  const scale = Math.min(1, (w * 0.8) / CLOCK_W)
  const pw = CLOCK_W * scale
  const ph = CLOCK_H * scale
  const oy = h / 2 - ph / 2
  for (const p of state.clock.particles) {
    // 向目标点收敛（带轻微相位漂移，保证粒子感而非死钉）
    const drift = 0.006 * Math.sin(t * 1.4 + p.ph)
    p.xn += ((p.tx + drift * 0.3) - p.xn) * 0.08
    p.yn += ((p.ty + Math.cos(t * 1.1 + p.ph) * 0.006) - p.yn) * 0.08
    const x = ox + p.xn * pw
    const y = oy + p.yn * ph
    ctx.globalAlpha = active ? 0.9 : 0.7
    ctx.fillStyle = p.ph > 3 ? '#ffffff' : color
    ctx.beginPath()
    ctx.arc(x, y, 1.5, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.globalAlpha = 1
}

// ── ⑧ 光束爆炸（点击交互，所有效果层上方叠加） ─────────────

function renderBursts(ctx: CanvasRenderingContext2D, now: number, state: FxState): void {
  for (let i = state.bursts.length - 1; i >= 0; i--) {
    const b = state.bursts[i]
    const age = now - b.t0
    const LIFE = 900
    if (age > LIFE) {
      state.bursts.splice(i, 1)
      continue
    }
    const k = age / LIFE
    const ease = 1 - Math.pow(1 - k, 3) // easeOutCubic
    const beams = 16
    for (let j = 0; j < beams; j++) {
      const a = (j / beams) * Math.PI * 2 + b.hue * 0.01
      const len = ease * 120 * (0.6 + 0.4 * Math.sin(j * 2.7 + b.hue))
      ctx.strokeStyle = `hsl(${(b.hue + j * 12) % 360}, 90%, 62%)`
      ctx.globalAlpha = (1 - k) * 0.9
      ctx.lineWidth = 2
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.moveTo(b.x + Math.cos(a) * 10, b.y + Math.sin(a) * 10)
      ctx.lineTo(b.x + Math.cos(a) * (10 + len), b.y + Math.sin(a) * (10 + len))
      ctx.stroke()
    }
    // 扩散环 + 核心闪光
    ctx.globalAlpha = (1 - k) * 0.7
    ctx.strokeStyle = `hsl(${b.hue}, 90%, 70%)`
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.arc(b.x, b.y, 8 + ease * 90, 0, Math.PI * 2)
    ctx.stroke()
    ctx.globalAlpha = (1 - k) * (1 - k)
    ctx.fillStyle = '#ffffff'
    ctx.beginPath()
    ctx.arc(b.x, b.y, 6 * (1 - k) + 1, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.globalAlpha = 1
}

// ── 总入口 ───────────────────────────────────────────────────

/**
 * 渲染一帧（组件层 rAF 循环调用）。
 * @param ctx  目标画布 2d 上下文（已按 CSS 像素坐标绘制，DPR 由组件 scale）
 * @param data 当前分析器频域数据（0-255；空 = 无信号，各效果自动进入空闲律动）
 * @param active data 非空且含有效信号（由 getAudioSnapshot 口径传入）
 */
export function renderFx(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  mode: FxMode,
  color: string,
  data: Uint8Array,
  active: boolean,
  now: number,
  state: FxState,
  opts: FxOptions,
): void {
  const t = now / 1000
  // dt：帧间隔（ms），钳位 [0, 50] 防切后台后大跳跃；首帧 lastNow=0 时 dt=0 → 静态帧
  const dt = Math.max(0, Math.min(50, now - (state.lastNow || now) || 16.7))
  state.lastNow = now
  const e = active ? lowEnergy(data) : 0

  ctx.clearRect(0, 0, w, h)
  switch (mode) {
    case 'particles': renderParticles(ctx, w, h, color, dt, t, active, e, state); break
    case 'waterfall': renderWaterfall(ctx, w, h, color, dt, t, data, active, e, state, opts); break
    case 'planet': renderPlanet(ctx, w, h, color, t, active, e, state); break
    case 'fire': renderFire(ctx, w, h, color, dt, t, active, e, state, opts); break
    case 'butterfly': renderButterfly(ctx, w, h, color, dt, t, active, e, state); break
    case 'radar': renderRadar(ctx, w, h, color, t, active, e, state, opts, data); break
    case 'clock': renderClock(ctx, w, h, color, t, active, state, opts); break
  }
  renderBursts(ctx, now, state)
}

/** 效果中文名（可视化页卡片 / 画布角标共用） */
export const FX_LABELS: Record<FxMode, { label: string; desc: string; icon: string }> = {
  particles: { label: '粒子律动', desc: '粒子随节拍迸发漂流，带拖尾光迹', icon: 'Sparkles' },
  waterfall: { label: '瀑布流光', desc: '光流从高处坠落，速度亮度随频谱', icon: 'CloudRain' },
  planet: { label: '3D 星球', desc: '自转星球与陨石轨道，强烈空间感', icon: 'Globe' },
  fire: { label: '火焰标题', desc: '歌曲标题上方火焰闪烁随音乐', icon: 'Flame' },
  butterfly: { label: '蝴蝶飞舞', desc: '蝴蝶自由振翅游走，播放时振翅加快', icon: 'Bug' },
  radar: { label: '3D 雷达', desc: '立体雷达扫描，中心显示曲目信息', icon: 'Radar' },
  clock: { label: '粒子时钟', desc: '播放时间由粒子拼出，无播放时显示系统时间', icon: 'Clock' },
}
