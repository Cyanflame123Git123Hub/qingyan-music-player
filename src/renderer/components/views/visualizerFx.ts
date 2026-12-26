/**
 * visualizerFx - 可视化页 Canvas 动画引擎（重新设计版）
 *
 * 7 种音乐反应式效果，全部由 AnalyserNode 频域数据驱动（data 为空时自动进入
 * 「空闲律动」慢速动画，保证任何时刻画布都有生命感、永不死白）：
 * - particles  粒子律动：粒子自由漂流，节拍时向外迸发加速、带拖尾
 * - waterfall  瀑布流光：光流列向下坠落，速度与亮度跟随频谱（适合背景装饰）
 * - planet     3D 星球：自转星球 + 陨石轨道 + 外围散落陨石层 + 闪烁星空，转速与陨石/外晕随节拍呼吸
 * - fire       火焰标题：歌曲标题上方冒出火焰，闪烁随音乐
 * - butterfly  蝴蝶飞舞：蝴蝶振翅游走，播放时振翅加快
 * - radar      3D 雷达：立体扫描 + 频谱光点，中心显示当前曲目
 * - clock      歌曲倒计时：彩色大字显示歌曲剩余时间（无播放时显示系统时间）
 *
 * 交互：点击画布 → 光束爆炸（triggerBurst，颜色随机切换，16 光束 + 扩散环 + 核心闪光）。
 * 性能：渲染由组件层 requestAnimationFrame 节流至 ~30fps；全部粒子数量有界
 * （≤320），无逐帧对象分配热点（实体池常驻 FxState）。
 * 本模块纯 canvas 逻辑，零 React / 零 IPC。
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
  | 'bars'
  | 'wave'
  | 'circle'

/** 运行期效果清单（单一真源：可视化页效果卡片 / 循环切换共用） */
export const FX_MODES: FxMode[] = [
  'particles', 'waterfall', 'planet', 'fire', 'butterfly', 'radar', 'clock',
  'bars', 'wave', 'circle',
]

export interface FxOptions {
  /** 歌曲标题（火焰标题 / 雷达中心信息） */
  title?: string
  /** 歌曲剩余时间 mm:ss（驱动歌曲倒计时；缺省时显示系统时间） */
  countdownLabel?: string
  /** 瀑布列密度提示（可选） */
  barCount?: number
  /** 中性墨色（星星/粒子高光/标题/中心文字/峰值帽等中性元素）：
      随主题深浅由 themeInk 传入，深底近白 / 浅底近黑；缺省近白（深色默认，不回归） */
  ink?: string
  /** 是否深色主题（星球明暗/阴影/条纹按深浅分别调色；缺省 true） */
  dark?: boolean
  /** 减少动态效果：3D 星球呼吸幅度压至 0.3 倍（与组件层降级同口径） */
  reduceMotion?: boolean
}

/** 缺省中性墨色（深色背景）：近白，保持既有观感 */
const DEFAULT_INK = '#f3f1ff'

/** 取有效中性墨色：opts.ink 优先，否则近白（深色默认） */
function resolveInk(opts: FxOptions): string {
  return opts.ink && opts.ink.trim() ? opts.ink : DEFAULT_INK
}

