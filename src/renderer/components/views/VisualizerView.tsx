/**
 * VisualizerView - 可视化效果管理页
 *
 * 功能（分区布局：预览 → 效果 → 显示设置 → 诊断，诊断默认收敛避免页面过载）：
 * - 大画布实时预览当前可视化效果（播放中随音乐律动，未播放时进入慢速待机律动）
 * - 10 种效果卡片（7 FX 特效 + 3 经典频谱，点击切换，持久化到 uiStore.spectrumMode）
 * - 双击画布循环切换；单击画布触发光束爆炸（颜色随机）
 * - 显示设置：背景总开关 / 全屏沉浸 / 经典频谱列密度
 * - 帮助弹窗：操作说明（效果切换/交互/密度/无信号行为）
 *
 * 可视化效果清单（visualizerFx 引擎的 10 种模式）就是本页的管理对象；
 * 全局背景层（VisualizerBackground）与本页共享同一 spectrumMode 设置。
 */

import { useEffect, useState } from 'react'
import { useUIStore, type SpectrumMode } from '@/stores/uiStore'
import { useAudioStore, getAudioService } from '@/stores/audioStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { SpectrumVisualizer } from './SpectrumVisualizer'
import { FX_MODES, FX_LABELS } from './visualizerFx'
import { Icon } from '@/components/Icon'

/** 可视化诊断探针（IAudioService.getVisualizerDiagnostic 的返回值形状） */
interface VizDiag {
  sourceType: 'none' | 'blob' | 'local-media' | 'remote' | 'mpv'
  analyserReady: boolean
  contextRunning: boolean
  hasSignal: boolean
  playing: boolean
}

/** 画布渲染层诊断：区分“音频无信号”与“渲染层不可见” */
interface CanvasLayerDiag {
  found: boolean
  cssWidth: number
  cssHeight: number
  layoutWidth: number
  layoutHeight: number
  visibility: string
  opacity: string
  zIndex: string
  pointerEvents: string
  inViewport: boolean
  reducedMotion: boolean
}

function readCanvasLayerDiagnostic(canvas: HTMLCanvasElement | null): CanvasLayerDiag {
  if (!canvas) {
    return {
      found: false,
      cssWidth: 0,
      cssHeight: 0,
      layoutWidth: 0,
      layoutHeight: 0,
      visibility: 'unknown',
      opacity: 'unknown',
      zIndex: 'unknown',
      pointerEvents: 'unknown',
      inViewport: false,
      reducedMotion: useSettingsStore.getState().reduceMotion,
    }
  }

  const rect = canvas.getBoundingClientRect()
  const computed = window.getComputedStyle(canvas)
  const viewportTop = window.scrollY + window.innerHeight
  const inViewport =
    rect.width > 0 &&
    rect.height > 0 &&
    rect.bottom > 0 &&
    rect.top < viewportTop

  return {
    found: true,
    cssWidth: rect.width,
    cssHeight: rect.height,
    layoutWidth: canvas.offsetWidth,
    layoutHeight: canvas.offsetHeight,
    visibility: computed.visibility,
    opacity: computed.opacity,
    zIndex: computed.zIndex,
    pointerEvents: computed.pointerEvents,
    inViewport,
    reducedMotion: useSettingsStore.getState().reduceMotion,
  }
}

/** 轮询采样诊断：播放中 1s 一次（分析器数据帧帧变化，1s 足以判定“长期无信号”）；暂停时只采一次 */
function useVisualizerDiagnostic(isPlaying: boolean): VizDiag | null {
  const [diag, setDiag] = useState<VizDiag | null>(null)
  useEffect(() => {
    const sample = () => {
      try {
        setDiag(getAudioService().getVisualizerDiagnostic())
      } catch {
        setDiag(null)
      }
    }
    sample()
    if (!isPlaying) return
    const id = setInterval(sample, 1000)
    return () => clearInterval(id)
  }, [isPlaying])
  return diag
}

