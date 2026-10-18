/**
 * UnifiedPlayerBar - 折叠态子组件
 *
 * 从 UnifiedPlayerBar 抽出：折叠态（40px）的歌曲信息、播放控制、细进度条、音量图标。
 */

import React from 'react'
import { Icon, type IconName } from '@/components/Icon'
import type { PlayMode } from '@/types'

// ============================================================================
// 折叠态歌曲信息（40px 高）
// ============================================================================

export function CollapsedSongInfo({ title, artist, cover, isPlaying }: {
  title: string; artist: string; cover?: string; isPlaying: boolean
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: '0 0 160px' }}>
      {cover ? (
        <img src={cover} alt="" style={{ width: 28, height: 28, borderRadius: 4, objectFit: 'cover', flexShrink: 0 }} />
      ) : (
        <div style={{ width: 28, height: 28, borderRadius: 4, background: 'var(--glass-subtle)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
          <Icon name="Music" size="xs" style={{ color: 'var(--text-muted)', opacity: 0.5 }} />
        </div>
      )}
      <div style={{ minWidth: 0, overflow: 'hidden' }}>
        <div style={{
          fontSize: 'var(--fs-sm)', fontWeight: 600, color: isPlaying ? 'var(--accent)' : 'var(--text-primary)',
          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
          transition: 'color var(--transition-fast)',
        }}>{title}</div>
        <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{artist}</div>
      </div>
    </div>
  )
}

// ============================================================================
// 折叠态控制按钮（无进度条，含播放模式）
// ============================================================================

const COLLAPSED_MODE_ICON: Record<PlayMode, IconName> = {
  sequential: 'List',
  single: 'Repeat1',
  loop: 'Repeat',
  shuffle: 'Shuffle',
}

const COLLAPSED_MODE_LABEL: Record<PlayMode, string> = {
  sequential: '顺序播放',
  single: '单曲循环',
  loop: '列表循环',
  shuffle: '随机播放',
}

export function CollapsedControls({ isPlaying, onPrev, onPlayPause, onNext, mode, onCycleMode }: {
  isPlaying: boolean; onPrev: () => void; onPlayPause: () => void; onNext: () => void
  /** 当前播放模式（可选，传入后显示模式图标按钮） */
  mode?: PlayMode
  /** 循环切换播放模式（可选） */
  onCycleMode?: () => void
}) {
  const btnS: React.CSSProperties = {
    background: 'transparent', border: 'none', color: 'var(--text-secondary)',
    cursor: 'pointer', padding: '4px 5px', borderRadius: 4,
    display: 'flex', alignItems: 'center', transition: 'color var(--transition-fast)',
  }
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 1 }}>
      <button onClick={onPrev} title="上一首" aria-label="上一首" style={btnS}
        onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-primary)' }}
        onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-secondary)' }}>
        <Icon name="SkipBack" size="sm" />
      </button>
      <button onClick={onPlayPause} title={isPlaying ? '暂停' : '播放'} aria-label={isPlaying ? '暂停' : '播放'}
        style={{ ...btnS, padding: '4px 10px', borderRadius: 12 }}
        onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--accent)' }}
        onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-secondary)' }}>
        <Icon name={isPlaying ? 'Pause' : 'Play'} size="sm" />
      </button>
      <button onClick={onNext} title="下一首" aria-label="下一首" style={btnS}
        onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-primary)' }}
        onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-secondary)' }}>
        <Icon name="SkipForward" size="sm" />
      </button>
      {mode && onCycleMode && (
        <button
          onClick={onCycleMode}
          title={`播放模式：${COLLAPSED_MODE_LABEL[mode]}`}
          aria-label="切换播放模式"
          style={{ ...btnS, color: mode !== 'sequential' ? 'var(--accent)' : 'var(--text-secondary)', background: mode !== 'sequential' ? 'var(--accent-light)' : 'transparent' }}
          onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--accent)' }}
          onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.color = mode !== 'sequential' ? 'var(--accent)' : 'var(--text-secondary)' }}>
          <Icon name={COLLAPSED_MODE_ICON[mode]} size="sm" />
        </button>
      )}
    </div>
  )
}

// ============================================================================
// 折叠态细进度条（2px 高，可点击 seek）
// ============================================================================

export function CollapsedProgressbar({ currentTime, duration, onSeek }: {
  currentTime: number; duration: number; onSeek: (time: number) => void
}) {
  const progress = duration > 0 ? currentTime / duration : 0
  const step = 5
  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (duration <= 0) return
    const t = Math.max(0, Math.min(duration, currentTime + (step * (e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0))))
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); onSeek(t) }
    else if (e.key === 'Home') { e.preventDefault(); onSeek(0) }
    else if (e.key === 'End') { e.preventDefault(); onSeek(duration) }
  }
  return (
    <div
      role="slider"
      aria-label="播放进度"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(progress * 100)}
      aria-valuetext={`${Math.floor(currentTime / 60)}:${String(Math.floor(currentTime % 60)).padStart(2, '0')} / ${Math.floor(duration / 60)}:${String(Math.floor(duration % 60)).padStart(2, '0')}`}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: 2, background: 'var(--glass-subtle)', cursor: 'pointer', outline: 'none' }}
      onClick={(e) => {
        const rect = e.currentTarget.getBoundingClientRect()
        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
        onSeek(ratio * duration)
      }}
      onFocus={(e) => { e.currentTarget.style.outline = `2px solid var(--accent)`; e.currentTarget.style.outlineOffset = '2px' }}
      onBlur={(e) => { e.currentTarget.style.outline = 'none' }}
    >
      <div style={{
        height: '100%', width: `${progress * 100}%`,
        background: 'linear-gradient(90deg, var(--accent), var(--accent-hover))',
        borderRadius: 1,
        transition: 'width var(--transition-progress)',
      }} />
    </div>
  )
}

// ============================================================================
// 折叠态音量图标（仅静音按钮）
// ============================================================================

export function CollapsedVolume({ volume, isMuted, onToggleMute }: { volume: number; isMuted: boolean; onToggleMute: () => void }) {
  const volumeIcon = isMuted || volume === 0 ? 'VolumeX' : volume < 0.5 ? 'Volume1' : 'Volume2'
  return (
    <button onClick={onToggleMute} title={isMuted ? '取消静音' : '静音'} aria-label={isMuted ? '取消静音' : '静音'}
      style={{
        background: 'transparent', border: 'none', color: 'var(--text-muted)',
        cursor: 'pointer', padding: '2px 4px', borderRadius: 4,
        display: 'flex', alignItems: 'center', transition: 'color var(--transition-fast)', flexShrink: 0,
      }}
      onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-primary)' }}
      onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-muted)' }}>
      <Icon name={volumeIcon as IconName} size="sm" />
    </button>
  )
}
