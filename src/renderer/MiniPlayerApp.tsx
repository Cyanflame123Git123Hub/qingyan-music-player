/**
 * MiniPlayerApp - 桌面悬浮迷你播放器
 *
 * 功能：
 * - 桌面悬浮拖拽移动（通过 IPC 实时更新窗口位置）
 * - 播放/暂停、上一首/下一首
 * - 进度条拖拽
 * - 音量滑块 + 静音切换
 * - 位置记忆（重启后恢复上次位置）
 * - 鼠标悬停展开详细控件，离开自动收起
 * - 拖拽视觉反馈：缩放、边框光晕、阴影提升、幽灵占位、涟漪
 *
 * 拆分：条状控件见 @/components/mini/MiniStrips，
 *       拖拽覆盖层见 @/components/mini/MiniDragOverlay，
 *       拖拽逻辑见 @/hooks/useMiniWindowDrag，音频同步见 @/hooks/useMiniAudioSync。
 */

import { useState, useRef, useCallback, useEffect, useMemo } from 'react'
import { useAudioStore } from '@/stores/audioStore'
import { useQueueStore } from '@/stores/queueStore'
import { useUIStore } from '@/stores/uiStore'
import { PLAY_MODES } from '@/types'
import { PLAY_MODE_META } from '@/components/layout/player-bar/modeMeta'
import { LayoutModeSwitch } from '@/components/layout/LayoutModeSwitch'
import { Icon } from '@/components/Icon'
import { resolveCoverUrl } from '@/utils/coverUrl'
import { ProgressStrip, VolumeStrip } from '@/components/mini/MiniStrips'
import { MiniDragOverlay } from '@/components/mini/MiniDragOverlay'
import { useMiniWindowDrag } from '@/hooks/useMiniWindowDrag'
import { useMiniAudioSync, type MiniNeighbors } from '@/hooks/useMiniAudioSync'
import {
  MINI_CARD_WIDTH,
  MINI_CARD_H_COLLAPSED,
  MINI_CARD_H_EXPANDED,
  MINI_MARGIN,
} from '../shared/miniGeometry'

// ─── 原生拖拽区样式（Electron -webkit-app-region）────────────────────
// 标题栏 / 外层为 drag 区（可移动窗口）；交互控件必须标 no-drag，
// 否则点击 X 按钮 / 拖进度 / 拖音量时会被原生窗口拖拽吞掉（对照 Titlebar.tsx 既有模式）。
interface DragStyle extends React.CSSProperties {
  WebkitAppRegion?: 'drag' | 'no-drag'
}
const webkitNoDrag: DragStyle = { WebkitAppRegion: 'no-drag' }

// ─── 常量 ────────────────────────────────────────────────────
const COLLAPSE_DELAY = 3000 // 鼠标离开后自动收起时间
const RESIZE_DELAY   = 260  // 收窄窗口前等待本体高度过渡（0.25s）结束
const DRAG_SCALE     = 0.96 // 拖拽时缩放比

