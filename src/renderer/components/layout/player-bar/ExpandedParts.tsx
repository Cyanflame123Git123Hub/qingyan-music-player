/**
 * UnifiedPlayerBar - 展开态子组件
 *
 * 从 UnifiedPlayerBar 抽出：展开态（90px）的歌曲信息、播放控制、进度条、音量控制。
 */

import React, { useState, useEffect, useRef, useCallback } from 'react'
import type { PlayMode } from '@/types'
import { formatDuration } from '@/utils/helpers'
import { Icon, type IconName } from '@/components/Icon'
import { PLAY_MODE_META } from './modeMeta'

// ============================================================================
// 类型
// ============================================================================

export interface UpbSongInfoProps {
  title: string
  artist: string
  isPlaying: boolean
  cover?: string
  /** 点击封面定位到音乐库当前播放歌曲 */
  onCoverClick?: () => void
}

export interface UpbControlsProps {
  isPlaying: boolean
  currentTime: number
  duration: number
  mode: PlayMode
  onPrev: () => void
  onPlayPause: () => void
  onNext: () => void
  onCycleMode: () => void
  /** 进度条拖拽/点击跳转（单位：秒） */
  onSeek: (time: number) => void
}

export interface UpbVolumeProps {
  volume: number
  isMuted: boolean
  onVolumeChange: (v: number) => void
  onToggleMute: () => void
}

// ============================================================================
// 子组件：歌曲信息
// ============================================================================

export const UpbSongInfo = React.memo(function UpbSongInfo({ title, artist, cover, isPlaying, onCoverClick }: UpbSongInfoProps) {
  const coverStyle: React.CSSProperties = {
    width: 48, height: 48, borderRadius: 8, objectFit: 'cover',
    boxShadow: 'var(--shadow-accent)', flexShrink: 0, display: 'block',
  }
  return (
    // 宽度可收缩（0 1 200px）：窄窗下让出空间给中央控制区，避免右侧控件被卡片 overflow 裁切
    <div className="upb-song" style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: '0 1 200px' }}>
      <button
        type="button"
        onClick={onCoverClick}
        title="定位到音乐库中正在播放的歌曲"
        aria-label="定位到音乐库中正在播放的歌曲"
        style={{
          padding: 0, border: 'none', background: 'transparent', cursor: 'pointer',
          borderRadius: 8, flexShrink: 0, display: 'flex', transition: 'transform var(--transition-fast)',
        }}
        onMouseEnter={(e) => { e.currentTarget.style.transform = 'scale(1.04)' }}
        onMouseLeave={(e) => { e.currentTarget.style.transform = 'scale(1)' }}
      >
        {cover ? (
          <img src={cover} alt="" style={coverStyle} />
        ) : (
          <div style={{ ...coverStyle, background: 'var(--glass-subtle)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="Music" size="md" style={{ color: 'var(--text-muted)', opacity: 0.5 }} />
          </div>
        )}
      </button>
      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={{
          fontSize: 'var(--fs-md)', fontWeight: 600, color: isPlaying ? 'var(--accent)' : 'var(--text-primary)',
          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
          transition: 'color var(--transition-fast)',
        }}>{title}</div>
        <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{artist}</div>
      </div>
    </div>
  )
})

// ============================================================================
// 子组件：播放控制
// ============================================================================

