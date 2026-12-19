/**
 * SpectrumVisualizer - 频谱可视化组件
 *
 * 支持 3 种可视化模式（双击切换）：
 * - bars    : 经典柱状频谱（默认）
 * - wave    : 波形震荡曲线
 * - circle  : 圆形辐射扩散效果
 *
 * 双击画布可循环切换模式，模式偏好持久化到 uiStore
 */

import React, { useEffect, useRef, useCallback } from 'react'
import { getAudioService } from '@/stores/audioStore'
import { useUIStore, type SpectrumMode } from '@/stores/uiStore'
import { Icon } from '@/components/Icon'

interface SpectrumVisualizerProps {
  /** 画布高度：数字（px）或任意 CSS 长度（如 'clamp(180px, 32vh, 320px)'，多端自适应） */
  height?: number | string
  barCount?: number
  color?: string
  backgroundColor?: string
  style?: React.CSSProperties
  /** 歌曲已加载但处于暂停态：显示「已暂停」状态徽章（交互反馈） */
  paused?: boolean
  /** 是否渲染 chrome（模式徽章 / 暂停徽章 / 双击提示）。作背景层时传 false 隐藏全部装饰 UI，只留纯频谱 */
  chrome?: boolean
  /** 画布指针事件：背景层传 'none'，避免拦截下层交互 */
  pointerEvents?: 'auto' | 'none'
  /** 画布 aria-label（默认「频谱可视化」；全局背景层传「频谱背景」以区分两个同型画布，避免选择器/读屏歧义） */
  ariaLabel?: string
}

// ─────────────────────────────────────────────────────────────────────────────
// 绘制引擎
// ─────────────────────────────────────────────────────────────────────────────

/** 分析器数据摘要（避免在 draw 中重复调用 getAnalyserData） */
interface AudioSnapshot {
  dataArray: Uint8Array
  waveArray: Uint8Array
  isEmpty: boolean
}

/** 非波形模式 / 无分析器时共用的空缓冲，避免每帧分配零长数组 */
const EMPTY_AUDIO_DATA = new Uint8Array(0)

/** 判断分析器是否有有效信号：提前退出循环，避免 every(callback) 每帧新建闭包 */
function hasAudioSignal(data: Uint8Array): boolean {
  for (let i = 0; i < data.length; i++) {
    if (data[i] >= 2) return true
  }
  return false
}

function getAudioSnapshot(mode: SpectrumMode): AudioSnapshot {
  const svc = getAudioService()
  if (!svc) return { dataArray: EMPTY_AUDIO_DATA, waveArray: EMPTY_AUDIO_DATA, isEmpty: true }
  // 仅调用当前模式实际需要的分析器方法，wave 模式用 waveArray，其他用 dataArray
  // 但 isEmpty 检查需要 dataArray，所以优先取 dataArray
  const dataArray = svc.getAnalyserData()
  const isEmpty = dataArray.length === 0 || !hasAudioSignal(dataArray)
  // 仅在 wave 模式下才获取波形数据，避免不必要的 GPU/CPU 开销
  const waveArray = mode === 'wave' ? svc.getWaveformData() : EMPTY_AUDIO_DATA
  return { dataArray, waveArray, isEmpty }
}

/** 柱体渐变缓存：键为量化后的柱高，画布高度/颜色不变时跨帧复用 */
interface BarGradientCache {
  height: number
  color: string
  map: Map<number, CanvasGradient>
}