/** hex → rgba(hex, alpha)；非 hex 输入原样返回（供中性元素带透明度的描边/填充） */
function withAlpha(hex: string, alpha: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex)
  if (!m) return hex
  const n = parseInt(m[1], 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`
}

interface PParticle { xn: number; yn: number; vx: number; vy: number; r: number; ph: number; white: boolean }
interface PStar { x: number; y: number; r: number; tw: number; ph: number }
interface PAsteroid { a: number; s: number }
/** §9.12 P2-C：轨道外围散落陨石（极角、径向倍率、尺寸、相位、个体景深权重） */
interface PDebris { a: number; r: number; s: number; ph: number; depth: number }
interface PFire { xn: number; yn: number; vx: number; vy: number; life: number; age: number; size: number; ph: number }
interface PButterfly { xn: number; yn: number; heading: number; seed: number; phase: number; size: number }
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
  /** §9.12 P2-C：轨道外围散落陨石层（有界 32 颗，常驻池零逐帧分配） */
  debris: PDebris[]
  planetAngle: number
  /** 平滑后的自转角速度（rad/s） */
  planetSpeed: number
  /** §9.12 P2-A：平滑后的低频呼吸包络（0–1，dt 归一化） */
  planetBreath: number
  // ④ 火焰
  fire: PFire[]
  fireAcc: number
  // ⑤ 蝴蝶
  butterflies: PButterfly[]
  // ⑥ 雷达
  sweep: number
  // 光束爆炸
  bursts: PBurst[]
  // ⑧ 经典频谱（bars 峰值包络 / wave 相位 / circle 旋转角）
  barsPeak: number[]
  barsCols: number
  wavePhase: number
  circleSpin: number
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
    debris: Array.from({ length: 32 }, () => ({
      a: Math.random() * Math.PI * 2,
      r: 2.0 + Math.random() * 0.55, // 径向倍率 [2.0, 2.55]，落在规范 [1.9, 2.6] 内且明确在 1.9 轨道外
      s: 0.6 + Math.random() * 1.1,
      ph: Math.random() * Math.PI * 2,
      depth: 0.35 + Math.random() * 0.65,
    })),
    planetAngle: 0,
    planetSpeed: 0.08,
    planetBreath: 0.5,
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
    bursts: [],
    barsPeak: [],
    barsCols: 0,
    wavePhase: 0,
    circleSpin: 0,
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
  dt: number, t: number, active: boolean, e: number, state: FxState, opts: FxOptions,
): void {
  const boost = active ? 0.4 + e * 2.6 : 0.5
  // T-可见度审核：中性高光随主题墨色（深底近白 / 浅底近黑），亮色主题下不再不可见
  const ink = resolveInk(opts)
  const inkTrail = withAlpha(ink, 0.5)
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
    ctx.strokeStyle = p.white ? inkTrail : color
    ctx.globalAlpha = p.white ? 0.45 : 0.4
    ctx.lineWidth = Math.max(1, r * 0.7)
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(x - dxx * 6, y - dyy * 6)
    ctx.lineTo(x, y)
    ctx.stroke()
    // 粒子本体（白色粒子 = 中性墨色提亮，随主题深浅）
    ctx.fillStyle = p.white ? ink : color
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
  dt: number, t: number, active: boolean, e: number, state: FxState, opts: FxOptions,
): void {
  const cx = w / 2
  const cy = h / 2
  const R = Math.min(w, h) * 0.22
  const dark = opts.dark !== false
  const ink = resolveInk(opts)

  // 自转：角速度按 dt 归一化并平滑过渡，播放时随低频能量加速，暂停时缓慢自转
  const targetSpeed = active ? 0.24 + e * 1.1 : 0.08
  state.planetSpeed += (targetSpeed - state.planetSpeed) * Math.min(1, dt / 260)
  state.planetAngle = (state.planetAngle + (state.planetSpeed * dt) / 1000) % (Math.PI * 2)

  // §9.12 P2-A：呼吸包络按 dt 归一化，播放时跟随低频能量，暂停时回落轻微空闲正弦；
  // reduceMotion 下只保留 0.3 倍幅度，避免高频闪烁与过度位移
  const breathTarget = active ? e : 0.5 + 0.5 * Math.sin(t * 1.2)
  state.planetBreath += (breathTarget - state.planetBreath) * Math.min(1, dt / 180)
  const breath = 0.5 + (state.planetBreath - 0.5) * (opts.reduceMotion ? 0.3 : 1)
  const haloBoost = dark ? 0.18 : 0.12

  // 星空（闪烁）：浅色下降低亮度，避免压过星球主体
  const starAlpha = dark ? 1 : 0.7
  for (const s of state.stars) {
    const a = starAlpha * (0.22 + 0.5 * (0.5 + 0.5 * Math.sin(t * s.tw + s.ph)))
    ctx.globalAlpha = a
    ctx.fillStyle = ink
    ctx.beginPath()
    ctx.arc(s.x * w, s.y * h, s.r, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.globalAlpha = 1

  // 陨石轨道椭圆（3D 透视：y 向压扁）
  ctx.save()
  ctx.translate(cx, cy)
  ctx.scale(1, 0.34)
  ctx.strokeStyle = withAlpha(ink, dark ? 0.18 : 0.14)
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.arc(0, 0, R * 1.9, 0, Math.PI * 2)
  ctx.stroke()
  ctx.restore()

  // 陨石沿轨道推进（dt 归一化，播放时加速）
  const oSpeed = ((active ? 0.12 * (1 + e * 3) : 0.055) * dt) / 1000
  for (const o of state.asteroids) o.a = (o.a + oSpeed) % (Math.PI * 2)
  // §9.12 P2-C：外围散落层极慢漂移（约轨道陨石角速度的 1/10，dt 归一化）
  const motionScale = opts.reduceMotion ? 0.3 : 1
  const dSpeed = (((active ? 0.014 + e * 0.02 : 0.008) * dt) / 1000) * motionScale
  for (const d of state.debris) d.a = (d.a + dSpeed * (0.6 + d.depth * 0.8)) % (Math.PI * 2)
  const or_ = R * 1.9
  const drawAsteroids = (near: boolean) => {
    for (const o of state.asteroids) {
      const isNear = Math.sin(o.a) >= 0
      if (isNear !== near) continue
      const depth = (Math.sin(o.a) + 1) / 2 // 0(远)→1(近)
      const nearWeight = 0.4 + depth * 0.6
      // 近侧强、远侧收敛以保留纵深；亮度上限夹紧防浅色过亮/脏边
      ctx.globalAlpha = Math.min(1, (near ? 0.42 : 0.16) + depth * 0.5 + breath * haloBoost * nearWeight)
      ctx.fillStyle = ink
      ctx.beginPath()
      const radius = o.s * (0.5 + depth * 0.7) * (1 + breath * 0.2 * nearWeight)
      ctx.arc(cx + Math.cos(o.a) * or_, cy + Math.sin(o.a) * or_ * 0.34, radius, 0, Math.PI * 2)
      ctx.fill()
    }
    // §9.12 P2-C：独立外围散落陨石层，复用远/近侧分层遮挡；更暗更小，不抢星球主体
    for (const d of state.debris) {
      if ((Math.sin(d.a) >= 0) !== near) continue
      const depth = ((Math.sin(d.a) + 1) / 2) * d.depth
      const nearWeight = 0.4 + depth * 0.6
      const rMul = d.r + Math.sin(t * 0.4 + d.ph) * 0.025 * motionScale
      ctx.globalAlpha = Math.min(1, (near ? 0.26 : 0.09) + depth * 0.32 + breath * haloBoost * 0.65 * nearWeight)
      ctx.fillStyle = ink
      ctx.beginPath()
      const radius = d.s * (0.45 + depth * 0.55) * (1 + breath * 0.22 * nearWeight)
      ctx.arc(cx + Math.cos(d.a) * R * rMul, cy + Math.sin(d.a) * R * rMul * 0.34, radius, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.globalAlpha = 1
  }
  // 远侧陨石先画 → 星球遮挡 → 近侧陨石，形成前后纵深
  drawAsteroids(false)

  // §9.12 P2-B：大气外晕随呼吸伸缩 5% 并微调透明度，星球本体半径不缩放（防主体晃动）
  const haloR = R * (1.28 + breath * 0.05)
  const halo = ctx.createRadialGradient(cx, cy, R * 0.92, cx, cy, haloR)
  halo.addColorStop(0, withAlpha(color, (dark ? 0.24 : 0.14) + breath * (dark ? 0.06 : 0.04)))
  halo.addColorStop(1, withAlpha(color, 0))
  ctx.fillStyle = halo
  ctx.beginPath()
  ctx.arc(cx, cy, haloR, 0, Math.PI * 2)
  ctx.fill()

  // 星球本体：深浅两套明暗色阶（浅底抬高暗面，避免黑洞感）
  const grad = ctx.createRadialGradient(cx - R * 0.35, cy - R * 0.35, R * 0.08, cx, cy, R)
  grad.addColorStop(0, shade(color, dark ? 46 : 70))
  grad.addColorStop(0.55, color)
  grad.addColorStop(1, shade(color, dark ? -120 : -55))
  ctx.fillStyle = grad
  ctx.beginPath()
  ctx.arc(cx, cy, R, 0, Math.PI * 2)
  ctx.fill()

  // 球面纹理：纬向云带 + 经向弧线随 planetAngle 在可见半球滑动，形成球体自转
  ctx.save()
  ctx.beginPath()
  ctx.arc(cx, cy, R, 0, Math.PI * 2)
  ctx.clip()
  ctx.fillStyle = withAlpha(ink, dark ? 0.12 : 0.08)
  for (let i = 0; i < 4; i++) {
    const bandY = cy - R * 0.62 + i * R * 0.4 + Math.sin(state.planetAngle + i) * R * 0.025
    ctx.beginPath()
    ctx.ellipse(cx, bandY, R * 1.05, R * (0.06 + 0.012 * (i % 2)), 0, 0, Math.PI * 2)
    ctx.fill()
  }
  // cos(lon) > 0 表示朝向观察者：投影宽度随 cos 收缩、边缘渐隐
  const meridians = 6
  ctx.lineWidth = Math.max(1, R * 0.018)
  for (let i = 0; i < meridians; i++) {
    const lon = state.planetAngle + (i * Math.PI * 2) / meridians
    const facing = Math.cos(lon)
    if (facing <= 0) continue
    const x = cx + Math.sin(lon) * R
    ctx.strokeStyle = withAlpha(ink, (dark ? 0.2 : 0.13) * facing)
    ctx.beginPath()
    ctx.ellipse(x, cy, Math.max(0.5, facing * R * 0.32), R, 0, 0, Math.PI * 2)
    ctx.stroke()
  }
  ctx.restore()

  // 夜侧阴影：深色保留深邃层次，浅色仅轻压右下角
  const shade2 = ctx.createRadialGradient(cx + R * 0.5, cy + R * 0.15, R * 0.15, cx + R * 0.35, cy, R * 1.15)
  shade2.addColorStop(0, 'rgba(0,0,0,0)')
  shade2.addColorStop(1, dark ? 'rgba(0,0,0,0.6)' : withAlpha(ink, 0.22))
  ctx.fillStyle = shade2
  ctx.beginPath()
  ctx.arc(cx, cy, R, 0, Math.PI * 2)
  ctx.fill()

  // 浅色下补一圈细描边，保证星球轮廓与浅背景分离
  if (!dark) {
    ctx.strokeStyle = withAlpha(ink, 0.14)
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.arc(cx, cy, R, 0, Math.PI * 2)
    ctx.stroke()
  }

  drawAsteroids(true)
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
  ctx.fillStyle = withAlpha(resolveInk(opts), 0.92)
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
  flap: number, angle: number, color: string, ph: number, ink: string,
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
  // 蝴蝶身体：中性墨色（随主题深浅；深底近白 / 浅底近黑），避免深藏青身体在暗色底不可见
  ctx.fillStyle = ink
  ctx.beginPath()
  ctx.ellipse(0, 0, size * 0.08, size * 0.5, 0, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}

function renderButterfly(
  ctx: CanvasRenderingContext2D, w: number, h: number, color: string,
  dt: number, t: number, active: boolean, e: number, state: FxState, opts: FxOptions,
): void {
  const flapSpeed = active ? 0.05 + e * 0.16 : 0.028
  const ink = resolveInk(opts) // 蝴蝶身体中性墨色随主题深浅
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
    drawButterfly(ctx, b.xn * w, b.yn * h, b.size, flap, b.heading + Math.PI / 2, color, b.phase, ink)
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
  // T-可见度审核：盘面/中心文字改主题感知——盘面从硬编码 emerald 绿改为跟随 accent（color），
  // 中心文字改中性墨色 ink（随主题深浅），亮色主题下不再不可见
  const ink = resolveInk(opts)

  // 盘面（3D 斜视椭圆 + 同心环 + 十字线）
  const disc = ctx.createRadialGradient(cx, cy, 0, cx, cy, R)
  disc.addColorStop(0, withAlpha(color, 0.16))
  disc.addColorStop(0.8, withAlpha(color, 0.05))
  disc.addColorStop(1, withAlpha(color, 0))
  ctx.fillStyle = disc
  ctx.save()
  ctx.translate(cx, cy)
  ctx.scale(1, squash)
  ctx.beginPath()
  ctx.arc(0, 0, R, 0, Math.PI * 2)
  ctx.fill()
  ctx.strokeStyle = withAlpha(color, 0.35)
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
  ctx.fillStyle = withAlpha(ink, 0.85)
  const label = (opts.title || '').slice(0, 20)
  ctx.fillText(active ? label : '未播放', cx, cy - 4)
  ctx.font = '10px "Segoe UI", "Microsoft YaHei", sans-serif'
  ctx.fillStyle = withAlpha(ink, 0.55)
  ctx.fillText(active ? '扫描中 · 点击触发光束' : '待机 · 点击触发光束', cx, cy + 12)
  ctx.restore()
}

// ── ⑦ 歌曲倒计时（彩色大字） ─────────────────────────────────

const pad2 = (n: number): string => String(n).padStart(2, '0')

/** 系统时间 HH:MM:SS（无播放时的兜底显示） */
function systemTimeLabel(): string {
  const d = new Date()
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}

/**
 * 歌曲倒计时时钟：
 * - 播放中：显示歌曲剩余时间（mm:ss / h:mm:ss），彩色大字 + 辉光，色相随时间流动；
 * - 无播放：显示系统时间（HH:MM:SS），色相缓慢流动。
 * 直接绘制文本（不再用粒子拼字），任意尺寸下都保持清晰，且无离屏画布与粒子池开销。
 */
function renderClock(
  ctx: CanvasRenderingContext2D, w: number, h: number, color: string,
  t: number, active: boolean, opts: FxOptions,
): void {
  const countdown = opts.countdownLabel?.trim()
  const label = countdown || systemTimeLabel()
  const isCountdown = !!countdown
  const fontOf = (size: number) => `800 ${size}px "Consolas", "SF Mono", "Menlo", monospace`

  // 字号自适应：先按字符数估算，再用实测宽度收敛，保证大字且不溢出
  let fontSize = Math.max(28, Math.min(144, (w * 0.82) / (Math.max(4, label.length) * 0.62), h * 0.46))

  ctx.save()
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = fontOf(fontSize)
  let total = ctx.measureText(label).width
  const maxW = w * 0.9
  if (total > maxW) {
    fontSize = Math.max(20, fontSize * (maxW / total))
    ctx.font = fontOf(fontSize)
    total = ctx.measureText(label).width
  }

  // 逐字符上色：色相随时间流动，形成彩色大字
  const chars = [...label]
  const widths = chars.map((c) => ctx.measureText(c).width)
  const hueBase = (t * (isCountdown ? 46 : 20)) % 360
  const y = h / 2
  let x = w / 2 - total / 2
  ctx.globalAlpha = active || isCountdown ? 1 : 0.88
  ctx.shadowBlur = fontSize * 0.38
  for (let i = 0; i < chars.length; i++) {
    const hue = (hueBase + i * 38) % 360
    ctx.fillStyle = `hsl(${hue}, 92%, ${isCountdown ? 68 : 62}%)`
    ctx.shadowColor = `hsla(${hue}, 95%, 60%, 0.85)`
    ctx.fillText(chars[i], x + widths[i] / 2, y)
    x += widths[i]
  }

  // 辅助说明：播放中显示曲名 / 无播放显示「系统时间」（中性墨色随主题深浅）
  ctx.shadowBlur = 0
  ctx.font = '600 13px "Microsoft YaHei", "Segoe UI", sans-serif'
  const ink = resolveInk(opts)
  if (isCountdown) {
    const title = (opts.title || '').trim().slice(0, 24)
    if (title) {
      ctx.globalAlpha = 0.72
      ctx.fillStyle = color
      ctx.fillText(title, w / 2, y - fontSize * 0.72)
    }
    ctx.globalAlpha = 0.55
    ctx.fillStyle = ink
    ctx.fillText('剩余时间', w / 2, y + fontSize * 0.72)
  } else {
    ctx.globalAlpha = 0.55
    ctx.fillStyle = ink
    ctx.fillText('系统时间', w / 2, y + fontSize * 0.72)
  }
  ctx.restore()
}

// ── 经典频谱重建（T12：bars 峰值包络 / wave 镜像波形 / circle 圆环频谱） ────

/** 频谱列数（随宽度自适应，有上限），供 bars/wave/circle 共用 */
function specCols(w: number, h: number): number {
  void h
  return Math.max(24, Math.min(64, Math.round(w / 18)))
}

/** 从频域数据取前 n 列采样（0-1）；无数据时返回 0 数组（引擎自行走空闲律动） */
function specBins(data: Uint8Array, n: number): number[] {
  const out = new Array<number>(n)
  const m = data.length
  if (m === 0) {
    for (let i = 0; i < n; i++) out[i] = 0
    return out
  }
  const span = Math.max(1, Math.floor(m * 0.6))
  for (let i = 0; i < n; i++) {
    const idx = Math.min(span - 1, Math.round((i / (n - 1)) * span))
    out[i] = data[idx] / 255
  }
  return out
}

/** 颜色发光（rgba，基于 hex；非 hex 输入降级） */
function hexGlow(hex: string): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex)
  if (!m) return 'rgba(124,108,240,0.10)'
  const n = parseInt(m[1], 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, 0.10)`
}

