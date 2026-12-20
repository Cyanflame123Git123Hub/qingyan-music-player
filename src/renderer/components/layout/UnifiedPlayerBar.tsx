/**
 * UnifiedPlayerBar - 统一底部播放控制栏
 *
 * 双态设计：
 * - 折叠态（40px）：封面 + 歌曲名 + 播放控件 + 细进度条 + 展开按钮
 * - 展开态（90px）：完整控制栏（进度条 + 音量 + 播放模式）
 *
 * 交互：
 * - 点击右下角 chevron 按钮切换状态
 * - 过渡动画 300ms ease
 * - 进度条支持拖拽 seek
 * - 统一使用 Icon 组件（lucide-react）
 *
 * 子组件：折叠态见 ./player-bar/CollapsedParts，展开态见 ./player-bar/ExpandedParts
 */

import { useState, useEffect, useRef, useCallback } from 'react'
import { PLAY_MODES } from '@/types'
import { useAudioStore } from '@/stores/audioStore'
import { useQueueStore } from '@/stores/queueStore'
import { useUIStore } from '@/stores/uiStore'
import { Icon } from '@/components/Icon'
import {
  CollapsedSongInfo,
  CollapsedControls,
  CollapsedProgressbar,
  CollapsedVolume,
} from './player-bar/CollapsedParts'
import { UpbSongInfo, UpbControls, UpbVolume } from './player-bar/ExpandedParts'

// ============================================================================
// 主组件：UnifiedPlayerBar
// ============================================================================