export const UpbControls = React.memo(function UpbControls({ isPlaying, currentTime, duration, mode, onPrev, onPlayPause, onNext, onCycleMode, onSeek }: UpbControlsProps) {
  const modeConfig = PLAY_MODE_META[mode]

  return (
    // 宽度由父级中槽（flex 2 1 320px / minWidth 160 / maxWidth 600）决定，这里只负责纵向排布
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%', minWidth: 0 }}>
      {/* 控制按钮行：1fr auto 1fr 三栏，播放按钮恒在正中
          （原先 flex 居中 + 右侧多一个模式按钮，导致播放键比卡片中心偏左约 18px） */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr auto 1fr', alignItems: 'center', gap: 6 }}>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, minWidth: 0 }}>
          <button onClick={onPrev} title="上一首" aria-label="上一首" className="upb-transport-btn">
            <Icon name="SkipBack" size="sm" />
          </button>
        </div>
        <button onClick={onPlayPause} title={isPlaying ? '暂停' : '播放'} aria-label={isPlaying ? '暂停' : '播放'} className="upb-play-btn">
          <Icon name={isPlaying ? 'Pause' : 'Play'} size="sm" />
        </button>
        <div style={{ display: 'flex', justifyContent: 'flex-start', gap: 6, minWidth: 0 }}>
          <button onClick={onNext} title="下一首" aria-label="下一首" className="upb-transport-btn">
            <Icon name="SkipForward" size="sm" />
          </button>
          <button
            onClick={onCycleMode}
            title={`播放模式：${modeConfig.label}`}
            aria-label="切换播放模式"
            className="upb-transport-btn"
            data-active={mode !== 'sequential'}
          >
            <Icon name={modeConfig.icon} size="sm" />
          </button>
        </div>
      </div>

      {/* 进度条 */}
      <Progressbar currentTime={currentTime} duration={duration} onSeek={onSeek} />
    </div>
  )
})

// ============================================================================
// 子组件：进度条
// ============================================================================

function Progressbar({
  currentTime, duration, onSeek,
}: {
  currentTime: number
  duration: number
  onSeek: (time: number) => void
}) {
  const [isDragging, setIsDragging] = useState(false)
  // 按下即跳转：拖拽全程按「指针在轨道上的绝对比例」定位，保证按在 10%、拖到 90% 就落在 90%；
  // 旧实现用 startProgress + dx/width（startProgress 是按下前的播放进度），会整体偏移按下点。
  const dragRef = useRef<{ left: number; width: number } | null>(null)
  // 拖拽监听器在按下时绑定，若闭包直接捕获 duration 会停留在按下瞬间的值
  //（例如时长尚未回填为 0 时，整个拖拽过程 seek 都被算成 0）；用 ref 读取最新值
  const durationRef = useRef(duration)
  useEffect(() => { durationRef.current = duration }, [duration])

  const progress = duration > 0 ? currentTime / duration : 0
  const formattedCurrent = formatDuration(currentTime)
  const formattedDuration = formatDuration(duration)

  const updateProgress = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    onSeek(ratio * durationRef.current)
  }, [onSeek])

  const handlePointerMove = useCallback((e: globalThis.MouseEvent) => {
    const drag = dragRef.current
    if (!drag) return
    const ratio = drag.width > 0 ? Math.max(0, Math.min(1, (e.clientX - drag.left) / drag.width)) : 0
    onSeek(ratio * durationRef.current)
  }, [onSeek])

  const handlePointerUp = useCallback(function handleProgressPointerUp() {
    setIsDragging(false)
    dragRef.current = null
    window.removeEventListener('pointermove', handlePointerMove)
    window.removeEventListener('pointerup', handleProgressPointerUp)
  }, [handlePointerMove])

  const handlePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    setIsDragging(true)
    // 记录轨道左边界与宽度，供拖拽时按指针绝对位置换算比例
    const rect = e.currentTarget.getBoundingClientRect()
    dragRef.current = { left: rect.left, width: rect.width }
    updateProgress(e)
    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [updateProgress])

  // cleanup
  useEffect(() => {
    return () => {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 键盘可操作：←/→ 步进 5s，Home/End 跳到首尾（与折叠态细进度条同一口径）
  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (duration <= 0) return
    const step = 5
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      const delta = e.key === 'ArrowRight' ? step : -step
      onSeek(Math.max(0, Math.min(duration, currentTime + delta)))
    } else if (e.key === 'Home') {
      e.preventDefault()
      onSeek(0)
    } else if (e.key === 'End') {
      e.preventDefault()
      onSeek(duration)
    }
  }, [currentTime, duration, onSeek])

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '0 4px' }}>
      <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', minWidth: 36, textAlign: 'right', fontFamily: 'var(--font-mono)' }}>{formattedCurrent}</span>
      <div
        role="slider"
        aria-label="播放进度"
        aria-valuemin={0}
        aria-valuemax={Math.round(duration * 100) / 100}
        aria-valuenow={Math.round(currentTime * 100) / 100}
        tabIndex={0}
        className="upb-progress"
        onKeyDown={handleKeyDown}
        onPointerDown={handlePointerDown}
        style={{
          flex: 1, background: 'var(--upb-track)',
          borderRadius: 2, cursor: isDragging ? 'grabbing' : 'grab',
          position: 'relative',
        }}
      >
        <div style={{
          position: 'absolute', left: 0, top: 0, height: '100%',
          width: `${progress * 100}%`,
          background: 'linear-gradient(90deg, var(--accent), var(--accent-hover))',
          borderRadius: 2, transition: isDragging ? 'none' : 'width var(--transition-progress)',
        }} />
        {/* 常驻手柄：原先只在拖拽时出现，用户不易发现进度条可拖动/点击跳转 */}
        {duration > 0 && (
          <div style={{
            position: 'absolute', left: `${progress * 100}%`, top: '50%',
            transform: 'translate(-50%, -50%)',
            width: isDragging ? 12 : 9, height: isDragging ? 12 : 9,
            background: 'var(--accent)', borderRadius: '50%',
            boxShadow: '0 0 6px var(--accent-glow)',
            pointerEvents: 'none',
            transition: isDragging ? 'none' : 'left var(--transition-progress), width var(--transition-fast), height var(--transition-fast)',
          }} />
        )}
      </div>
      <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', minWidth: 36, fontFamily: 'var(--font-mono)' }}>{formattedDuration}</span>
    </div>
  )
}

// ============================================================================
// 子组件：音量控制
// ============================================================================

export const UpbVolume = React.memo(function UpbVolume({ volume, isMuted, onVolumeChange, onToggleMute }: UpbVolumeProps) {
  const volumeIcon = isMuted || volume === 0 ? 'VolumeX' : volume < 0.5 ? 'Volume1' : 'Volume2'
  // 已填充比例：原生 range 在 WebKit 下不画进度，用渐变背景补上「当前音量 → 轨道」的视觉分段
  const pct = Math.round((isMuted ? 0 : volume) * 100)

  return (
    <div className="upb-volume" style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
      <button
        onClick={onToggleMute}
        title={isMuted ? '取消静音' : '静音'}
        aria-label={isMuted ? '取消静音' : '静音'}
        className="upb-icon-btn"
        data-active={isMuted}
      >
        <Icon name={volumeIcon as IconName} size="sm" />
      </button>
      {/* 宽度交给 .upb-volume-slider（可收缩）；轨道/手柄样式统一在 index.css */}
      <div className="upb-volume-slider">
        <input
          type="range" min={0} max={1} step={0.01} value={isMuted ? 0 : volume}
          onChange={(e) => onVolumeChange(parseFloat(e.target.value))}
          style={{ background: `linear-gradient(90deg, var(--accent) ${pct}%, var(--upb-track) ${pct}%)` }}
          aria-label="音量调节"
        />
      </div>
    </div>
  )
})