/** 圆角矩形（上圆角，下平；柱体用） */
function roundBar(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, w / 2, h)
  ctx.beginPath()
  ctx.moveTo(x + rr, y)
  ctx.arcTo(x + w, y, x + w, y + h, rr)
  ctx.lineTo(x + w, y + h)
  ctx.lineTo(x, y + h)
  ctx.arcTo(x, y, x + w, y, rr)
  ctx.closePath()
  ctx.fill()
}

/** bars：圆角柱频谱 + 峰值包络（向下回落） */
function renderBars(
  ctx: CanvasRenderingContext2D, w: number, h: number, color: string,
  dt: number, t: number, data: Uint8Array, active: boolean, e: number, state: FxState, opts: FxOptions,
): void {
  const bins = opts.barCount ? Math.min(64, opts.barCount) : specCols(w, h)
  const f = dt / 33.3
  const ink = resolveInk(opts) // T-可见度审核：峰值帽/低频高亮改中性墨色（随主题深浅）
  const peakFloor = 0.04
  if (state.barsPeak.length !== bins) {
    state.barsCols = bins
    state.barsPeak = new Array<number>(bins).fill(peakFloor)
  }
  const values = specBins(data, bins)
  const gap = Math.max(2, w / (bins * 4))
  const barW = (w - gap * (bins + 1)) / bins
  const base = h * 0.82
  const idle = !active
  for (let i = 0; i < bins; i++) {
    const v = idle ? 0.06 + 0.05 * Math.sin(t * 1.1 + i * 0.35) : values[i]
    const barH = Math.max(2, v * base)
    const x = gap + i * (barW + gap)
    const grad = ctx.createLinearGradient(0, base, 0, base - barH)
    grad.addColorStop(0, color)
    grad.addColorStop(1, shade(color, 55))
    ctx.fillStyle = grad
    ctx.globalAlpha = 0.9
    roundBar(ctx, x, base - barH, barW, barH, Math.min(barW / 2, 5))
    // 峰值帽：跟随上升、缓慢回落
    let pk = state.barsPeak[i]
    if (v >= pk) pk = v
    else pk = Math.max(peakFloor, pk * 0.92 - 0.004 * f)
    state.barsPeak[i] = pk
    const pkH = Math.max(2, state.barsPeak[i] * base)
    ctx.globalAlpha = 0.5
    ctx.fillStyle = ink
    ctx.fillRect(x, base - pkH - 3, barW, 2)
    // 低频能量高亮：最左 4 根随节拍微提亮
    if (i < 4 && active && e > 0.05) {
      ctx.globalAlpha = e * 0.35
      ctx.fillStyle = ink
      roundBar(ctx, x, base - barH, barW, barH, Math.min(barW / 2, 5))
    }
  }
  ctx.globalAlpha = 1
}