function drawBars(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  data: Uint8Array,
  barCount: number,
  color: string,
  cache: BarGradientCache
) {
  // 画布高度或颜色变化时，已缓存的渐变（坐标与颜色都与之相关）整体失效
  if (cache.height !== h || cache.color !== color) {
    cache.map.clear()
    cache.height = h
    cache.color = color
  }

  const barWidth = w / barCount
  const step = Math.max(1, Math.floor(data.length / barCount))

  for (let i = 0; i < barCount; i++) {
    const value = data[i * step] / 255
    const barHeight = Math.max(2, value * h * 0.92)
    const x = i * barWidth
    const y = h - barHeight

    // 渐变柱体：竖直渐变（x0 === x1）的色彩只取决于纵向位置，与横向无关，
    // 因此柱高相同（量化到 1px）的柱体可共用同一个渐变对象，
    // 避免每柱体每帧 createLinearGradient + 三次 addColorStop 造成的对象垃圾
    const bucket = Math.round(barHeight)
    let gradient = cache.map.get(bucket)
    if (!gradient) {
      gradient = ctx.createLinearGradient(x, h, x, h - bucket)
      gradient.addColorStop(0, color + '44')
      gradient.addColorStop(0.6, color + 'AA')
      gradient.addColorStop(1, color)
      cache.map.set(bucket, gradient)
    }

    ctx.fillStyle = gradient
    // 圆角矩形柱体
    const r = Math.min(2, barWidth / 2 - 1)
    ctx.beginPath()
    ctx.moveTo(x + 1, h)
    ctx.lineTo(x + 1, y + r)
    ctx.quadraticCurveTo(x + 1, y, x + 1 + r, y)
    ctx.lineTo(x + barWidth - 2 - r, y)
    ctx.quadraticCurveTo(x + barWidth - 2, y, x + barWidth - 2, y + r)
    ctx.lineTo(x + barWidth - 2, h)
    ctx.closePath()
    ctx.fill()

    // 顶部光点
    if (value > 0.15) {
      ctx.beginPath()
      ctx.arc(x + barWidth / 2, y - 3, 2.5, 0, Math.PI * 2)
      ctx.fillStyle = color
      ctx.globalAlpha = value
      ctx.fill()
      ctx.globalAlpha = 1
    }
  }
}

function drawWave(ctx: CanvasRenderingContext2D, w: number, h: number, data: Uint8Array, color: string) {
  const sliceWidth = w / data.length
  ctx.lineWidth = 2
  ctx.strokeStyle = color
  ctx.shadowColor = color
  ctx.shadowBlur = 8
  ctx.beginPath()

  for (let i = 0; i < data.length; i++) {
    const v = data[i] / 128.0 // 0~2
    const y = (v * h) / 2
    const x = i * sliceWidth
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }
  ctx.stroke()
  ctx.shadowBlur = 0

  // 镜像下半部分（对称波形）
  ctx.globalAlpha = 0.3
  ctx.beginPath()
  for (let i = 0; i < data.length; i++) {
    const v = data[i] / 128.0
    const y = h - (v * h) / 2
    const x = i * sliceWidth
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }
  ctx.stroke()
  ctx.globalAlpha = 1
}

/** 圆形模式中心渐变缓存：键为量化尺寸+颜色，避免每帧 createRadialGradient */
interface CenterGradCache {
  w: number
  h: number
  color: string
  grad: CanvasGradient | null
}

function drawCircle(ctx: CanvasRenderingContext2D, w: number, h: number, data: Uint8Array, color: string, gradCache?: CenterGradCache) {
  const cx = w / 2
  const cy = h / 2
  const baseRadius = Math.min(w, h) * 0.28
  const maxAmplitude = baseRadius * 0.7
  const barCount = Math.min(data.length, 128)
  const step = Math.max(1, Math.floor(data.length / barCount))

  // 内圈基础圆
  ctx.beginPath()
  ctx.arc(cx, cy, baseRadius, 0, Math.PI * 2)
  ctx.strokeStyle = color + '22'
  ctx.lineWidth = 1
  ctx.stroke()

  // 辐射柱体
  for (let i = 0; i < barCount; i++) {
    const value = data[i * step] / 255
    const angle = (i / barCount) * Math.PI * 2 - Math.PI / 2
    const barLen = Math.max(2, value * maxAmplitude)

    const x1 = cx + Math.cos(angle) * baseRadius
    const y1 = cy + Math.sin(angle) * baseRadius
    const x2 = cx + Math.cos(angle) * (baseRadius + barLen)
    const y2 = cy + Math.sin(angle) * (baseRadius + barLen)

    ctx.beginPath()
    ctx.moveTo(x1, y1)
    ctx.lineTo(x2, y2)
    ctx.strokeStyle = color
    ctx.globalAlpha = 0.4 + value * 0.6
    ctx.lineWidth = Math.max(1.5, (Math.PI * 2 * baseRadius) / barCount * 0.6)
    ctx.lineCap = 'round'
    ctx.stroke()
    ctx.globalAlpha = 1
  }

  // 中心渐变圆（尺寸/颜色不变时复用缓存渐变对象）
  let centerGrad: CanvasGradient
  if (gradCache && gradCache.w === w && gradCache.h === h && gradCache.color === color && gradCache.grad) {
    centerGrad = gradCache.grad
  } else {
    centerGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, baseRadius * 0.6)
    centerGrad.addColorStop(0, color + '33')
    centerGrad.addColorStop(1, 'transparent')
    if (gradCache) {
      gradCache.w = w
      gradCache.h = h
      gradCache.color = color
      gradCache.grad = centerGrad
    }
  }
  ctx.beginPath()
  ctx.arc(cx, cy, baseRadius * 0.6, 0, Math.PI * 2)
  ctx.fillStyle = centerGrad
  ctx.fill()
}

