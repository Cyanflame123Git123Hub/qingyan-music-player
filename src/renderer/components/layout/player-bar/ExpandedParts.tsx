/**
 * UnifiedPlayerBar - 展开态子组件
 *
 * 从 UnifiedPlayerBar 抽出：展开态（90px）的歌曲信息、播放控制、进度条、音量控制。
 */

import React, { useState, useEffect, useRef, useCallback } from 'react'
import type { PlayMode } from '@/types'
import { formatDuration } from '@/utils/helpers'
import { Icon, type IconName } from '@/components/Icon'

// ============================================================================
// 类型
// ============================================================================

export interface UpbSongInfoProps {
  title: string
  artist: string
  isPlaying: boolean
  cover?: string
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

export const UpbSongInfo = React.memo(function UpbSongInfo({ title, artist, cover, isPlaying }: UpbSongInfoProps) {
  return (
    <div className="upb-song" style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: '0 0 200px' }}>
      {cover ? (
        <img src={cover} alt="" style={{ width: 48, height: 48, borderRadius: 8, objectFit: 'cover', boxShadow: 'var(--shadow-accent)', flexShrink: 0 }} />
      ) : (
        <div style={{ width: 48, height: 48, borderRadius: 8, background: 'var(--glass-subtle)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
          <Icon name="Music" size="md" style={{ color: 'var(--text-muted)', opacity: 0.5 }} />
        </div>
      )}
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

const MODE_CONFIG: Record<string, { icon: string; label: string }> = {
  sequential: { icon: 'List', label: '顺序' },
  single: { icon: 'Repeat1', label: '单曲循环' },
  loop: { icon: 'Repeat', label: '列表循环' },
  shuffle: { icon: 'Shuffle', label: '随机' },
}

export const UpbControls = React.memo(function UpbControls({ isPlaying, currentTime, duration, mode, onPrev, onPlayPause, onNext, onCycleMode, onSeek }: UpbControlsProps) {
  const modeConfig = MODE_CONFIG[mode]

  const btnStyle = (active: boolean): React.CSSProperties => ({
    background: active ? 'var(--accent-light)' : 'transparent',
    border: 'none',
    color: active ? 'var(--accent)' : 'var(--text-secondary)',
    cursor: 'pointer',
    padding: '6px 8px',
    borderRadius: 6,
    display: 'flex',
    alignItems: 'center',
    transition: 'all var(--transition-fast)',
  })

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 1, maxWidth: 600, minWidth: 200 }}>
      {/* 控制按钮行 */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}>
        <button onClick={onPrev} title="上一首" aria-label="上一首" style={btnStyle(false)}
          onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'var(--glass-hover)' }}
          onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}>
          <Icon name="SkipBack" size="sm" />
        </button>
        <button onClick={onPlayPause} title={isPlaying ? '暂停' : '播放'} aria-label={isPlaying ? '暂停' : '播放'}
          style={{ ...btnStyle(true), padding: '6px 14px', borderRadius: 20, minWidth: 44, justifyContent: 'center' }}
          onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'var(--accent-glow)' }}
          onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'var(--accent-light)' }}>
          <Icon name={isPlaying ? 'Pause' : 'Play'} size="sm" />
        </button>
        <button onClick={onNext} title="下一首" aria-label="下一首" style={btnStyle(false)}
          onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'var(--glass-hover)' }}
          onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}>
          <Icon name="SkipForward" size="sm" />
        </button>
        <button onClick={onCycleMode} title={`播放模式：${modeConfig?.label}`} aria-label="切换播放模式" style={btnStyle(mode !== 'sequential')}
          onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'var(--glass-hover)' }}
          onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = mode !== 'sequential' ? 'var(--accent-light)' : 'transparent' }}>
          <Icon name={modeConfig?.icon as IconName} size="sm" />
        </button>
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
  const dragRef = useRef<{ startX: number; startProgress: number; width: number } | null>(null)
  const isDraggingRef = useRef(false)

  const progress = duration > 0 ? currentTime / duration : 0
  const formattedCurrent = formatDuration(currentTime)
  const formattedDuration = formatDuration(duration)

  const updateProgress = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    onSeek(ratio * duration)
  }, [duration, onSeek])

  const handlePointerMove = useCallback((e: globalThis.MouseEvent) => {
    if (!dragRef.current) return
    const dx = e.clientX - dragRef.current.startX
    // 按轨道真实宽度换算位移比例；宽度取不到时退回 400 兜底，避免除零
    const trackWidth = dragRef.current.width || 400
    const newProgress = Math.max(0, Math.min(1, dragRef.current.startProgress + dx / trackWidth))
    onSeek(newProgress * duration)
  }, [duration, onSeek])

  const handlePointerUp = useCallback(function handleProgressPointerUp() {
    setIsDragging(false)
    isDraggingRef.current = false
    dragRef.current = null
    window.removeEventListener('pointermove', handlePointerMove)
    window.removeEventListener('pointerup', handleProgressPointerUp)
  }, [handlePointerMove])

  const handlePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    setIsDragging(true)
    isDraggingRef.current = true
    // 记录轨道宽度，供拖拽时按真实像素比例换算
    dragRef.current = { startX: e.clientX, startProgress: progress, width: e.currentTarget.getBoundingClientRect().width }
    updateProgress(e)
    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [progress, updateProgress])

  // cleanup
  useEffect(() => {
    return () => {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '0 4px' }}>
      <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', minWidth: 36, textAlign: 'right', fontFamily: 'var(--font-mono)' }}>{formattedCurrent}</span>
      <div
        role="slider"
        aria-label="播放进度"
        aria-valuemin={0}
        aria-valuemax={Math.round(duration * 100) / 100}
        aria-valuenow={Math.round(currentTime * 100) / 100}
        onPointerDown={handlePointerDown}
        style={{
          flex: 1, height: 4, background: 'var(--glass-subtle)',
          borderRadius: 2, cursor: isDragging ? 'grabbing' : 'grab',
          position: 'relative', transition: 'height var(--transition-fast)',
        }}
        onMouseEnter={(e) => { if (!isDraggingRef.current) (e.currentTarget as HTMLDivElement).style.height = '6px' }}
        onMouseLeave={(e) => { if (!isDraggingRef.current) (e.currentTarget as HTMLDivElement).style.height = '4px' }}
      >
        <div style={{
          position: 'absolute', left: 0, top: 0, height: '100%',
          width: `${progress * 100}%`,
          background: 'linear-gradient(90deg, var(--accent), var(--accent-hover))',
          borderRadius: 2, transition: isDragging ? 'none' : 'width var(--transition-progress)',
        }} />
        {isDragging && (
          <div style={{
            position: 'absolute', left: `${progress * 100}%`, top: '50%',
            transform: 'translate(-50%, -50%)', width: 12, height: 12,
            background: 'var(--text-on-accent)', borderRadius: '50%',
            boxShadow: '0 0 6px var(--accent-glow)',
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

  return (
    <div className="upb-volume" style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
      <button onClick={onToggleMute} title={isMuted ? '取消静音' : '静音'} aria-label={isMuted ? '取消静音' : '静音'}
        style={{
          background: 'transparent', border: 'none',
          color: 'var(--text-secondary)', cursor: 'pointer', padding: 4, borderRadius: 4,
          display: 'flex', alignItems: 'center', transition: 'color var(--transition-fast)',
        }}
        onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-primary)' }}
        onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-secondary)' }}>
        <Icon name={volumeIcon as IconName} size="sm" />
      </button>
      <input
        type="range" min={0} max={1} step={0.01} value={isMuted ? 0 : volume}
        onChange={(e) => onVolumeChange(parseFloat(e.target.value))}
        style={{ width: 80, accentColor: 'var(--accent)', cursor: 'pointer' }}
        aria-label="音量调节"
      />
    </div>
  )
})
