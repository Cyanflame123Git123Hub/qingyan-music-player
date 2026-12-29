/**
 * SpectrumVisualizer - 可视化画布组件（薄壳）
 *
 * 渲染引擎在 ./visualizerFx（7 种音乐反应式 Canvas 动画 + 点击光束爆炸）：
 * 本组件只负责 React 生命周期 —— rAF 循环（~30fps 节流）、离屏暂停、
 * DPR 适配、交互（双击切换效果 / 单击触发光束爆炸）。
 * 画布内不绘制任何角标 / 名称 / 提示文案：当前状态与效果名称由页头与效果卡片承载，
 * 避免与页面 UI 重复。
 *
 * 模式（双击循环切换，持久化到 uiStore.spectrumMode）：
 * particles 粒子律动 / waterfall 瀑布流光 / planet 3D 星球 / fire 火焰标题 /
 * butterfly 蝴蝶飞舞 / radar 3D 雷达 / clock 歌曲倒计时
 *
 * 无信号（未播放 / 暂停 / mpv 实时频谱分析关闭）时各效果自动进入「装饰态空闲律动」，
 * 画布永不死白；颜色跟随主题 accentColor。数据统一来自 getAudioService().getAnalyserData()
 * （E2：mpv 引擎下由主进程 SpectrumBridge 推送 128 频点帧，旧引擎下由 AnalyserNode 提供）。
 */

import React, { useEffect, useRef, useCallback } from 'react'
import { getAudioService, useAudioStore } from '@/stores/audioStore'
import { useUIStore, type SpectrumMode } from '@/stores/uiStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { themeInk, resolveTheme } from '@/theme/themeInk'
import {
  createFxState,
  renderFx,
  triggerBurst,
  hasAudioSignal,
  type FxState,
  type FxOptions,
} from './visualizerFx'

interface SpectrumVisualizerProps {
  /** 画布高度：数字（px）或任意 CSS 长度（如 'clamp(180px, 32vh, 320px)'，多端自适应） */
  height?: number | string
  barCount?: number
  color?: string
  backgroundColor?: string
  style?: React.CSSProperties
  /**
   * 挂起绘制（桌面背景专用）：主界面在前台时壁纸层暂停渲染，
   * 避免同一时刻两个窗口同时绘制频谱抢占 GPU（表现为主界面卡顿）。
   */
  suspend?: boolean
  /** 画布指针事件：背景层传 'none'，避免拦截下层交互（同时禁用点击 / 双击交互） */
  pointerEvents?: 'auto' | 'none'
  /** 画布 aria-label（默认「频谱可视化」；全局背景层传「频谱背景」以区分两个同型画布） */
  ariaLabel?: string
}

// 非播放 / 无分析器时共用的空缓冲（避免每帧分配）
const EMPTY_AUDIO_DATA = new Uint8Array(0)