// ─────────────────────────────────────────────────────────────────────────────
// 组件
// ─────────────────────────────────────────────────────────────────────────────

const MODE_LABELS: Record<SpectrumMode, string> = {
  bars: '柱状频谱',
  wave: '波形曲线',
  circle: '圆形辐射',
}

/**
 * 空闲氛围律动（治本"空白"）：无音频信号（未播放 / 暂停 / 跨源 taint 分析器无数据）时，
 * 不再只画一条肉眼几乎不可见的静默基线，而是按当前模式画一段幅值克制、缓慢呼吸的
 * 伪频谱动画，让可视化区域"永不死白"、始终有生命感。幅值仅为真实频谱的一小部分，
 * 不会误导用户以为正在播放。reduced-motion 下退化为静态基线（可访问性）。
 */
function drawAmbient(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  color: string,
  mode: SpectrumMode,
  barCount: number,
  now: number
) {
  const tSec = now / 1000

  if (mode === 'wave') {
    ctx.lineWidth = 2
    ctx.strokeStyle = color
    ctx.globalAlpha = 0.5
    ctx.beginPath()
    const amp = h * 0.12
    for (let x = 0; x <= w; x += 2) {
      const phase = x * 0.02 + tSec * 1.2
      const y = h / 2 + Math.sin(phase) * amp * (0.6 + 0.4 * Math.sin(tSec * 0.7 + x * 0.005))
      if (x === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    }
    ctx.stroke()
    ctx.globalAlpha = 1
    return
  }

  if (mode === 'circle') {
    const cx = w / 2
    const cy = h / 2
    const baseRadius = Math.min(w, h) * 0.24
    ctx.strokeStyle = color + '55'
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.arc(cx, cy, baseRadius, 0, Math.PI * 2)
    ctx.stroke()
    const bars = 64
    for (let i = 0; i < bars; i++) {
      const angle = (i / bars) * Math.PI * 2 - Math.PI / 2
      const wobble = 0.5 + 0.5 * Math.sin(tSec * 1.5 + i * 0.5)
      const len = baseRadius * 0.35 * wobble
      ctx.beginPath()
      ctx.moveTo(cx + Math.cos(angle) * baseRadius, cy + Math.sin(angle) * baseRadius)
      ctx.lineTo(cx + Math.cos(angle) * (baseRadius + len), cy + Math.sin(angle) * (baseRadius + len))
      ctx.strokeStyle = color
      ctx.globalAlpha = 0.3
      ctx.lineWidth = 2
      ctx.lineCap = 'round'
      ctx.stroke()
    }
    ctx.globalAlpha = 1
    return
  }

  // 默认 bars：多正弦叠加出有机起伏，幅值克制（真实频谱的一小部分）
  const barWidth = w / barCount
  ctx.fillStyle = color + '55'
  for (let i = 0; i < barCount; i++) {
    const x = i * barWidth
    const v = 0.14 + 0.11 * Math.sin(tSec * 0.9 + i * 0.4) + 0.06 * Math.sin(tSec * 2.1 + i * 1.3)
    const barHeight = Math.max(2, v * h * 0.5)
    ctx.fillRect(x + 1, h - barHeight, Math.max(1, barWidth - 2), barHeight)
  }
}

export const SpectrumVisualizer = React.memo(function SpectrumVisualizer({
  height = 200,
  barCount = 64,
  // 兜底默认值与 :root --accent 默认保持一致；实际由调用方传入 accentColor 覆盖
  color = '#7c6cf0',
  backgroundColor = 'transparent',
  style,
  paused = false,
  chrome = true,
  pointerEvents = 'auto',
  ariaLabel = '频谱可视化',
}: SpectrumVisualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const animFrameRef = useRef<number>(0)
  const mode = useUIStore((s) => s.spectrumMode)
  const hintDismissed = useUIStore((s) => s.spectrumHintDismissed)
  const cycleMode = useUIStore((s) => s.cycleSpectrumMode)
  const lastDrawTime = useRef<number>(0)
  /** 柱体渐变缓存（跨帧复用，见 drawBars） */
  const gradientCacheRef = useRef<BarGradientCache>({ height: 0, color: '', map: new Map() })
  /** 圆形模式中心渐变缓存（跨帧复用，见 drawCircle） */
  const centerGradCacheRef = useRef<CenterGradCache>({ w: 0, h: 0, color: '', grad: null })
  /** 静音基线签名：签名未变时不重复绘制静态基线，降低缓冲期无效重绘 */
  const baselineSignatureRef = useRef<string>('')
  /** 离屏暂停：画布不在视口内时跳过绘制与 rAF 调度（大数据量下省 GPU/CPU） */
  const visibleRef = useRef(true)

  const draw = useCallback(() => {
    // 离屏跳过：不绘制也不排下一帧；重新进入视口时由 IntersectionObserver 恢复
    if (!visibleRef.current) return
    const now = performance.now()
    // 节流到 ~30fps（足够流畅且节省 GPU）
    if (now - lastDrawTime.current < 33) {
      animFrameRef.current = requestAnimationFrame(draw)
      return
    }
    lastDrawTime.current = now

    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const rect = canvas.getBoundingClientRect()
    const w = rect.width
    const h = rect.height

    ctx.clearRect(0, 0, w, h)

    // 获取最新音频数据（只在实际绘制时获取，避免高频调用）
    const snap = getAudioSnapshot(mode)

    // prefers-reduced-motion：绘制静态帧（非循环动画），暂停时冻结最后一帧
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reducedMotion) {
      // reduced-motion 切换会改变渲染策略，显式失效基线签名
      baselineSignatureRef.current = ''
      if (snap.isEmpty) {
        ctx.fillStyle = color + '22'
        ctx.fillRect(w * 0.1, h / 2, w * 0.8, 1.5)
      } else {
        switch (mode) {
          case 'bars': drawBars(ctx, w, h, snap.dataArray, barCount, color, gradientCacheRef.current); break
          case 'wave': drawWave(ctx, w, h, snap.waveArray.length > 0 ? snap.waveArray : snap.dataArray, color); break
          case 'circle': drawCircle(ctx, w, h, snap.dataArray, color, centerGradCacheRef.current); break
        }
      }
      // 不请求下一帧；数据或模式变化时 effect 会重新触发
      return
    }

    if (snap.isEmpty) {
      // 静止 / 无信号：画一段克制的空闲伪律动（drawAmbient），让可视化区域永不死白；
      // 每帧重绘（数据持续变化），无需基线签名缓存
      drawAmbient(ctx, w, h, color, mode, barCount, now)
      animFrameRef.current = requestAnimationFrame(draw)
      return
    }

    // 有信号时必须清空基线签名：下一次静音时才能重新绘制基线
    baselineSignatureRef.current = ''
    switch (mode) {
      case 'bars':
        drawBars(ctx, w, h, snap.dataArray, barCount, color, gradientCacheRef.current)
        break
      case 'wave':
        drawWave(ctx, w, h, snap.waveArray.length > 0 ? snap.waveArray : snap.dataArray, color)
        break
      case 'circle':
        drawCircle(ctx, w, h, snap.dataArray, color, centerGradCacheRef.current)
        break
    }

    animFrameRef.current = requestAnimationFrame(draw)
  }, [mode, barCount, color])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    const resize = () => {
      // 画布尺寸变化后基线坐标失效，下一次静音必须重绘
      baselineSignatureRef.current = ''
      const rect = canvas.getBoundingClientRect()
      canvas.width = rect.width * window.devicePixelRatio
      canvas.height = rect.height * window.devicePixelRatio
      const ctx = canvas.getContext('2d')
      ctx?.scale(window.devicePixelRatio, window.devicePixelRatio)
    }

    resize()

    // 使用 ResizeObserver 监听容器尺寸变化（比 window.resize 更精确）
    const resizeObserver = new ResizeObserver(resize)
    const container = canvas.parentElement
    if (container) resizeObserver.observe(container)

    // 离屏暂停：画布滚出视口时停排帧，回到视口时恢复（大数据量场景省 GPU/CPU）
    const visibilityObserver = new IntersectionObserver((entries) => {
      const nowVisible = entries[0]?.isIntersecting ?? true
      if (nowVisible && !visibleRef.current) {
        visibleRef.current = true
        animFrameRef.current = requestAnimationFrame(draw)
      } else if (!nowVisible) {
        visibleRef.current = false
        cancelAnimationFrame(animFrameRef.current)
      }
    }, { threshold: 0.01 })
    visibilityObserver.observe(canvas)

    animFrameRef.current = requestAnimationFrame(draw)

    return () => {
      cancelAnimationFrame(animFrameRef.current)
      resizeObserver.disconnect()
      visibilityObserver.disconnect()
      // 注：尺寸监听走 ResizeObserver（resize 函数本身不再挂 window，无监听可移除）
    }
  }, [draw])

  const handleDoubleClick = useCallback(() => {
    cycleMode()
  }, [cycleMode])

  // 模式切换提示（首次使用时显示，2.5s 后消失）
  const modeLabel = MODE_LABELS[mode]

  return (
    <div style={{ position: 'relative', width: '100%', borderRadius: 12, overflow: 'hidden', ...style }}>
      <canvas
        ref={canvasRef}
        style={{
          width: '100%',
          height,
          display: 'block',
          cursor: chrome ? 'pointer' : 'default',
          borderRadius: 12,
          background: backgroundColor,
          pointerEvents,
        }}
        onDoubleClick={chrome ? handleDoubleClick : undefined}
        title={chrome ? `双击切换频谱模式（当前：${modeLabel}）` : undefined}
        aria-label={ariaLabel}
        role="img"
      />
      {/* 悬浮提示 */}
      {chrome && !hintDismissed && (
        <div
          style={{
            position: 'absolute',
            bottom: 8,
            left: '50%',
            transform: 'translateX(-50%)',
            background: 'var(--glass-strong)',
            backdropFilter: 'blur(var(--blur-sm))',
            color: 'var(--text-secondary)',
            fontSize: 'var(--fs-xs)',
            padding: '4px 10px',
            borderRadius: 12,
            pointerEvents: 'none',
            whiteSpace: 'nowrap',
            animation: 'fadeIn 0.3s ease',
          }}
        >
          双击切换模式
        </div>
      )}
      {/* 当前模式标签（右上角半透明徽章） */}
      {chrome && (
      <div
        style={{
          position: 'absolute',
          top: 8,
          right: 10,
          background: 'var(--glass-panel)',
          backdropFilter: 'blur(var(--blur-sm))',
          color: color,
          fontSize: 'var(--fs-xs)',
          fontWeight: 600,
          padding: '2px 8px',
          borderRadius: 10,
          pointerEvents: 'none',
          letterSpacing: '0.04em',
          opacity: 0.85,
        }}
      >
        {modeLabel}
      </div>
      )}
      {/* 暂停态徽章（歌曲已加载但未播放时的状态反馈） */}
      {chrome && paused && (
        <div
          style={{
            position: 'absolute',
            top: 8,
            left: 10,
            background: 'var(--glass-panel)',
            backdropFilter: 'blur(var(--blur-sm))',
            color: 'var(--text-secondary)',
            fontSize: 'var(--fs-xs)',
            fontWeight: 600,
            padding: '2px 8px',
            borderRadius: 10,
            pointerEvents: 'none',
            letterSpacing: '0.04em',
            opacity: 0.85,
            display: 'flex',
            alignItems: 'center',
            gap: 4,
          }}
        >
          <Icon name="Pause" size="xs" />
          已暂停
        </div>
      )}
    </div>
  )
})

export default SpectrumVisualizer