/** wave：镜像波形（中线对称，发光描边） */
function renderWave(
  ctx: CanvasRenderingContext2D, w: number, h: number, color: string,
  dt: number, data: Uint8Array, active: boolean, state: FxState, opts: FxOptions,
): void {
  const bins = opts.barCount ? Math.min(64, opts.barCount) : specCols(w, h)
  const values = specBins(data, bins)
  const idle = !active
  const f = dt / 33.3
  const mid = h / 2
  const amp = h * 0.32
  state.wavePhase += (idle ? 0.4 : 1.6) * f * 0.02
  const band = ctx.createLinearGradient(0, mid - amp, 0, mid + amp)
  band.addColorStop(0, 'rgba(0,0,0,0)')
  band.addColorStop(0.5, hexGlow(color))
  band.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = band
  ctx.fillRect(0, mid - amp, w, amp * 2)
  const pts: Array<[number, number]> = []
  for (let i = 0; i < bins; i++) {
    const v = idle ? 0.12 + 0.1 * Math.sin(state.wavePhase * 2 + i * 0.4) : values[i]
    const x = (i / (bins - 1)) * w
    pts.push([x, v * amp])
  }
  const drawWave = (flip: 1 | -1) => {
    ctx.beginPath()
    ctx.moveTo(0, mid)
    for (let i = 0; i < pts.length; i++) ctx.lineTo(pts[i][0], mid - flip * pts[i][1])
    ctx.lineTo(w, mid)
    ctx.strokeStyle = color
    ctx.lineWidth = 2.2
    ctx.globalAlpha = 0.85
    ctx.stroke()
    ctx.lineTo(w, mid)
    ctx.lineTo(0, mid)
    ctx.closePath()
    ctx.globalAlpha = 0.12
    ctx.fillStyle = color
    ctx.fill()
  }
  drawWave(1)
  drawWave(-1)
  ctx.globalAlpha = 1
}