// ─── 主组件 ──────────────────────────────────────────────────
export function MiniPlayerApp() {
  const currentSong  = useAudioStore((s) => s.currentSong)
  const isPlaying    = useAudioStore((s) => s.isPlaying)
  const currentTime  = useAudioStore((s) => s.currentTime)
  const duration     = useAudioStore((s) => s.duration)
  const volume       = useAudioStore((s) => s.volume)
  const isMuted      = useAudioStore((s) => s.isMuted)

  // ── 播放控制：迷你窗口不持有 AudioService，一律转发给主窗口执行 ──
  // 本地先乐观写入镜像状态让控件即时响应，主窗口随后的广播会以真实状态覆盖
  const sendControl = useCallback((action: string, value?: number) => {
    window.electronAPI.sendAudioControl(action, value)
  }, [])
  const handlePlayPause = useCallback(() => {
    const { isPlaying: playing, currentSong } = useAudioStore.getState()
    // 乐观翻转镜像状态，让图标与呼吸点即时响应；主窗口随后的广播会以真实状态覆盖。
    // 无歌曲时主窗口不会开始播放，此时不翻转，避免留下与实际相反的错误图标
    if (playing) useAudioStore.setState({ isPlaying: false })
    else if (currentSong) useAudioStore.setState({ isPlaying: true })
    sendControl('play-pause')
  }, [sendControl])
  const handlePrev = useCallback(() => sendControl('prev'), [sendControl])
  const handleNext = useCallback(() => sendControl('next'), [sendControl])
  // 播放模式：乐观更新镜像 + 转发主窗口切模式（主窗口广播为准）
  const playMode = useQueueStore((s) => s.mode)
  const handleCycleMode = useCallback(() => {
    const current = useQueueStore.getState().mode
    const next = PLAY_MODES[(PLAY_MODES.indexOf(current) + 1) % PLAY_MODES.length]
    useQueueStore.setState({ mode: next })
    sendControl('cycle-play-mode')
  }, [sendControl])
  const handleSeek = useCallback((t: number) => {
    useAudioStore.setState({ currentTime: t })
    sendControl('seek', t)
  }, [sendControl])
  const handleVolumeChange = useCallback((v: number) => {
    useAudioStore.setState({ volume: v, isMuted: v === 0 })
    sendControl('volume', v)
  }, [sendControl])
  const handleToggleMute = useCallback(() => {
    useAudioStore.setState((s) => ({ isMuted: !s.isMuted }))
    sendControl('mute')
  }, [sendControl])

  const [expanded, setExpanded] = useState(false)
  const collapseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // §10.2 顺序 2：库外未授权文件的可行动回退提示（由主窗口广播，保持展开直到用户处理）
  const [authHint, setAuthHint] = useState(false)
  useEffect(() => {
    const cleanup = window.electronAPI?.onAudioStateError?.(({ reason }) => {
      if (reason === 'unauthorized') {
        setAuthHint(true)
        setExpanded(true)
      }
    })
    return () => cleanup?.()
  }, [])

  // ── 封面点击 → 展开至主窗口播放器：卡片退场过渡 ──
  // 主进程编排：主窗口先上屏聚焦并导航到播放页，本卡片收到退场向量后以 CSS
  // transform（位移 + 缩小 + 淡出）飞向主窗口方向，过渡结束窗口隐藏。
  // 全程 GPU 合成，音频在主窗口持续播放不中断、状态不重置。
  const [exiting, setExiting] = useState(false)
  const [exitVector, setExitVector] = useState<{ dx: number; dy: number; ms: number } | null>(null)
  useEffect(() => {
    let resetTimer: ReturnType<typeof setTimeout> | null = null
    const cleanup = window.electronAPI.onMiniExpanding?.(({ dx, dy, ms }) => {
      setExitVector({ dx, dy, ms })
      setExiting(true)
      if (resetTimer) clearTimeout(resetTimer)
      // 窗口隐藏后复位过渡态，下次显示恢复正常卡片
      resetTimer = setTimeout(() => {
        setExiting(false)
        setExitVector(null)
        setExpanded(false)
      }, ms + 60)
    })
    return () => { cleanup?.(); if (resetTimer) clearTimeout(resetTimer) }
  }, [])

  const handleExpand = useCallback(() => {
    if (exiting) return
    // 乐观收起 hover 展开态，避免退场过程中高度再变化
    setExpanded(false)
    setAuthHint(false)
    window.electronAPI.expandToMain()
  }, [exiting])

  // 右键菜单「打开播放器主界面」：复用封面点击的展开过渡，不另做一套动画
  useEffect(() => {
    const cleanup = window.electronAPI.onMiniMenuExpand?.(() => handleExpand())
    return () => cleanup?.()
  }, [handleExpand])

  // ── 拖拽逻辑（节流上报窗口位置 + 涟漪/幽灵占位状态） ──
  const {
    isDragging, dragOrigin, dragMousePos, ripples,
    onDragAreaMouseDown, onDragAreaMouseUp,
  } = useMiniWindowDrag()

  // ── 音频状态同步（IPC 广播 + 兜底进度轮播） ──
  // 邻曲用于展开态的三首临时列表（上一首 / 正在播 / 下一首），随广播更新
  const [neighbors, setNeighbors] = useState<MiniNeighbors>({ prev: null, next: null })
  useMiniAudioSync(isPlaying, duration, setNeighbors)

  // ── 启动 / 重新显示时主动拉取快照 ──
  // 迷你窗口的镜像状态来自共享 localStorage 里「上次播放」的曲目，主窗口若已停止
  // 或清空队列不会再推送，窗口会一直停在旧状态；这里主动请求主窗口广播真实状态。
  useEffect(() => {
    window.electronAPI.sendAudioControl('request-state')
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        window.electronAPI.sendAudioControl('request-state')
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [])

  // ── 无歌曲 / 播放结束的显式状态：避免把「上次播放」误读为仍在播放 ──
  const playbackStatus = useMemo<'idle' | 'ended' | 'paused' | 'playing'>(() => {
    if (!currentSong) return 'idle'
    if (isPlaying) return 'playing'
    if (duration > 0 && currentTime >= duration - 0.5) return 'ended'
    return 'paused'
  }, [currentSong, isPlaying, duration, currentTime])

  // ── 窗口高度同步：展开立即撑开；收起延后到高度过渡结束，避免过渡期顶部被裁 ──
  useEffect(() => {
    const timer = setTimeout(
      () => window.electronAPI.setMiniWindowExpanded(expanded),
      expanded ? 0 : RESIZE_DELAY,
    )
    return () => clearTimeout(timer)
  }, [expanded])

  // ── 鼠标悬停展开 / 离开收起 ──
  // 菜单与未授权提示期间不得排收起计时：收起态窗口仅 78px，会把 104px 三态菜单裁掉
  const layoutMenuOpenRef = useRef(false)
  const cardHoverRef = useRef(false)
  const scheduleCollapse = useCallback(() => {
    if (authHint || layoutMenuOpenRef.current || cardHoverRef.current) return
    collapseTimerRef.current = setTimeout(() => setExpanded(false), COLLAPSE_DELAY)
  }, [authHint])

  const handleMouseEnter = useCallback(() => {
    cardHoverRef.current = true
    setExpanded(true)
    if (collapseTimerRef.current) clearTimeout(collapseTimerRef.current)
  }, [])

  const handleMouseLeave = useCallback(() => {
    cardHoverRef.current = false
    scheduleCollapse()
  }, [scheduleCollapse])

  // 布局切换菜单展开时保持卡片与窗口展开；菜单关闭后按当前悬停状态恢复常规收起计时
  const handleLayoutMenuOpenChange = useCallback((open: boolean) => {
    layoutMenuOpenRef.current = open
    if (!open) {
      scheduleCollapse()
      return
    }
    setExpanded(true)
    if (collapseTimerRef.current) clearTimeout(collapseTimerRef.current)
  }, [scheduleCollapse])

  const handleClose = () => {
    window.electronAPI.closeMiniWindow()
    useUIStore.getState().setMiniWindowVisible(false)
  }

  return (
    <>
      <style>{`
        @keyframes mp-pulse    { 0%,100% { opacity:1 } 50%        { opacity:0.4 } }
        @keyframes mp-ripple    { 0%      { transform:translate(-50%,-50%) scale(0); opacity:0.5 }
                                  100%    { transform:translate(-50%,-50%) scale(1); opacity:0   } }
        @keyframes mp-float     { 0%,100% { transform:translate(-50%,0) translateY(0) }
                                  50%     { transform:translate(-50%,0) translateY(-3px) } }
        @keyframes mp-fadeIn    { from    { opacity:0; transform:translateY(4px) }
                                  to      { opacity:1; transform:translateY(0)     } }
      `}</style>

      {/* ── 拖拽视觉反馈层（幽灵占位 / 涟漪 / 跟随光标的歌曲浮窗） ── */}
      <MiniDragOverlay
        isDragging={isDragging}
        dragOrigin={dragOrigin}
        dragMousePos={dragMousePos}
        expanded={expanded}
        ripples={ripples}
        currentSong={currentSong}
      />

      {/* ── 播放器本体 ── */}
      <div
        className="mini-player"
        onMouseEnter={handleMouseEnter}
        // 展开动画期间卡片高度变化可能让指针短暂被判定离开（触发 3s 收起计时）；
        // 鼠标再次在卡片上移动时立刻恢复展开并清除计时，避免控件被裁剪后点不到。
        onMouseMove={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        style={{
          position: 'fixed',
          bottom: MINI_MARGIN,
          right: MINI_MARGIN,
          width: MINI_CARD_WIDTH,
          // 收起 38 = 标题栏（内容区归零，消除底部空白）；展开 102 = 标题栏+进度条+控件行
          height: expanded ? MINI_CARD_H_EXPANDED : MINI_CARD_H_COLLAPSED,
          // 拖拽时缩小，正常时恢复；退场时向主窗口方向位移 + 缩小 + 淡出（优先级最高）
          transform: exiting
            ? `translate(${exitVector?.dx ?? 0}px, ${exitVector?.dy ?? 0}px) scale(0.82)`
            : isDragging
              ? `scale(${DRAG_SCALE})`
              : 'scale(1)',
          transformOrigin: 'bottom right',
          opacity: exiting ? 0 : 1,
          pointerEvents: exiting ? 'none' : undefined,
          background: 'var(--mini-player-surface, rgba(20, 20, 40, 0.92))',
          backdropFilter: isDragging ? 'blur(24px)' : 'blur(20px)',
          WebkitBackdropFilter: isDragging ? 'blur(24px)' : 'blur(20px)',
          // 拖拽时边框变为高亮 accent（用 --accent-glow 作强高亮、--glass-hover 作常态描边）
          border: `1.5px solid ${
            isDragging
              ? 'var(--accent-glow)'
              : expanded
                ? 'var(--accent-glow)'
                : 'var(--glass-hover)'
          }`,
          borderRadius: 14,
          // 阴影明显增强（浮起感）。
          // 窗口四周仅 20px 透明边距（360-320 / 78-38 / 130-90），scrim 阴影的
          // 垂直下扩 = offset + blur，超过 20px 会在窗口边被截断。三态均压进 20px 内：
          //   收起 3+14=17px / 展开 4+16=20px / 拖拽 4+16=20px（原 28/48/72px）
          // 拖拽态的浮起感改由 accent 光晕承担（0 0 14px ≤ 20px 边距），不靠放大 scrim。
          boxShadow: isDragging
            ? '0 4px 16px var(--scrim), 0 0 0 1px var(--accent-glow), 0 0 14px var(--accent-light), inset 0 1px 0 var(--inset-highlight)'
            : expanded
              ? '0 4px 16px var(--scrim), 0 0 0 1px var(--accent-glow), inset 0 1px 0 var(--inset-highlight)'
              : '0 3px 14px var(--scrim), inset 0 1px 0 var(--inset-highlight)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          zIndex: 9999,
          // 缩放过渡平滑，其余属性不变；退场时改用位移+淡出的专用过渡曲线
          transition: exiting
            ? `transform ${exitVector?.ms ?? 220}ms cubic-bezier(0.22, 1, 0.36, 1), opacity 200ms ease-out`
            : 'height var(--transition-normal), '
              + 'border-color var(--transition-fast), '
              + 'box-shadow var(--transition-normal), '
              + 'backdrop-filter var(--transition-fast)',
          userSelect: 'none',
          ...(
            { webkitAppRegion: 'drag' } as { webkitAppRegion?: string }
          ),
        }}
      >
        {/* 标题栏拖拽区 */}
        <div
          onMouseDown={onDragAreaMouseDown}
          onMouseUp={onDragAreaMouseUp}
          style={{
            height: 38,
            display: 'flex',
            alignItems: 'center',
            padding: '0 10px',
            gap: 8,
            cursor: isDragging ? 'grabbing' : 'grab',
            ...(
              { webkitAppRegion: 'drag' } as { webkitAppRegion?: string }
            ),
            flexShrink: 0,
            // 拖拽时顶部加一条高亮指示线（--accent-light 高亮 / 常态微描边）
            borderBottom: isDragging
              ? '1px solid var(--accent-light)'
              : '1px solid var(--glass-hover)',
            transition: 'border-bottom-color var(--transition-fast)',
          }}
        >
          {/* 封面：整块为点击热区 → 平滑展开至主窗口播放器（no-drag 防止被拖拽区吞掉） */}
          <button
            onClick={handleExpand}
            title="展开到主播放器"
            aria-label="展开到主播放器"
            data-no-drag
            style={{
              width: 32,
              height: 32,
              padding: 0,
              border: 'none',
              background: 'none',
              borderRadius: 6,
              overflow: 'hidden',
              cursor: 'pointer',
              flexShrink: 0,
              position: 'relative',
              transition: 'transform var(--transition-fast), box-shadow var(--transition-fast)',
              ...webkitNoDrag,
            }}
            onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.transform = 'scale(1.08)' }}
            onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.transform = 'scale(1)' }}
          >
          {currentSong?.cover ? (
            <img
              src={resolveCoverUrl(currentSong.cover) ?? undefined}
              alt=""
              style={{
                width: 32,
                height: 32,
                borderRadius: 6,
                objectFit: 'cover',
                display: 'block',
                pointerEvents: 'none',
                boxShadow: isDragging
                  ? '0 4px 12px var(--scrim), 0 0 8px var(--accent-glow)'
                  : '0 2px 8px var(--scrim)',
                transition: 'box-shadow var(--transition-fast)',
              }}
            />
          ) : (
            <div style={{
              width: 32,
              height: 32,
              borderRadius: 6,
              background: isDragging
                ? 'linear-gradient(135deg, var(--accent-glow), var(--accent-light))'
                : 'linear-gradient(135deg, var(--accent-light), var(--accent-glow))',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 'var(--fs-lg)',
              pointerEvents: 'none',
              border: '1px solid var(--glass-hover)',
              transition: 'background var(--transition-fast)',
            }}>
              <Icon name="Music" size="sm" style={{ opacity: 0.5 }} />
            </div>
          )}
          </button>

          {/* 歌曲信息 */}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="u-truncate" style={{
              fontSize: 'var(--fs-sm)',
              fontWeight: 600,
              color: isDragging ? 'var(--accent)' : 'var(--text-primary)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              transition: 'color var(--transition-fast)',
            }}>
              {currentSong?.title ?? '未播放'}
            </div>
            <div className="u-truncate" style={{
              fontSize: 'var(--fs-xs)',
              color: isDragging ? 'var(--accent-soft)' : 'var(--text-muted)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              transition: 'color var(--transition-fast)',
            }}>
              {currentSong?.artist ?? (currentSong ? '' : '从音乐库选择歌曲开始播放')}
            </div>
          </div>

          {/* 播放/暂停按钮（标题栏常驻，收起态也可快速控制；原先是纯指示器“假按钮”，现真正可点） */}
          <button
            onClick={handlePlayPause}
            title={isPlaying ? '暂停' : '播放'}
            aria-label={isPlaying ? '暂停' : '播放'}
            data-no-drag
            style={{
              width: 26,
              height: 26,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              border: '1px solid var(--border-subtle)',
              borderRadius: 6,
              background: 'none',
              color: isPlaying ? 'var(--accent)' : 'var(--text-secondary)',
              cursor: 'pointer',
              flexShrink: 0,
              padding: 0,
              ...webkitNoDrag,
            }}
            onMouseEnter={(e) => {
              const el = e.currentTarget as HTMLButtonElement
              el.style.color = 'var(--accent)'
              el.style.borderColor = 'var(--accent-glow)'
            }}
            onMouseLeave={(e) => {
              const el = e.currentTarget as HTMLButtonElement
              el.style.color = isPlaying ? 'var(--accent)' : 'var(--text-secondary)'
              el.style.borderColor = 'var(--border-subtle)'
            }}
          >
            <Icon name={isPlaying ? 'Pause' : 'Play'} size="xs" />
          </button>

          {/* 三态布局单按钮（no-drag）：左键弹出三态直达菜单，右键循环切下一态 */}
          <div data-no-drag style={{ flexShrink: 0, ...webkitNoDrag }}>
            <LayoutModeSwitch mode="mini" variant="mini" onMenuOpenChange={handleLayoutMenuOpenChange} />
          </div>

          {/* 窗口控制按钮（no-drag：否则点按 X 会被标题栏 drag 区吞掉） */}
          <div data-no-drag style={{ display: 'flex', gap: 2, flexShrink: 0, ...webkitNoDrag }}>
            <button
              onClick={handleClose}
              title="关闭迷你播放器"
              style={{
                background: isDragging ? 'var(--accent-light)' : 'none',
                border: isDragging ? '1px solid var(--accent-glow)' : 'none',
                color: 'var(--text-muted)',
                cursor: 'pointer',
                fontSize: 'var(--fs-body)',
                lineHeight: 1,
                padding: '2px 5px',
                borderRadius: 4,
                transition: 'all var(--transition-fast)',
              }}
              onMouseEnter={(e) => {
                const el = e.currentTarget as HTMLButtonElement
                el.style.color = 'var(--text-primary)'
                el.style.background = 'var(--glass-hover)'
              }}
              onMouseLeave={(e) => {
                const el = e.currentTarget as HTMLButtonElement
                el.style.color = 'var(--text-muted)'
                el.style.background = isDragging ? 'var(--accent-light)' : 'transparent'
                el.style.borderColor = isDragging ? 'var(--accent-glow)' : 'transparent'
              }}
            >
              <Icon name="X" size="xs" />
            </button>
          </div>
        </div>

        {/* 内容区（no-drag：进度/音量/播放控件区不参与窗口拖拽） */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', ...webkitNoDrag }}>
          {/* 进度条 */}
          <ProgressStrip
            currentTime={currentTime}
            duration={duration}
            onSeek={handleSeek}
            expanded={expanded}
          />

          {/* 播放控制 */}
          <div
            data-no-drag
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 4,
              padding: expanded ? '4px 12px 6px' : '0 12px',
              opacity: expanded ? 1 : 0,
              maxHeight: expanded ? 28 : 0,
              overflow: 'hidden',
              transition: 'opacity var(--transition-fast), max-height var(--transition-fast)',
            }}
          >
            <button
              onClick={handlePrev}
              title="上一首"
              style={ctrlBtn}
              onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--glass-hover)'; e.currentTarget.style.color = 'var(--text-primary)' }}
              onMouseLeave={(e) => { e.currentTarget.style.background = 'none'; e.currentTarget.style.color = 'var(--text-secondary)' }}
            >
              <Icon name="SkipBack" size="xs" />
            </button>
            <button
              onClick={handlePlayPause}
              title={isPlaying ? '暂停' : '播放'}
              style={{
                ...ctrlBtn,
                fontSize: 'var(--fs-lg)',
                padding: '2px 12px',
                background: expanded ? 'var(--accent-light)' : 'transparent',
                borderColor: expanded ? 'var(--border-accent)' : 'transparent',
              }}
              onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--accent-glow)'; e.currentTarget.style.color = 'var(--accent)' }}
              onMouseLeave={(e) => { e.currentTarget.style.background = expanded ? 'var(--accent-light)' : 'transparent'; e.currentTarget.style.color = 'var(--text-secondary)' }}
            >
              <Icon name={isPlaying ? 'Pause' : 'Play'} size="sm" />
            </button>
            <button
              onClick={handleNext}
              title="下一首"
              style={ctrlBtn}
              onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--glass-hover)'; e.currentTarget.style.color = 'var(--text-primary)' }}
              onMouseLeave={(e) => { e.currentTarget.style.background = 'none'; e.currentTarget.style.color = 'var(--text-secondary)' }}
            >
              <Icon name="SkipForward" size="xs" />
            </button>
            <button
              onClick={handleCycleMode}
              title={`播放模式：${PLAY_MODE_META[playMode].label}`}
              aria-label="切换播放模式"
              style={{ ...ctrlBtn, color: playMode !== 'sequential' ? 'var(--accent)' : 'var(--text-secondary)' }}
              onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--glass-hover)'; e.currentTarget.style.color = 'var(--accent)' }}
              onMouseLeave={(e) => { e.currentTarget.style.background = 'none'; e.currentTarget.style.color = playMode !== 'sequential' ? 'var(--accent)' : 'var(--text-secondary)' }}
            >
              <Icon name={PLAY_MODE_META[playMode].icon} size="xs" />
            </button>
            {/* 音量条并入播放按钮同一行（展开态紧凑内联版，不再独占全宽行） */}
            <VolumeStrip
              volume={volume}
              isMuted={isMuted}
              onVolumeChange={handleVolumeChange}
              onToggleMute={handleToggleMute}
              expanded={expanded}
            />
          </div>

          {/* §10.2 顺序 2：库外未授权文件回退提示；否则显示三首临时列表（只读镜像） */}
          {authHint ? (
            <div
              data-no-drag
              role="alert"
              style={{
                margin: '0 10px 8px',
                padding: '4px 8px',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                borderRadius: 6,
                border: '1px solid var(--border-accent)',
                background: 'var(--accent-light)',
                color: 'var(--text-primary)',
                fontSize: 'var(--fs-xs)',
                ...webkitNoDrag,
              }}
            >
              <Icon name="AlertTriangle" size="xs" style={{ color: 'var(--accent)', flexShrink: 0 }} />
              <span className="u-truncate" style={{ flex: 1, minWidth: 0 }}>文件不在授权目录，无法播放</span>
              <button
                onClick={handleExpand}
                title="回到主界面，在设置中添加该目录"
                style={{
                  flexShrink: 0, padding: '2px 6px', borderRadius: 4,
                  border: '1px solid var(--border-accent)', background: 'var(--accent)',
                  color: 'var(--text-on-accent)', cursor: 'pointer', fontSize: 'var(--fs-xs)',
                }}
              >
                去添加目录
              </button>
              <button
                onClick={() => setAuthHint(false)}
                title="忽略提示"
                aria-label="忽略授权提示"
                style={{
                  flexShrink: 0, padding: '0 3px', border: 'none',
                  background: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 'var(--fs-xs)',
                }}
              >
                ✕
              </button>
            </div>
          ) : (
          <div
            style={{
              padding: expanded ? '0 12px 8px' : '0 12px',
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
              opacity: expanded ? 1 : 0,
              maxHeight: expanded ? 62 : 0,
              overflow: 'hidden',
              transition: 'opacity var(--transition-fast), max-height var(--transition-fast)',
            }}
          >
            <TempRow
              label="上一首"
              title={neighbors.prev?.title ?? '—'}
              onClick={neighbors.prev ? handlePrev : undefined}
              actionHint="播放上一首"
            />
            <TempRow
              label="正在播放"
              title={currentSong?.title ?? '未播放'}
              artist={currentSong?.artist}
              active
              statusText={
                playbackStatus === 'idle'
                  ? '未播放'
                  : playbackStatus === 'ended'
                    ? '播放结束'
                    : playbackStatus === 'paused'
                      ? '已暂停'
                      : ''
              }
            />
            <TempRow
              label="下一首"
              title={neighbors.next?.title ?? '—'}
              onClick={neighbors.next ? handleNext : undefined}
              actionHint="播放下一首"
            />
          </div>
          )}
        </div>
      </div>
    </>
  )
}