/** 轮询采样渲染层诊断：每 1.5s 一次，从 DOM 中读取真实 <canvas>，用于定位“音频正常但画布不可见” */
function useCanvasLayerDiagnostic(hostSelector: string): CanvasLayerDiag | null {
  const [diag, setDiag] = useState<CanvasLayerDiag | null>(null)
  useEffect(() => {
    const sample = () => {
      const host = document.querySelector<HTMLDivElement>(hostSelector)
      const canvas = host?.querySelector('canvas[aria-label="频谱可视化"]') as HTMLCanvasElement | null
      setDiag(readCanvasLayerDiagnostic(canvas))
    }
    sample()
    const id = setInterval(sample, 1500)
    return () => clearInterval(id)
  }, [hostSelector])
  return diag
}

/** 诊断面板文案：按引擎（mpv / 旧 Web Audio）区分无信号原因 */
export function diagnosticMessage(diag: VizDiag, mpvSpectrumEnabled = true): { level: 'warn' | 'info'; text: string } {
  if (diag.sourceType === 'mpv') {
    if (!diag.contextRunning) {
      return { level: 'warn', text: 'mpv 播放进程尚未连接，点击播放后会自动拉起独立播放进程。' }
    }
    if (!diag.analyserReady) {
      return { level: 'warn', text: 'mpv IPC 通道不可用，请在桌面应用中运行（完整功能需要 Electron 主进程）。' }
    }
    if (!mpvSpectrumEnabled) {
      return {
        level: 'warn',
        text: '已在「设置 → 音质与输出」关闭「实时频谱分析」支路，可视化按设计进入装饰态（非假律动）。开启后立即恢复真实频谱，且关闭时主进程零开销。',
      }
    }
    return {
      level: 'warn',
      text: 'mpv 实时频谱分析支路未就绪或当前音频瞬时静默。可在「设置 → 音质与输出」确认已勾选「实时频谱分析」；关闭时可视化进入装饰态而非假律动。',
    }
  }
  if (diag.sourceType === 'local-media') {
    return {
      level: 'warn',
      text: '检测到音频源为跨源 local-media://（本地文件读取失败后回退，常见于单首 >512MB 的高解析无损 / 文件不在已授权目录）。Chromium 安全策略下 Web Audio 无法读取其频谱，故播放有声但频谱空白。建议：把该歌曲放入「已添加」的音乐文件夹且单首不超过 512MB，再播放一次。',
    }
  }
  if (!diag.contextRunning) {
    return {
      level: 'warn',
      text: '音频上下文尚未运行（自动播放策略可能拦截了 resume）。点击播放键 / 窗口任意处后再试一次即可恢复频谱。',
    }
  }
  if (!diag.analyserReady) {
    return {
      level: 'warn',
      text: '分析器尚未初始化。分析器在首次播放时建立，点击播放后约 1 秒内会呈现频谱。',
    }
  }
  return {
    level: 'warn',
    text: '播放中但暂无频谱信号：可能是音频流瞬时静默或解码中，稍候会自动恢复；若持续空白且源为 local-media，请参考上方“大文件 / 授权目录”提示。',
  }
}

/** 效果卡片元数据（10 种效果，与 visualizerFx.FX_LABELS 同源） */
const MODE_META: Array<{ mode: SpectrumMode; label: string; desc: string; icon: string }> = FX_MODES.map((m) => ({
  mode: m,
  label: FX_LABELS[m].label,
  desc: FX_LABELS[m].desc,
  icon: FX_LABELS[m].icon,
}))

const cardBtnS: React.CSSProperties = {
  display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start',
  textAlign: 'left', padding: '10px 14px', borderRadius: 10, cursor: 'pointer',
  transition: 'all var(--transition-fast)', fontSize: 'var(--fs-sm)',
}

/** 分区标题（与设置页 section 标题同款视觉语言） */
const sectionTitle: React.CSSProperties = {
  fontSize: 'var(--fs-md)',
  fontWeight: 600,
  color: 'var(--text-secondary)',
  letterSpacing: '0.06em',
  flexShrink: 0,
}