/** circle：圆环频谱（径向柱 + 中心辉光，随节拍旋转） */
function renderCircle(
  ctx: CanvasRenderingContext2D, w: number, h: number, color: string,
  _dt: number, t: number, data: Uint8Array, active: boolean, e: number, state: FxState, opts: FxOptions,
): void {
  const bins = Math.max(36, Math.min(90, opts.barCount ? opts.barCount : Math.round(Math.min(w, h) / 8)))
  const cx = w / 2
  const cy = h / 2
  const R0 = Math.min(w, h) * 0.2
  const Rmax = Math.min(w, h) * 0.42
  state.circleSpin += active ? 0.01 + e * 0.03 : 0.004
  const values = specBins(data, bins)
  const idle = !active
  const pulse = active ? 0.6 + e * 0.4 : 0.6 + 0.2 * Math.sin(t * 1.2)
  const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, R0 * pulse)
  core.addColorStop(0, hexGlow(color))
  core.addColorStop(0.7, 'rgba(0,0,0,0)')
  ctx.fillStyle = core
  ctx.beginPath()
  ctx.arc(cx, cy, R0 * pulse * 1.6, 0, Math.PI * 2)
  ctx.fill()
  ctx.save()
  ctx.translate(cx, cy)
  ctx.rotate(state.circleSpin)
  for (let i = 0; i < bins; i++) {
    const a = (i / bins) * Math.PI * 2
    const v = idle ? 0.08 + 0.05 * Math.sin(t * 1.1 + i * 0.4) : values[i]
    const len = R0 + v * (Rmax - R0)
    ctx.strokeStyle = color
    ctx.lineWidth = 2
    ctx.globalAlpha = 0.3 + v * 0.6
    ctx.beginPath()
    ctx.moveTo(Math.cos(a) * R0, Math.sin(a) * R0)
    ctx.lineTo(Math.cos(a) * len, Math.sin(a) * len)
    ctx.stroke()
  }
  ctx.globalAlpha = 0.5
  ctx.strokeStyle = color
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.arc(0, 0, R0, 0, Math.PI * 2)
  ctx.stroke()
  ctx.restore()
  ctx.globalAlpha = 1
}