export function UnifiedPlayerBar() {
  const currentSong = useAudioStore((s) => s.currentSong)
  const isPlaying = useAudioStore((s) => s.isPlaying)
  const currentTime = useAudioStore((s) => s.currentTime)
  const duration = useAudioStore((s) => s.duration)
  const volume = useAudioStore((s) => s.volume)
  const isMuted = useAudioStore((s) => s.isMuted)
  const queueExhausted = useAudioStore((s) => s.queueExhausted)
  const play = useAudioStore((s) => s.play)
  const pause = useAudioStore((s) => s.pause)
  const seek = useAudioStore((s) => s.seek)
  const setVolume = useAudioStore((s) => s.setVolume)
  const toggleMute = useAudioStore((s) => s.toggleMute)
  const queueMode = useQueueStore((s) => s.mode)
  const setQueueMode = useQueueStore((s) => s.setQueueMode)
  const playerCollapsed = useUIStore((s) => s.playerCollapsed)
  const togglePlayerCollapsed = useUIStore((s) => s.togglePlayerCollapsed)
  // 居中收窄播放栏需避开左侧导航：侧边栏宽度随折叠态变化（240/64）
  const sidebarCollapsed = useUIStore((s) => s.sidebarCollapsed)
  const sidebarW = sidebarCollapsed ? 64 : 240
  const audioError = useUIStore((s) => s.audioError)
  const clearAudioError = useUIStore((s) => s.clearAudioError)

  const COLLAPSED_H = 40
  const EXPANDED_H = 90
  const TOGGLE_SIZE = 22 // 展开/折叠按钮边长
  const curH = playerCollapsed ? COLLAPSED_H : EXPANDED_H

  const cycleMode = useCallback(() => {
    const currentIdx = PLAY_MODES.indexOf(queueMode)
    const nextMode = PLAY_MODES[(currentIdx + 1) % PLAY_MODES.length]
    setQueueMode(nextMode)
  }, [queueMode, setQueueMode])

  const togglePlayPause = useCallback(() => {
    if (isPlaying) pause()
    else play()
  }, [isPlaying, play, pause])

  // ── 播放列表边界反馈（Toast 提示） ──
  const edgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [edgeFeedback, setEdgeFeedback] = useState<{ message: string; type: 'start' | 'end' | 'empty' } | null>(null)
  const showEdgeFeedback = useCallback((type: 'start' | 'end' | 'empty') => {
    if (edgeTimerRef.current) clearTimeout(edgeTimerRef.current)
    const message = type === 'start' ? '已播放到第一首' : type === 'end' ? '播放列表已结束' : '无播放队列'
    setEdgeFeedback({ message, type })
    edgeTimerRef.current = setTimeout(() => setEdgeFeedback(null), 1800)
  }, [])

  const handlePlayPrev = useCallback(() => {
    const qs = useQueueStore.getState()
    // 无上一首可切时给边界提示，避免静默 no-op。判据是「peekPrev 是否为 null」而非模式：
    // 旧代码只在 sequential 下提示，导致循环/随机/单曲模式下队列为空（如重启后队列校验被丢弃
    // 而 currentSong 仍在）时按上一首毫无反应。
    if (!qs.peekPrev()) {
      showEdgeFeedback(qs.items.length === 0 ? 'empty' : 'start')
      return
    }
    // P4/P7（播放模式审核）：按钮点击属于用户手动切歌——单曲循环下切到上一首而非重播当前曲
    useAudioStore.getState().playPrev({ manual: true })
  }, [showEdgeFeedback])

  const handlePlayNext = useCallback(() => {
    const qs = useQueueStore.getState()
    // 同上：基于 peekNext 是否为 null 拦截，队列空时提示「无播放队列」
    if (!qs.peekNext()) {
      showEdgeFeedback(qs.items.length === 0 ? 'empty' : 'end')
      return
    }
    // P4（播放模式审核）：手动下一首在单曲循环下切到下一首，而非重播当前曲
    useAudioStore.getState().playNext({ manual: true })
  }, [showEdgeFeedback])

  // 清理 edge feedback timer
  useEffect(() => {
    return () => { if (edgeTimerRef.current) clearTimeout(edgeTimerRef.current) }
  }, [])

  // 队列耗尽时自动显示 Toast（onEnded 自动续播到队尾时由 audioStore 触发）
  // 延迟一帧执行，避免同步 setState 触发 lint react-hooks/set-state-in-effect
  useEffect(() => {
    if (queueExhausted) {
      const id = setTimeout(() => showEdgeFeedback('end'), 0)
      return () => clearTimeout(id)
    }
  }, [queueExhausted, showEdgeFeedback])

  // P0-A: 播放/加载失败 Toast —— 3s 后自动清除
  useEffect(() => {
    if (!audioError) return
    const id = setTimeout(() => clearAudioError(), 3000)
    return () => clearTimeout(id)
  }, [audioError, clearAudioError])

  return (
    // 外层定位区：全宽透明，仅用于在「侧边栏右侧的剩余空间」内水平居中播放栏卡片。
    // 左侧留白 = 侧边栏宽 + 16px 间距，保证播放栏不再遮盖侧边栏底部的迷你播放器按钮；
    // pointerEvents 置 none 让留白区鼠标穿透，卡片本身恢复 auto 可交互。
    <div
      className="player-bar-zone"
      style={{
        position: 'fixed',
        left: 0,
        right: 0,
        bottom: 10,
        display: 'flex',
        justifyContent: 'center',
        padding: `0 16px 0 ${sidebarW + 16}px`,
        pointerEvents: 'none',
        zIndex: 100,
      }}
    >
    <footer
      className={`player-bar-card unified-player-bar ${playerCollapsed ? 'upb--collapsed' : 'upb--expanded'}`}
      style={{
        position: 'relative',
        width: '100%',
        maxWidth: 860,
        height: curH,
        background: 'var(--glass-panel)',
        backdropFilter: 'blur(var(--blur-md))',
        WebkitBackdropFilter: 'blur(var(--blur-md))',
        border: '1px solid var(--border-glass)',
        borderRadius: 14,
        display: 'flex',
        flexDirection: 'column',
        boxShadow: '0 -4px 32px var(--shadow-deep), inset 0 1px 0 var(--inset-highlight)',
        overflow: 'hidden',
        transition: 'height var(--transition-normal)',
        pointerEvents: 'auto',
      }}
      role="region"
      aria-label="播放控制"
    >
      {/* 主控制区 */}
      <div style={{
        flex: 1,
        display: 'flex',
        alignItems: 'center',
        padding: playerCollapsed ? '0 10px' : '0 16px',
        gap: 10,
        minHeight: curH,
        overflow: 'hidden',
      }}>
        {/* 左侧：歌曲信息 */}
        {currentSong ? (
          playerCollapsed ? (
            <CollapsedSongInfo title={currentSong.title} artist={currentSong.artist} isPlaying={isPlaying} cover={currentSong.cover} />
          ) : (
            <UpbSongInfo title={currentSong.title} artist={currentSong.artist} isPlaying={isPlaying} cover={currentSong.cover} />
          )
        ) : playerCollapsed ? null : (
          <span style={{ color: 'var(--text-muted)', fontSize: 'var(--fs-md)', flex: 1 }}>未选择歌曲</span>
        )}

        {/* 中央：播放控件 */}
        {currentSong ? (
          playerCollapsed ? (
            <CollapsedControls
              isPlaying={isPlaying}
              onPrev={handlePlayPrev}
              onPlayPause={togglePlayPause}
              onNext={handlePlayNext}
              mode={queueMode}
              onCycleMode={cycleMode}
            />
          ) : (
            <UpbControls
              isPlaying={isPlaying}
              currentTime={currentTime}
              duration={duration}
              mode={queueMode}
              onPrev={handlePlayPrev}
              onPlayPause={togglePlayPause}
              onNext={handlePlayNext}
              onCycleMode={cycleMode}
              onSeek={seek}
            />
          )
        ) : null}

        {/* 右侧：音量 + 展开/折叠切换（内联在控件行末尾，双态垂直居中，不再悬浮重叠） */}
        {playerCollapsed ? (
          <CollapsedVolume volume={volume} isMuted={isMuted} onToggleMute={toggleMute} />
        ) : (
          <UpbVolume volume={volume} isMuted={isMuted} onVolumeChange={setVolume} onToggleMute={toggleMute} />
        )}

        {/* 展开/折叠切换按钮：内联跟随音量之后，随行居中，位置恒定不错乱 */}
        <button
          onClick={togglePlayerCollapsed}
          title={playerCollapsed ? '展开播放栏' : '折叠播放栏'}
          aria-label={playerCollapsed ? '展开播放栏' : '折叠播放栏'}
          style={{
            flexShrink: 0,
            width: TOGGLE_SIZE,
            height: TOGGLE_SIZE,
            background: 'var(--glass-subtle)',
            border: '1px solid var(--border-glass)',
            borderRadius: 5,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--text-muted)',
            transition: 'background var(--transition-fast), color var(--transition-fast)',
            padding: 0,
          }}
          onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'var(--glass-hover)'; (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-primary)' }}
          onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'var(--glass-subtle)'; (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-muted)' }}
        >
          <Icon name={playerCollapsed ? 'ChevronUp' : 'ChevronDown'} size="sm" />
        </button>
      </div>

      {/* 折叠态细进度条 */}
      {currentSong && playerCollapsed && (
        <CollapsedProgressbar currentTime={currentTime} duration={duration} onSeek={seek} />
      )}

      {/* ── 播放列表边界反馈 Toast（相对卡片定位，悬浮于卡片上方） ── */}
      {edgeFeedback && (
        <div style={{
          position: 'absolute',
          bottom: 'calc(100% + 8px)',
          left: '50%',
          transform: 'translateX(-50%)',
          background: 'var(--glass-strong)',
          backdropFilter: 'blur(12px)',
          border: '1px solid var(--border-accent)',
          borderRadius: 8,
          padding: '6px 16px',
          fontSize: 'var(--fs-sm)',
          color: 'var(--accent)',
          zIndex: 101,
          pointerEvents: 'none',
          whiteSpace: 'nowrap',
          transition: 'bottom var(--transition-normal)',
        }}>
          {edgeFeedback.message}
        </div>
      )}

      {/* ── P0-A: 播放/加载失败 Toast（audioError 非空时渲染） ── */}
      {audioError && (
        <div
          role="alert"
          style={{
            position: 'absolute',
            bottom: 'calc(100% + 8px)',
            left: '50%',
            transform: 'translateX(-50%)',
            background: 'var(--glass-strong)',
            backdropFilter: 'blur(12px)',
            border: '1px solid var(--danger-border)',
            borderRadius: 8,
            padding: '6px 14px',
            fontSize: 'var(--fs-sm)',
            color: 'var(--danger)',
            zIndex: 103,
            pointerEvents: 'none',
            whiteSpace: 'nowrap',
            maxWidth: 'min(80vw, 480px)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
          title={audioError}
        >
          {audioError}
        </div>
      )}
    </footer>
    </div>
  )
}
