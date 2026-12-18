/**
 * MiniPlayerApp - 迷你播放器条状控件
 *
 * 从 MiniPlayerApp 抽出：可拖拽的进度条与音量条（均基于 Pointer 事件）。
 */

import React, { useState, useRef, useCallback } from 'react'
import { Icon } from '@/components/Icon'

// ─── 工具 ────────────────────────────────────────────────────
function formatTime(s: number): string {
  if (!isFinite(s) || s < 0) return '0:00'
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${sec.toString().padStart(2, '0')}`
}

// ─── 子组件：进度条 ──────────────────────────────────────────
interface ProgressStripProps {
  currentTime: number
  duration: number
  onSeek: (t: number) => void
  expanded: boolean
}

export function ProgressStrip({ currentTime, duration, onSeek, expanded }: ProgressStripProps) {
  const barRef = useRef<HTMLDivElement>(null)
  const [hovered, setHovered] = useState(false)
  const [dragging, setDragging] = useState(false)
  const percent = duration > 0 ? (currentTime / duration) * 100 : 0

  // 声明顺序：被 handlePointerDown 引用的函数需先声明（React Compiler 要求）
  const updateProgress = useCallback((e: React.PointerEvent) => {
    const rect = barRef.current?.getBoundingClientRect()
    if (!rect || !duration) return
    const p = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    onSeek(p * duration)
  }, [duration, onSeek])

  const handlePointerMove = useCallback((ev: PointerEvent) => {
    if (!dragging) return
    const rect = barRef.current?.getBoundingClientRect()
    if (!rect || !duration) return
    const p = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width))
    onSeek(p * duration)
  }, [dragging, duration, onSeek])

  const handlePointerUp = useCallback(function handleProgressPointerUp() {
    setDragging(false)
    window.removeEventListener('pointermove', handlePointerMove)
    window.removeEventListener('pointerup', handleProgressPointerUp)
  }, [handlePointerMove])

  // 依赖必须完整：否则换曲后仍持有旧 duration，点击会 seek 到错误位置
  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    setDragging(true)
    updateProgress(e)
    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
  }, [updateProgress, handlePointerMove, handlePointerUp])

  if (!expanded) return null

  return (
    <div style={{ padding: '0 12px 6px', display: 'flex', alignItems: 'center', gap: 8 }}>
      <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', width: 30, textAlign: 'right', fontVariantNumeric: 'tabular-nums', fontFamily: 'var(--font-mono)' }}>
        {formatTime(currentTime)}
      </span>
      <div
        ref={barRef}
        role="slider"
        aria-label="播放进度"
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(currentTime)}
        aria-valuetext={`${formatTime(currentTime)} / ${formatTime(duration)}`}
        tabIndex={0}
        onKeyDown={(e) => {
          if (!duration || duration <= 0) return
          const step = 5
          let next: number | null = null
          if (e.key === 'ArrowRight') next = currentTime + step
          else if (e.key === 'ArrowLeft') next = currentTime - step
          else if (e.key === 'Home') next = 0
          else if (e.key === 'End') next = duration
          if (next !== null) {
            e.preventDefault()
            onSeek(Math.max(0, Math.min(duration, next)))
          }
        }}
        onPointerDown={handlePointerDown}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        style={{
          flex: 1,
          height: dragging ? 6 : 4,
          background: 'var(--glass-card)',
          borderRadius: 2,
          cursor: 'pointer',
          position: 'relative',
          outline: 'none',
          transition: 'height var(--transition-fast)',
        }}
        onFocus={(e) => { e.currentTarget.style.outline = '2px solid var(--accent)'; e.currentTarget.style.outlineOffset = '2px' }}
        onBlur={(e) => { e.currentTarget.style.outline = 'none' }}
      >
        <div style={{
          height: '100%',
          width: `${percent}%`,
          background: 'linear-gradient(90deg, var(--accent), var(--accent-soft))',
          borderRadius: 2,
          transition: dragging ? 'none' : 'width var(--transition-progress)',
        }} />
        {(hovered || dragging) && (
          <div style={{
            position: 'absolute',
            right: -5,
            top: '50%',
            transform: 'translateY(-50%)',
            width: 10,
            height: 10,
            borderRadius: '50%',
            background: 'var(--text-on-accent)',
            boxShadow: '0 0 6px var(--accent-glow)',
          }} />
        )}
      </div>
      <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', width: 30, fontVariantNumeric: 'tabular-nums', fontFamily: 'var(--font-mono)' }}>
        {formatTime(duration)}
      </span>
    </div>
  )
}

// ─── 子组件：音量控制 ────────────────────────────────────────
interface VolumeStripProps {
  volume: number
  isMuted: boolean
  onVolumeChange: (v: number) => void
  onToggleMute: () => void
  expanded: boolean
}

export function VolumeStrip({ volume, isMuted, onVolumeChange, onToggleMute, expanded }: VolumeStripProps) {
  const volRef = useRef<HTMLDivElement>(null)
  const [hovered, setHovered] = useState(false)
  const [dragging, setDragging] = useState(false)
  const effectiveVol = isMuted ? 0 : volume
  // 紧凑内联短滑块（与播放按钮同行用），取代原全宽独占行版本
  const SLIDER_W = 64

  // 声明顺序：被 handlePointerDown 引用的函数需先声明（React Compiler 要求）
  const updateVolume = useCallback((e: React.PointerEvent) => {
    const rect = volRef.current?.getBoundingClientRect()
    if (!rect) return
    const p = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    // 音量契约与 audioStore 一致：0–1（显示时再乘 100 转百分比）
    onVolumeChange(p)
  }, [onVolumeChange])

  const handlePointerMove = useCallback((ev: PointerEvent) => {
    if (!dragging) return
    const rect = volRef.current?.getBoundingClientRect()
    if (!rect) return
    const p = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width))
    onVolumeChange(p)
  }, [dragging, onVolumeChange])

  const handlePointerUp = useCallback(function handleVolumePointerUp() {
    setDragging(false)
    window.removeEventListener('pointermove', handlePointerMove)
    window.removeEventListener('pointerup', handleVolumePointerUp)
  }, [handlePointerMove])

  // 依赖必须完整：保持与当前回调一致，避免拖拽沿用旧闭包
  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    setDragging(true)
    updateVolume(e)
    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
  }, [updateVolume, handlePointerMove, handlePointerUp])

  return (
    <div style={{
      display: 'flex',
      alignItems: 'center',
      gap: 6,
      // 内联控件：由 MiniPlayerApp 塞进播放控制行（展开态显示）；
      // 不再独占一行，避免小窗内音量条拖拽区过长
      opacity: expanded ? 1 : 0,
      transition: 'opacity var(--transition-fast)',
      flexShrink: 0,
    }}>
      <button
        onClick={onToggleMute}
        title={isMuted ? '取消静音' : '静音'}
        aria-label={isMuted ? '取消静音' : '静音'}
        style={{
          background: 'none',
          border: 'none',
          cursor: 'pointer',
          color: 'var(--text-secondary)',
          fontSize: 'var(--fs-sm)',
          padding: 0,
          lineHeight: 1,
          flexShrink: 0,
        }}
      >
        {isMuted || effectiveVol === 0 ? (
          <Icon name="VolumeX" size="xs" />
        ) : effectiveVol < 0.5 ? (
          <Icon name="Volume1" size="xs" />
        ) : (
          <Icon name="Volume2" size="xs" />
        )}
      </button>
      <div
        ref={volRef}
        role="slider"
        aria-label="音量调节"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(effectiveVol * 100)}
        aria-valuetext={`${Math.round(effectiveVol * 100)}%`}
        tabIndex={0}
        onKeyDown={(e) => {
          const step = 0.1
          let next: number | null = null
          if (e.key === 'ArrowUp' || e.key === 'ArrowRight') next = Math.min(1, volume + step)
          else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') next = Math.max(0, volume - step)
          else if (e.key === 'Home') next = 0
          else if (e.key === 'End') next = 1
          if (next !== null) {
            e.preventDefault()
            onVolumeChange(Math.round(next * 100) / 100)
          }
        }}
        onPointerDown={handlePointerDown}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        style={{
          width: SLIDER_W,
          height: dragging ? 6 : 4,
          background: 'var(--glass-card)',
          borderRadius: 2,
          cursor: 'pointer',
          position: 'relative',
          outline: 'none',
          transition: 'height var(--transition-fast)',
          flexShrink: 0,
        }}
        onFocus={(e) => { e.currentTarget.style.outline = '2px solid var(--accent)'; e.currentTarget.style.outlineOffset = '2px' }}
        onBlur={(e) => { e.currentTarget.style.outline = 'none' }}
      >
        <div style={{
          height: '100%',
          width: `${effectiveVol * 100}%`,
          background: 'linear-gradient(90deg, var(--accent), var(--accent-soft))',
          borderRadius: 2,
          transition: dragging ? 'none' : 'width var(--transition-progress)',
        }} />
        {(hovered || dragging) && (
          <div style={{
            position: 'absolute',
            left: `${effectiveVol * 100}%`,
            top: '50%',
            transform: 'translate(-50%, -50%)',
            width: 10,
            height: 10,
            borderRadius: '50%',
            background: 'var(--text-on-accent)',
            boxShadow: '0 0 6px var(--accent-glow)',
          }} />
        )}
      </div>
    </div>
  )
}