export function VisualizerView() {
  const mode = useUIStore((s) => s.spectrumMode)
  const setMode = useUIStore((s) => s.setSpectrumMode)
  const canvasDiagDismissed = useUIStore((s) => s.canvasDiagDismissed)
  const dismissCanvasDiag = useUIStore((s) => s.dismissCanvasDiag)
  /** 画布渲染层诊断块的本地折叠状态（会话内，不持久化）：
      默认按「背景开关」定初值——背景开启时大画布按设计 0×0，展开解释设计态；
      背景关闭时属开发者排查面板，默认折叠保持页面清爽 */
  const [canvasDiagCollapsed, setCanvasDiagCollapsed] = useState(
    () => !useSettingsStore.getState().spectrumBackgroundEnabled,
  )
  const isPlaying = useAudioStore((s) => s.isPlaying)
  const currentSong = useAudioStore((s) => s.currentSong)
  const accentColor = useSettingsStore((s) => s.accentColor)
  const spectrumBg = useSettingsStore((s) => s.spectrumBackgroundEnabled)
  const mpvSpectrumEnabled = useSettingsStore((s) => s.mpvSpectrumEnabled)
  const audioEngine = useSettingsStore((s) => s.audioEngine)
  const updateSetting = useSettingsStore((s) => s.updateSetting)
  const immersiveEnabled = useUIStore((s) => s.spectrumImmersiveEnabled)
  const setImmersiveEnabled = useUIStore((s) => s.setSpectrumImmersiveEnabled)
  // T12 设置聚合：经典频谱柱数/列密度（bars/wave/circle 共用，持久化）
  const spectrumBarCount = useUIStore((s) => s.spectrumBarCount)
  const setSpectrumBarCount = useUIStore((s) => s.setSpectrumBarCount)
  /** T12：帮助弹窗开关 */
  const [helpOpen, setHelpOpen] = useState(false)
  // 诊断探针：播放中轮询分析器真实信号，把“静默/空白”变成可读状态
  const diag = useVisualizerDiagnostic(isPlaying)
  const canvasDiag = useCanvasLayerDiagnostic('[data-qy-visualizer-canvas-host]')

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', gap: 16, paddingBottom: 'var(--player-bar-height)', overflowY: 'auto', overflowX: 'hidden' }}>
      {/* 头部：标题 + 状态信息分层（核心状态突出，次要信息弱化） */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <h2 style={{ margin: 0, fontSize: 'var(--fs-lg)' }}>可视化</h2>
        <span
          style={{
            display: 'inline-flex', alignItems: 'center', gap: 6,
            padding: '3px 10px', borderRadius: 999,
            background: isPlaying ? 'var(--accent-light)' : 'var(--glass-subtle)',
            border: `1px solid ${isPlaying ? 'var(--border-accent)' : 'var(--border-subtle)'}`,
            color: isPlaying ? 'var(--accent)' : 'var(--text-muted)',
            fontSize: 'var(--fs-xs)', fontWeight: 600,
          }}
        >
          <Icon name={isPlaying ? 'Play' : 'Pause'} size="xs" />
          {isPlaying ? '播放中' : currentSong ? '已暂停' : '未播放'}
        </span>
        <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {currentSong ? `${currentSong.title} · ${currentSong.artist}` : '选择歌曲后此处显示实时效果'}
        </span>
        {/* 帮助入口提至头部：操作说明收敛到弹窗，不在页面主体堆叠说明文字 */}
        <button
          onClick={() => setHelpOpen(true)}
          aria-label="打开可视化帮助"
          title="可视化帮助"
          style={{
            display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0,
            padding: '5px 12px', borderRadius: 8, cursor: 'pointer',
            border: '1px solid var(--border-subtle)', background: 'var(--glass-subtle)',
            color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)',
            transition: 'color var(--transition-fast), border var(--transition-fast)',
          }}
          onMouseEnter={(e) => { e.currentTarget.style.borderColor = 'var(--border-accent)'; e.currentTarget.style.color = 'var(--accent)' }}
          onMouseLeave={(e) => { e.currentTarget.style.borderColor = 'var(--border-subtle)'; e.currentTarget.style.color = 'var(--text-secondary)' }}
        >
          <Icon name="LifeBuoy" size="xs" /> 帮助
        </button>
      </div>

      {/* 大画布预览（高度随视口自适应，多端一致）。
          flexShrink: 0 必须保留：否则在 1280×800 等较矮视口下，下方诊断/效果卡片会把
          画布宿主压缩到 0 高度并被 overflow:hidden 裁剪（画布 backing store 仍在绘制，
          但视觉完全不可见，IntersectionObserver 也会判定离屏并停掉 rAF）。
          内容超出视口时由本视图纵向滚动承载。

          当「把可视化作为任意页面背景」开启时，全局背景层（VisualizerBackground）已接管
          频谱渲染，本页的大画布自动隐藏，避免同屏重复渲染两份相同效果（浪费 rAF/GPU）；
          保留 data-qy-visualizer-canvas-host 选择器挂载（display:none 不销毁 DOM），
          使画布渲染层诊断在背景开启时仍可读取（canvas 存在但不可见 → 显示诊断提示）。 */}
      <div
        data-qy-visualizer-canvas-host
        style={{
          width: '100%',
          minHeight: 0,
          flexShrink: 0,
          borderRadius: 12,
          overflow: 'hidden',
          display: spectrumBg ? 'none' : undefined,
        }}
      >
        <SpectrumVisualizer
          height="clamp(180px, 32vh, 320px)"
          barCount={spectrumBarCount}
          color={accentColor}
          paused={!!currentSong && !isPlaying}
        />
      </div>

      {/* 背景开启时的大画布替代提示（原画布隐藏，指向全局背景层） */}
      {spectrumBg && (
        <div
          style={{
            display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderRadius: 10,
            background: 'var(--accent-light)', border: '1px solid var(--border-accent)',
            color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)', flexShrink: 0,
          }}
        >
          <Icon name="EyeOff" size="sm" style={{ flexShrink: 0 }} />
          已开启「作为任意页面背景」：本页大画布自动隐藏，实时频谱改由全局背景层呈现（所有页面通用，颜色随主题强调色）。关闭下方开关可恢复本页画布预览。
        </div>
      )}

      {/* 自诊断：把「静默/空白」变成可读状态。
          未播放/已暂停：头部状态徽章已表达，不再堆信息横幅（页面降噪）。
          播放中无信号：真异常，按源类型给根因+修复建议；播放中有信号：绿色健康徽标。 */}
      {/* 1) 播放中但无信号：真异常，显示根因+修复建议 */}
      {isPlaying && diag && !diag.hasSignal && (
        <div style={{
          display: 'flex', alignItems: 'flex-start', gap: 10, padding: '10px 14px', borderRadius: 10,
          background: diag.sourceType === 'local-media' ? 'var(--danger-bg, rgba(255,80,80,.10))' : 'var(--accent-light)',
          border: '1px solid var(--danger-border, var(--border-accent))',
          color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)', flexShrink: 0, lineHeight: 1.7,
        }}>
          <Icon name="AlertTriangle" size="sm" />
          <span style={{ flex: 1 }}>
            <strong style={{ color: 'var(--danger, var(--accent))' }}>
              {diag.sourceType === 'local-media'
                ? '检测到跨源音频源（local-media://），Web Audio 无法读取频谱'
                : diag.sourceType === 'mpv' && audioEngine === 'mpv' && !mpvSpectrumEnabled
                  ? '实时频谱分析已关闭'
                  : '播放中，但暂无频谱信号'}
            </strong>
            {diagnosticMessage(diag, mpvSpectrumEnabled).text}
          </span>
          {diag.sourceType === 'mpv' && audioEngine === 'mpv' && !mpvSpectrumEnabled && (
            <button
              onClick={() => updateSetting('mpvSpectrumEnabled', true)}
              className="glass-btn glass-btn--sm glass-btn--accent"
              style={{ flexShrink: 0 }}
            >
              开启实时频谱分析
            </button>
          )}
        </div>
      )}

      {/* 3) 播放中且有信号：健康，绿色徽标 */}
      {isPlaying && diag?.hasSignal && (
        <span style={{
          display: 'inline-flex', alignItems: 'center', gap: 6, padding: '3px 10px', borderRadius: 999,
          background: 'var(--success-bg, rgba(52,200,123,.12))', border: '1px solid var(--success, #34c77b)',
          color: 'var(--success, #34c77b)', fontSize: 'var(--fs-xs)', fontWeight: 600, flexShrink: 0,
        }}>
          <Icon name="CheckCircle" size="xs" />
          频谱正常：{diag.sourceType === 'mpv' ? 'mpv PCM 分析支路' : diag.sourceType === 'blob' ? '本地同源加载（Blob）' : '正常信号源'}
        </span>
      )}

      {/* 效果管理区：10 种效果卡（T12 分「FX 特效」与「经典频谱」两组）归入带标题的分区，
          与下方「显示设置」「诊断」形成三层清晰结构 */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, flexShrink: 0 }}>
        <span style={sectionTitle}>效果管理</span>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', fontWeight: 600, letterSpacing: '0.04em' }}>FX 特效</span>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 10 }}>
          {MODE_META.filter((m) => FX_LABELS[m.mode].group === 'fx').map((meta) => {
            const active = mode === meta.mode
            return (
              <button
                key={meta.mode}
                onClick={() => setMode(meta.mode)}
                aria-pressed={active}
                className="qy-pressable"
                style={{
                  ...cardBtnS,
                  background: active ? 'var(--accent-light)' : 'var(--glass-base)',
                  border: `1px solid ${active ? 'var(--border-accent)' : 'var(--border-glass)'}`,
                  color: active ? 'var(--accent)' : 'var(--text-primary)',
                }}
                onMouseEnter={(e) => { if (!active) e.currentTarget.style.borderColor = 'var(--border-highlight)' }}
                onMouseLeave={(e) => { if (!active) e.currentTarget.style.borderColor = 'var(--border-glass)' }}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
                  <Icon name={meta.icon as never} size="sm" active={active} />
                  {meta.label}
                  {active && <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)' }}>使用中</span>}
                </span>
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{meta.desc}</span>
              </button>
            )
          })}
        </div>
        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', fontWeight: 600, letterSpacing: '0.04em' }}>经典频谱</span>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 10 }}>
          {MODE_META.filter((m) => FX_LABELS[m.mode].group === 'classic').map((meta) => {
            const active = mode === meta.mode
            return (
              <button
                key={meta.mode}
                onClick={() => setMode(meta.mode)}
                aria-pressed={active}
                className="qy-pressable"
                style={{
                  ...cardBtnS,
                  background: active ? 'var(--accent-light)' : 'var(--glass-base)',
                  border: `1px solid ${active ? 'var(--border-accent)' : 'var(--border-glass)'}`,
                  color: active ? 'var(--accent)' : 'var(--text-primary)',
                }}
                onMouseEnter={(e) => { if (!active) e.currentTarget.style.borderColor = 'var(--border-highlight)' }}
                onMouseLeave={(e) => { if (!active) e.currentTarget.style.borderColor = 'var(--border-glass)' }}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
                  <Icon name={meta.icon as never} size="sm" active={active} />
                  {meta.label}
                  {active && <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)' }}>使用中</span>}
                </span>
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{meta.desc}</span>
              </button>
            )
          })}
        </div>
        </div>
      </div>

      {/* 显示设置区：背景总开关 / 全屏沉浸 / 经典频谱列密度（归入一个分区，避免平铺） */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, flexShrink: 0 }}>
        <span style={sectionTitle}>显示设置</span>
        <label style={{
        display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', borderRadius: 10, cursor: 'pointer',
        background: spectrumBg ? 'var(--accent-light)' : 'var(--glass-base)',
        border: `1px solid ${spectrumBg ? 'var(--border-accent)' : 'var(--border-glass)'}`,
        flexShrink: 0,
      }}>

        <input
          type="checkbox"
          checked={spectrumBg}
          onChange={(e) => updateSetting('spectrumBackgroundEnabled', e.target.checked)}
          style={{ width: 16, height: 16, accentColor: 'var(--accent)' }}
        />
        <span style={{ flex: 1, fontSize: 'var(--fs-sm)', color: 'var(--text-primary)' }}>
          <strong>把可视化作为任意页面背景</strong>
          <span style={{ display: 'block', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
            开启后，实时频谱以半透明背景层铺满整个应用（所有页面通用），颜色跟随主题强调色；关闭则回落主题默认背景。
          </span>
        </span>
        <Icon name={spectrumBg ? 'Check' : 'X'} size="sm" />
      </label>

      {/* 全屏沉浸模式（运行时开关，不持久化，避免刷新后误入沉浸层） */}
      <label style={{
        display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', borderRadius: 10, cursor: 'pointer',
        background: immersiveEnabled ? 'var(--accent-light)' : 'var(--glass-base)',
        border: `1px solid ${immersiveEnabled ? 'var(--border-accent)' : 'var(--border-glass)'}`,
        flexShrink: 0,
      }}>
        <input
          type="checkbox"
          checked={immersiveEnabled}
          onChange={(e) => setImmersiveEnabled(e.target.checked)}
          style={{ width: 16, height: 16, accentColor: 'var(--accent)' }}
        />
        <span style={{ flex: 1, fontSize: 'var(--fs-sm)', color: 'var(--text-primary)' }}>
          <strong>全屏沉浸模式</strong>
          <span style={{ display: 'block', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
            开启后隐藏所有应用 UI，仅保留全幅频谱画布与轻量控制层（Esc 退出）；关闭则恢复常规界面。
          </span>
        </span>
        <Icon name={immersiveEnabled ? 'Check' : 'X'} size="sm" />
      </label>

      {/* T12 设置聚合：经典频谱密度（柱数）可调 + 帮助弹窗入口 */}
      <div style={{
        display: 'flex', flexDirection: 'column', gap: 10, padding: '12px 14px', borderRadius: 10,
        background: 'var(--glass-base)', border: '1px solid var(--border-glass)', flexShrink: 0,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--fs-sm)', color: 'var(--text-primary)' }}>
          <Icon name="SlidersHorizontal" size="sm" style={{ color: 'var(--accent)' }} />
          <strong style={{ flex: 1 }}>频谱密度（经典柱 / 波形 / 圆环共用）</strong>
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>{spectrumBarCount} 列</span>
        </div>
        <input
          type="range"
          min={16}
          max={128}
          step={4}
          value={spectrumBarCount}
          onChange={(e) => setSpectrumBarCount(Number(e.target.value))}
          aria-label="频谱列密度"
          style={{ width: '100%', accentColor: 'var(--accent)', cursor: 'pointer' }}
        />
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
          <span>疏（16）</span>
          <span style={{ flex: 1, textAlign: 'center' }}>仅影响 经典频谱 三效果的列数，不改变 FX 特效</span>
          <span>密（128）</span>
        </div>
      </div>
      </div>

      {/* 诊断区：画布渲染层诊断（开发者排查面板，置于页尾；默认折叠状态由背景开关决定） */}
      {canvasDiag && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, flexShrink: 0 }}>
          <span style={sectionTitle}>诊断</span>
          {!canvasDiagDismissed && (
            <div style={{
              borderRadius: 10, overflow: 'hidden',
              background: (canvasDiag.found && canvasDiag.cssWidth > 0 && canvasDiag.cssHeight > 0) || (spectrumBg && !canvasDiag.inViewport)
                ? 'var(--glass-base)'
                : 'var(--danger-bg, rgba(255,80,80,.10))',
              border: (canvasDiag.found && canvasDiag.cssWidth > 0 && canvasDiag.cssHeight > 0) || (spectrumBg && !canvasDiag.inViewport)
                ? '1px solid var(--border-subtle)'
                : '1px solid var(--danger-border, var(--border-accent))',
              fontSize: 'var(--fs-xs)', flexShrink: 0,
            }}>
              {/* 可折叠标题行 */}
              <div
                style={{
                  display: 'flex', alignItems: 'center', gap: 8,
                  padding: '9px 14px', cursor: 'pointer', userSelect: 'none',
                }}
                onClick={() => setCanvasDiagCollapsed((v) => !v)}
                role="button"
                aria-expanded={!canvasDiagCollapsed}
              >
                <Icon
                  name={canvasDiagCollapsed ? 'ChevronRight' : 'ChevronDown'}
                  size="xs"
                  style={{ color: 'var(--text-muted)', flexShrink: 0 }}
                />
                <Icon
                  name={canvasDiag.found && canvasDiag.cssWidth > 0 && canvasDiag.cssHeight > 0 ? 'Info' : (spectrumBg && !canvasDiag.inViewport ? 'Info' : 'AlertTriangle')}
                  size="sm"
                  style={{ flexShrink: 0 }}
                />
                <strong style={{ color: 'var(--text-primary)', fontSize: 'var(--fs-xs)', flex: 1 }}>
                  画布渲染层诊断
                </strong>
                <button
                  onClick={(e) => { e.stopPropagation(); dismissCanvasDiag() }}
                  aria-label="关闭画布渲染层诊断"
                  title="关闭（不再显示）"
                  style={{
                    background: 'none', border: 'none', cursor: 'pointer',
                    color: 'var(--text-muted)', padding: 3, borderRadius: 6, display: 'flex',
                  }}
                  onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-primary)' }}
                  onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-muted)' }}
                >
                  <Icon name="X" size="xs" />
                </button>
              </div>

              {/* 折叠内容 */}
              {!canvasDiagCollapsed && (
                <div style={{ padding: '0 14px 12px', color: 'var(--text-secondary)', lineHeight: 1.7 }}>
                  {canvasDiag.found ? (
                    <>
                      <div>画布已找到：CSS 尺寸 {Math.round(canvasDiag.cssWidth)}×{Math.round(canvasDiag.cssHeight)}px · 布局盒 {canvasDiag.layoutWidth}×{canvasDiag.layoutHeight}px</div>
                      <div>可见性 {canvasDiag.visibility} · 不透明度 {canvasDiag.opacity} · z-index {canvasDiag.zIndex} · 指针事件 {canvasDiag.pointerEvents}</div>
                      <div>视口内 {canvasDiag.inViewport ? '是' : '否'} · 减少动态效果（应用） {canvasDiag.reducedMotion ? '是' : '否'}</div>
                      {spectrumBg && !canvasDiag.inViewport && (
                        <div style={{ color: 'var(--text-secondary)' }}>
                          已开启「作为任意页面背景」：本页大画布按设计隐藏（CSS 0×0），实时频谱改由全局背景层呈现，属正常状态，无需排查。
                        </div>
                      )}
                      {canvasDiag.reducedMotion && canvasDiag.cssWidth > 0 && canvasDiag.cssHeight > 0 && canvasDiag.inViewport && (
                        <div style={{ color: 'var(--warn, var(--accent))' }}>
                          应用当前开启「减少动态效果」：画布已正常挂载，静默态可视化降为低频刷新；播放中仍保持实时频谱律动。
                        </div>
                      )}
                      {(!spectrumBg) && (!canvasDiag.inViewport || canvasDiag.cssWidth <= 0 || canvasDiag.cssHeight <= 0) && (
                        <div style={{ color: 'var(--danger, var(--accent))' }}>
                          画布当前不可见或尺寸异常：若音频诊断显示“有信号”但画布空白，优先排查布局塌陷、z-index 遮挡或容器高度为 0。
                        </div>
                      )}
                    </>
                  ) : (
                    <div style={{ color: 'var(--danger, var(--accent))' }}>未找到目标画布（canvas[aria-label="频谱可视化"]）：渲染层可能未挂载或选择器不匹配。</div>
                  )}
                </div>
              )}
            </div>
          )}
          {/* 已关闭诊断块时，提供一个轻量入口重新打开 */}
          {canvasDiagDismissed && (
            <button
              onClick={() => useUIStore.setState({ canvasDiagDismissed: false })}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 5, alignSelf: 'flex-start',
                background: 'none', border: '1px solid var(--border-subtle)', borderRadius: 6,
                padding: '3px 10px', cursor: 'pointer', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)',
                transition: 'color var(--transition-fast), border var(--transition-fast)',
              }}
              onMouseEnter={(e) => { e.currentTarget.style.color = 'var(--text-primary)'; e.currentTarget.style.borderColor = 'var(--border-accent)' }}
              onMouseLeave={(e) => { e.currentTarget.style.color = 'var(--text-muted)'; e.currentTarget.style.borderColor = 'var(--border-subtle)' }}
            >
              <Icon name="Info" size="xs" /> 重新打开画布渲染层诊断
            </button>
          )}
        </div>
      )}

      {/* T12 帮助弹窗 */}
      {helpOpen && (
        <div
          role="dialog"
          aria-label="可视化帮助"
          style={{
            position: 'fixed', inset: 0, zIndex: 1000,
            // 可视化页有全屏动态画布与多层文字，必须加深遮罩并使用不透明面板，
            // 避免底层文字穿透到帮助文案上造成「重贴」错觉。
            background: 'var(--modal-scrim)',
            backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20,
          }}
          onClick={(e) => { if (e.target === e.currentTarget) setHelpOpen(false) }}
        >
          <div style={{
            width: 'min(520px, 92vw)', maxHeight: '82vh', overflowY: 'auto',
            background: 'var(--modal-surface)', border: '1px solid var(--border-glass)',
            borderRadius: 14, boxShadow: 'var(--shadow-glass-lg)',
            backdropFilter: 'blur(var(--blur-lg))', WebkitBackdropFilter: 'blur(var(--blur-lg))',
            padding: '18px 20px', position: 'relative',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
              <Icon name="LifeBuoy" size="md" style={{ color: 'var(--accent)' }} />
              <strong style={{ flex: 1, fontSize: 'var(--fs-md)' }}>可视化使用说明</strong>
              <button onClick={() => setHelpOpen(false)} aria-label="关闭帮助" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', display: 'flex', padding: 4, borderRadius: 6 }}>
                <Icon name="X" size="sm" />
              </button>
            </div>
            <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', lineHeight: 1.8 }}>
              <p style={{ margin: '0 0 8px' }}><strong style={{ color: 'var(--text-primary)' }}>效果切换</strong>：点击效果卡片或直接双击大画布循环切换；当前效果会作为全局半透明背景作用于所有页面（可由「背景」开关关闭）。</p>
              <p style={{ margin: '0 0 8px' }}><strong style={{ color: 'var(--text-primary)' }}>交互</strong>：单击画布任意位置触发随机颜色光束爆炸；全屏沉浸模式隐藏应用 UI，按 Esc 退出。</p>
              <p style={{ margin: '0 0 8px' }}><strong style={{ color: 'var(--text-primary)' }}>经典频谱密度</strong>：柱 / 波形 / 圆环三效果共用上方「频谱密度」滑条（16–128 列），数值越大柱体越密。</p>
              <p style={{ margin: 0 }}><strong style={{ color: 'var(--text-primary)' }}>无信号时</strong>：各效果自动进入慢速待机律动，画布不会死白；若播放中仍空白，请参考本页上方「画布渲染层诊断」与「频谱信号」提示。</p>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