// ── 光束爆炸（点击交互，所有效果层上方叠加） ─────────────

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
    case 'particles': renderParticles(ctx, w, h, color, dt, t, active, e, state, opts); break
    case 'waterfall': renderWaterfall(ctx, w, h, color, dt, t, data, active, e, state, opts); break
    case 'planet': renderPlanet(ctx, w, h, color, dt, t, active, e, state, opts); break
    case 'fire': renderFire(ctx, w, h, color, dt, t, active, e, state, opts); break
    case 'butterfly': renderButterfly(ctx, w, h, color, dt, t, active, e, state, opts); break
    case 'radar': renderRadar(ctx, w, h, color, t, active, e, state, opts, data); break
    case 'clock': renderClock(ctx, w, h, color, t, active, opts); break
    case 'bars': renderBars(ctx, w, h, color, dt, t, data, active, e, state, opts); break
    case 'wave': renderWave(ctx, w, h, color, dt, data, active, state, opts); break
    case 'circle': renderCircle(ctx, w, h, color, dt, t, data, active, e, state, opts); break
  }
  renderBursts(ctx, now, state)
}

/** 效果中文名（可视化页卡片 / 画布角标共用） */
export const FX_LABELS: Record<FxMode, { label: string; desc: string; icon: string; group: 'classic' | 'fx' }> = {
  particles: { label: '粒子律动', desc: '粒子随节拍迸发漂流，带拖尾光迹', icon: 'Sparkles', group: 'fx' },
  waterfall: { label: '瀑布流光', desc: '光流从高处坠落，速度亮度随频谱', icon: 'CloudRain', group: 'fx' },
  planet: { label: '3D 星球', desc: '自转星球与陨石轨道随节奏呼吸，强烈空间感', icon: 'Globe', group: 'fx' },
  fire: { label: '火焰标题', desc: '歌曲标题上方火焰闪烁随音乐', icon: 'Flame', group: 'fx' },
  butterfly: { label: '蝴蝶飞舞', desc: '蝴蝶自由振翅游走，播放时振翅加快', icon: 'Bug', group: 'fx' },
  radar: { label: '3D 雷达', desc: '立体雷达扫描，中心显示曲目信息', icon: 'Radar', group: 'fx' },
  clock: { label: '歌曲倒计时', desc: '彩色大字倒计时显示歌曲剩余时间，无播放时显示系统时间', icon: 'Clock', group: 'fx' },
  bars: { label: '经典频谱柱', desc: '圆角柱状频谱 + 峰值包络帽，复古经典', icon: 'BarChart3', group: 'classic' },
  wave: { label: '镜像波形', desc: '中线对称发光波形，随音乐起伏', icon: 'Waves', group: 'classic' },
  circle: { label: '圆环频谱', desc: '径向圆环柱随节拍旋转，中心辉光呼吸', icon: 'Disc', group: 'classic' },
}
