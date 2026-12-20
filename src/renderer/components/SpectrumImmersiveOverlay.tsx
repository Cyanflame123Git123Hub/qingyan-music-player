/**
 * SpectrumImmersiveOverlay - 可视化全屏沉浸模式覆盖层
 *
 * 机制：
 * - 订阅 uiStore.spectrumImmersiveEnabled（运行时状态，默认关闭，不持久化，避免刷新误入沉浸层）
 * - 开启时以 position: fixed 覆盖 Shell 与 UnifiedPlayerBar，隐藏所有常规 UI；
 *   仅保留全幅频谱画布（chrome=false 隐藏全部角标、pointerEvents=none 不拦截交互）
 *   与一个轻量控制层（返回按钮 + 当前效果名 + 播放/暂停 + 进度）
 * - 关闭时渲染 null，零副作用；音频服务、store 状态均保持原样
 *
 * 与 VisualizerBackground 的区别：
 * - VisualizerBackground：Shell 内的半透明背景层（z-index 1，内容区之上、可被交互覆盖）
 * - 本组件：应用顶层的沉浸层（z-index 9999，固定铺满视口，隐藏常规 UI）
 */

import { useEffect } from 'react'
import { useUIStore } from '@/stores/uiStore'
import { useAudioStore } from '@/stores/audioStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { SpectrumVisualizer } from '@/components/views/SpectrumVisualizer'
import { FX_LABELS } from '@/components/views/visualizerFx'
import { Icon } from '@/components/Icon'
import { formatDuration } from '@/utils/helpers'

export function SpectrumImmersiveOverlay() {
  const immersiveEnabled = useUIStore((s) => s.spectrumImmersiveEnabled)
  const setImmersiveEnabled = useUIStore((s) => s.setSpectrumImmersiveEnabled)
  const spectrumMode = useUIStore((s) => s.spectrumMode)
  const accentColor = useSettingsStore((s) => s.accentColor)
  const isPlaying = useAudioStore((s) => s.isPlaying)
  const currentTime = useAudioStore((s) => s.currentTime)
  const duration = useAudioStore((s) => s.duration)
  const currentSong = useAudioStore((s) => s.currentSong)

  if (!immersiveEnabled) return null

  const exitImmersive = () => setImmersiveEnabled(false)

  const togglePlayPause = () => {
    const store = useAudioStore.getState()
    if (store.isPlaying) {
      store.pause()
    } else {
      void store.play()
    }
  }

  const modeLabel = FX_LABELS[spectrumMode]?.label ?? spectrumMode

  return (
    <div
      aria-hidden={false}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        background: 'var(--bg-primary)',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        pointerEvents: 'auto',
      }}
    >
      {/* 全屏频谱画布（铺满视口；chrome=false 隐藏角标；pointerEvents=none 让控制层可点击） */}
      <div style={{ flex: 1, position: 'relative', minHeight: 0 }}>
        <SpectrumVisualizer
          height="100%"
          barCount={96}
          color={accentColor}
          chrome={false}
          pointerEvents="none"
          ariaLabel="全屏频谱沉浸"
        />
        {/* 当前曲目信息（弱视觉，不喧宾夺主） */}
        {currentSong && (
          <div
            style={{
              position: 'absolute',
              top: 16,
              left: 16,
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
              pointerEvents: 'none',
              maxWidth: '60vw',
            }}
          >
            <span
              style={{
                color: 'var(--text-primary)',
                fontSize: 'var(--fs-lg)',
                fontWeight: 600,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {currentSong.title}
            </span>
            <span style={{ color: 'var(--text-muted)', fontSize: 'var(--fs-xs)' }}>
              {currentSong.artist} · {modeLabel}
            </span>
          </div>
        )}
      </div>

      {/* 轻量控制层（仅返回 + 播放/暂停 + 进度，无侧边栏/设置/播放列表） */}
      <div
        style={{
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          padding: '10px 16px',
          background: 'var(--glass-panel)',
          borderTop: '1px solid var(--border-subtle)',
          pointerEvents: 'auto',
        }}
      >
        {/* 返回按钮 */}
        <button
          onClick={exitImmersive}
          aria-label="退出全屏沉浸"
          title="退出全屏沉浸（Esc）"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            background: 'var(--glass-base)',
            border: '1px solid var(--border-glass)',
            borderRadius: 10,
            color: 'var(--text-primary)',
            padding: '6px 12px',
            cursor: 'pointer',
            fontSize: 'var(--fs-xs)',
          }}
        >
          <Icon name="X" size="sm" />
          退出
        </button>

        {/* 播放/暂停 */}
        <button
          onClick={togglePlayPause}
          aria-label={isPlaying ? '暂停' : '播放'}
          title={isPlaying ? '暂停' : '播放'}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'var(--accent-light)',
            border: `1px solid var(--border-accent, var(--accent))`,
            borderRadius: 12,
            color: 'var(--accent)',
            padding: '6px 14px',
            cursor: 'pointer',
          }}
        >
          <Icon name={isPlaying ? 'Pause' : 'Play'} size="sm" />
        </button>

        {/* 进度（只读，避免与主播放栏争抢状态） */}
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
            {formatDuration(Math.floor(currentTime))}
          </span>
          <div
            style={{
              flex: 1,
              height: 4,
              borderRadius: 2,
              background: 'var(--glass-subtle)',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                width: duration > 0 ? `${Math.min(100, (currentTime / duration) * 100)}%` : '0%',
                height: '100%',
                background: 'var(--accent)',
                transition: 'width 0.3s linear',
              }}
            />
          </div>
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
            {formatDuration(Math.floor(duration))}
          </span>
        </div>
      </div>

      {/* Esc 退出（与主窗口键盘事件不冲突，沉浸层独立处理） */}
      <ImmersiveEscHandler onExit={exitImmersive} />
    </div>
  )
}

/** 独立的 Esc 监听（沉浸层挂载期间生效，卸载时清理；不与主窗口 App 的 keydown 冲突） */
function ImmersiveEscHandler({ onExit }: { onExit: () => void }) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onExit()
      }
    }
    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  }, [onExit])
  return null
}

export default SpectrumImmersiveOverlay