const ctrlBtn: React.CSSProperties = {
  background: 'none',
  border: '1px solid var(--border-subtle)',
  color: 'var(--text-secondary)',
  borderRadius: 6,
  cursor: 'pointer',
  fontSize: 'var(--fs-md)',
  padding: '2px 10px',
  lineHeight: 1,
  transition: 'all var(--transition-fast)',
}

/**
 * 三首临时列表中的一行。
 *
 * 迷你窗口只有镜像状态：上一首/下一首行可点击（转发切歌指令），
 * 正在播行只做展示——避免把镜像当成可编辑队列。
 */
function TempRow({
  label,
  title,
  artist,
  active,
  statusText,
  onClick,
  actionHint,
}: {
  label: string
  title: string
  artist?: string
  active?: boolean
  statusText?: string
  onClick?: () => void
  actionHint?: string
}) {
  const clickable = typeof onClick === 'function'
  return (
    <div
      role={clickable ? 'button' : undefined}
      tabIndex={clickable ? 0 : undefined}
      title={clickable ? actionHint : undefined}
      onClick={onClick}
      onKeyDown={(e) => {
        if (!clickable) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onClick?.()
        }
      }}
      onMouseEnter={(e) => {
        if (clickable) (e.currentTarget as HTMLElement).style.background = 'var(--glass-hover)'
      }}
      onMouseLeave={(e) => {
        if (clickable) (e.currentTarget as HTMLElement).style.background = 'transparent'
      }}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        height: 18,
        padding: '0 4px',
        borderRadius: 4,
        cursor: clickable ? 'pointer' : 'default',
        background: active ? 'var(--accent-light)' : 'transparent',
        transition: 'background var(--transition-fast)',
        ...webkitNoDrag,
      }}
    >
      <span
        style={{
          width: 52,
          flexShrink: 0,
          fontSize: 'var(--fs-xs)',
          color: active ? 'var(--accent)' : 'var(--text-muted)',
          whiteSpace: 'nowrap',
        }}
      >
        {label}
      </span>
      <span
        className="u-truncate"
        style={{
          flex: 1,
          minWidth: 0,
          fontSize: 'var(--fs-xs)',
          fontWeight: active ? 600 : 400,
          color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {title}
        {artist ? <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}> · {artist}</span> : null}
      </span>
      {statusText ? (
        <span style={{ flexShrink: 0, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{statusText}</span>
      ) : null}
    </div>
  )
}