/** 倒计时格式化：h:mm:ss（≥1 小时）或 mm:ss；分钟补零，保证大字排版稳定 */
function formatCountdown(totalSeconds: number): string {
  const s = Math.max(0, Math.ceil(totalSeconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const mm = String(m).padStart(2, '0')
  const ss = String(sec).padStart(2, '0')
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

/** 当前帧音频快照：频域数据 + 是否有效信号（空缓冲 / 全静默 → active=false） */
function getAudioSnapshot(): { data: Uint8Array; active: boolean } {
  const svc = getAudioService()
  if (!svc) return { data: EMPTY_AUDIO_DATA, active: false }
  const data = svc.getAnalyserData()
  return { data, active: data.length > 0 && hasAudioSignal(data) }
}

export const SpectrumVisualizer = React.memo(function SpectrumVisualizer({
  height = 200,
  barCount = 64,
  // 兜底默认值与 :root --accent 默认保持一致；实际由调用方传入 accentColor 覆盖
  color = '#7c6cf0',
  backgroundColor = 'transparent',
  style,
  suspend = false,
  pointerEvents = 'auto',
  ariaLabel = '频谱可视化',
}: SpectrumVisualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const animFrameRef = useRef<number>(0)
  /** 引擎状态池（挂载时创建，跨帧复用，无逐帧分配） */
  const fxStateRef = useRef<FxState | null>(null)
  /** 离屏暂停：画布不在视口内时跳过绘制与 rAF 调度（省 GPU/CPU） */
  const visibleRef = useRef(true)
  /** 挂起绘制（桌面背景在主界面为前台时）：跳过绘制并停排帧，恢复时重新起循环 */
  const suspendRef = useRef(suspend)
  const prevSuspendRef = useRef(suspend)
  const lastDrawTime = useRef(0)
  /** 引擎选项 ref（标题 / 时间标签 / 列密度）：变化只更新 ref，不重启 rAF 循环 */
  const optsRef = useRef<FxOptions>({})

  const mode: SpectrumMode = useUIStore((s) => s.spectrumMode)
  const cycleMode = useUIStore((s) => s.cycleSpectrumMode)
  const currentSong = useAudioStore((s) => s.currentSong)
  const isPlaying = useAudioStore((s) => s.isPlaying)
  const duration = useAudioStore((s) => s.duration)
  // 秒级粒度（倒计时标签）：currentTime 每帧变化，若直接订阅会让全局背景层每帧重渲染；
  // 取整后同秒内不变，zustand 原始值比较 → 每秒至多一次重渲染
  const currentTimeSec = useAudioStore((s) => Math.floor(s.currentTime))
  // 应用内「减少动态效果」开关（默认跟随系统，可在设置中覆盖）
  const reduceMotion = useSettingsStore((s) => s.reduceMotion)
  // T-可见度审核：中性墨色随主题深浅（深底近白 / 浅底近黑），亮色主题下引擎中性元素保持可读
  const theme = useSettingsStore((s) => s.theme)

  // 引擎选项：火焰标题 / 雷达中心显示曲目名，歌曲倒计时显示剩余时间（每秒粒度更新）；
  // ink 随主题切换重算（ref 更新不重启 rAF，下一帧自动生效）
  useEffect(() => {
    const remainingSec = Math.max(0, Math.ceil(duration - currentTimeSec))
    optsRef.current = {
      title: currentSong?.title || undefined,
      countdownLabel: isPlaying && currentSong?.id && duration > 0 ? formatCountdown(remainingSec) : undefined,
      barCount,
      ink: themeInk(theme),
      dark: resolveTheme(theme) === 'dark',
      reduceMotion,
    }
  }, [currentSong?.title, currentSong?.id, currentTimeSec, duration, isPlaying, barCount, theme, reduceMotion])

  const draw = useCallback(() => {
    // 离屏跳过：不绘制也不排下一帧；重新进入视口时由 IntersectionObserver 恢复
    if (!visibleRef.current) return
    // 挂起态：直接结束本轮循环，恢复时由 suspend 变化重新起帧
    if (suspendRef.current) return
    const now = performance.now()

    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    // 减少动态效果：分层降级，避免“完全冻结”导致功能不可见，同时保留可访问性收益。
    // - 播放中且有音频信号：保持 ~30fps（视觉可读性优先）
    // - 未播放/无信号：降为 ~10fps（减少非必要动效与能耗）
    const snap = getAudioSnapshot()
    const frameInterval = reduceMotion ? (snap.active ? 33 : 100) : 33
    if (now - lastDrawTime.current < frameInterval) {
      animFrameRef.current = requestAnimationFrame(draw)
      return
    }
    lastDrawTime.current = now

    const rect = canvas.getBoundingClientRect()
    const w = rect.width
    const h = rect.height
    if (w === 0 || h === 0) {
      // 尺寸未就绪（首次布局 / 容器折叠）：保持 0 高度时不绘制，下一帧重试
      animFrameRef.current = requestAnimationFrame(draw)
      return
    }

    if (!fxStateRef.current) fxStateRef.current = createFxState()

    renderFx(ctx, w, h, mode, color, snap.data, snap.active, now, fxStateRef.current, optsRef.current)

    animFrameRef.current = requestAnimationFrame(draw)
  }, [mode, color, reduceMotion])

  // 挂起 / 恢复绘制：只在 suspend 真正翻转时起停 rAF，挂载首轮由下方主 effect 负责
  useEffect(() => {
    const prev = prevSuspendRef.current
    prevSuspendRef.current = suspend
    suspendRef.current = suspend
    if (prev === suspend) return
    if (suspend) {
      cancelAnimationFrame(animFrameRef.current)
    } else if (visibleRef.current) {
      animFrameRef.current = requestAnimationFrame(draw)
    }
  }, [suspend, draw])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      canvas.width = Math.round(rect.width * window.devicePixelRatio)
      canvas.height = Math.round(rect.height * window.devicePixelRatio)
      const ctx = canvas.getContext('2d')
      ctx?.setTransform(window.devicePixelRatio, 0, 0, window.devicePixelRatio, 0, 0)
    }

    resize()

    // ResizeObserver 监听容器尺寸变化（比 window.resize 更精确，覆盖侧边栏折叠等）
    const resizeObserver = new ResizeObserver(resize)
    const container = canvas.parentElement
    if (container) resizeObserver.observe(container)

    // 离屏暂停：画布滚出视口时停排帧，回到视口时恢复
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
    }
  }, [draw])

  // 单击 → 光束爆炸（颜色随机切换；仅可交互画布生效，背景层 pointerEvents='none' 时不响应）
  const handleClick = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    if (pointerEvents === 'none') return
    if (!fxStateRef.current) fxStateRef.current = createFxState()
    triggerBurst(fxStateRef.current, e.nativeEvent.offsetX, e.nativeEvent.offsetY)
  }, [pointerEvents])

  const handleDoubleClick = useCallback(() => {
    if (pointerEvents === 'none') return
    cycleMode()
  }, [pointerEvents, cycleMode])

  return (
    <div style={{ position: 'relative', width: '100%', borderRadius: 12, overflow: 'hidden', ...style }}>
      <canvas
        ref={canvasRef}
        style={{
          width: '100%',
          height,
          display: 'block',
          cursor: pointerEvents === 'auto' ? 'pointer' : 'default',
          borderRadius: 12,
          background: backgroundColor,
          pointerEvents,
        }}
        onClick={pointerEvents === 'auto' ? handleClick : undefined}
        onDoubleClick={pointerEvents === 'auto' ? handleDoubleClick : undefined}
        aria-label={ariaLabel}
        role="img"
      />
    </div>
  )
})

export default SpectrumVisualizer
