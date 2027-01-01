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
import { resolveCoverUrl } from '@/utils/coverUrl'
import { useAudioStore } from '@/stores/audioStore'
import { useQueueStore } from '@/stores/queueStore'
import { useUIStore } from '@/stores/uiStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { Icon } from '@/components/Icon'
import { LayoutModeSwitch } from './LayoutModeSwitch'
import type { LayoutMode } from '../../../shared/layoutMode'
import { useEscapeClose } from '@/hooks/useEscapeClose'
import {
  CollapsedSongInfo,
  CollapsedControls,
  CollapsedProgressbar,
  CollapsedVolume,
} from './player-bar/CollapsedParts'
import { UpbSongInfo, UpbControls, UpbVolume } from './player-bar/ExpandedParts'
import { EqPanel } from './EqPanel'

// ============================================================================
// 主组件：UnifiedPlayerBar
// ============================================================================

const ENGINE_INIT_MESSAGE = '正在初始化音频引擎…'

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
  const requestLocateCurrentSong = useUIStore((s) => s.requestLocateCurrentSong)
  const setTab = useUIStore((s) => s.setTab)
  const queueItems = useQueueStore((s) => s.items)
  const interruptCount = useQueueStore((s) => s.interrupt.length + (s.activeInterrupt ? 1 : 0))
  // R5：引擎未连接（mpv 冷启动 1-3s）时显示「正在初始化音频引擎…」，避免首启/首播无反馈
  const engineReady = useAudioStore((s) => s.engineReady)
  const pushAudioError = useUIStore((s) => s.pushAudioError)
  // 侧边栏宽度随折叠态变化（展开 200 / 折叠 104，
  // 与 Sidebar 的 width 口径一致；折叠宽 104＝完整显示「迷你播放器」的最小宽）
  const sidebarCollapsed = useUIStore((s) => s.sidebarCollapsed)
  const sidebarW = sidebarCollapsed ? 104 : 200
  const miniWindowVisible = useUIStore((s) => s.miniWindowVisible)
  const simpleMode = useSettingsStore((s) => s.simpleMode)
  const layoutMode: LayoutMode = miniWindowVisible ? 'mini' : simpleMode ? 'simple' : 'full'
  const audioError = useUIStore((s) => s.audioError)
  const clearAudioError = useUIStore((s) => s.clearAudioError)
  const infoMessage = useUIStore((s) => s.infoMessage)
  const clearInfoMessage = useUIStore((s) => s.clearInfoMessage)

  const [eqOpen, setEqOpen] = useState(false)
  /** EQ 面板锚点：按 EQ 按钮实际位置计算（原先按视口右边 16px 定位，宽屏下远离按钮） */
  const eqBtnRef = useRef<HTMLButtonElement>(null)
  const [eqAnchor, setEqAnchor] = useState<{ right: number; bottom: number }>({ right: 16, bottom: 108 })
  const COLLAPSED_H = 40
  const EXPANDED_H = 90
  const curH = playerCollapsed ? COLLAPSED_H : EXPANDED_H

  // 打开时把面板钉在 EQ 按钮右下角；已打开则关闭
  const toggleEq = useCallback(() => {
    if (eqOpen) {
      setEqOpen(false)
      return
    }
    const rect = eqBtnRef.current?.getBoundingClientRect()
    if (rect) {
      setEqAnchor({
        right: Math.max(12, window.innerWidth - rect.right),
        bottom: Math.max(12, window.innerHeight - rect.top + 8),
      })
    }
    setEqOpen(true)
  }, [eqOpen])

  // 视口变化时面板锚点会失效（fixed 定位按旧坐标），直接收起
  useEffect(() => {
    if (!eqOpen) return
    const onResize = () => setEqOpen(false)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [eqOpen])

  // Escape 收起 EQ 面板（与其它浮层同一交互口径）
  useEscapeClose(eqOpen ? () => setEqOpen(false) : null)

  const cycleMode = useCallback(() => {
    const currentIdx = PLAY_MODES.indexOf(queueMode)
    const nextMode = PLAY_MODES[(currentIdx + 1) % PLAY_MODES.length]
    setQueueMode(nextMode)
  }, [queueMode, setQueueMode])

  const togglePlayPause = useCallback(() => {
    if (isPlaying) pause()
    else play()
  }, [isPlaying, play, pause])

  // 点击封面：切到音乐库并定位当前播放歌曲（无歌曲时不响应）
  const handleCoverClick = useCallback(() => {
    if (currentSong) requestLocateCurrentSong()
  }, [currentSong, requestLocateCurrentSong])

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

  // 普通操作成功 Toast —— 3s 后自动清除
  useEffect(() => {
    if (!infoMessage) return
    const id = setTimeout(() => clearInfoMessage(), 3000)
    return () => clearTimeout(id)
  }, [infoMessage, clearInfoMessage])

  // R5：mpv 引擎未连接（首启冷启动 1-3s）时给出可见反馈，避免首播/首启「无响应」错觉。
  // 仅当当前错误仍为本提示时才清除：期间若出现真实播放错误，不覆盖也不误清。
  useEffect(() => {
    if (engineReady) return
    if (!useUIStore.getState().audioError) pushAudioError(ENGINE_INIT_MESSAGE)
    return () => {
      if (useUIStore.getState().audioError === ENGINE_INIT_MESSAGE) clearAudioError()
    }
  }, [engineReady, pushAudioError, clearAudioError])

  return (
    // 外层定位区：全宽透明，仅用于在「侧边栏右侧的剩余空间」内水平居中播放栏卡片。
    // 左侧留白 = 侧边栏宽 + 16px 间距，保证播放栏位于侧边栏右侧、不遮盖导航内容；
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
        // 极简模式（simpleMode）无侧边栏，全宽居中；完整模式侧边栏存在，左侧留白避开侧边栏
        padding: simpleMode ? '0 16px' : `0 16px 0 ${sidebarW + 16}px`,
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
        {/* 左槽：歌曲信息。与右槽等宽（0 1 200px），中央控件才能恒定落在卡片正中 */}
        <div style={{ flex: '0 1 200px', minWidth: 0, display: 'flex', alignItems: 'center' }}>
          {currentSong ? (
            playerCollapsed ? (
              // cover 是本地绝对路径（目录封面 / 内嵌封面缓存），必须经 resolveCoverUrl
              // 转 local-media:// 协议 URL——dev 下页面来自 http 源，裸路径会被
              // Chromium URL 安全校验拦截（裂图）；96 = 48px @2x 的缩略图请求
              <CollapsedSongInfo title={currentSong.title} artist={currentSong.artist} isPlaying={isPlaying} cover={resolveCoverUrl(currentSong.cover, 96) ?? undefined} onCoverClick={handleCoverClick} />
            ) : (
              <UpbSongInfo title={currentSong.title} artist={currentSong.artist} isPlaying={isPlaying} cover={resolveCoverUrl(currentSong.cover, 96) ?? undefined} onCoverClick={handleCoverClick} />
            )
          ) : playerCollapsed ? null : (
            <span style={{ color: 'var(--text-muted)', fontSize: 'var(--fs-md)' }}>未选择歌曲</span>
          )}
        </div>

        {/* 中槽：播放控件（占满两侧之外的空间，进度条才有足够可拖长度） */}
        <div style={{ flex: '1 1 320px', minWidth: 160, maxWidth: 600, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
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
        </div>

        {/* 右槽：音量 + 均衡器 + 展开/折叠 + 三态布局单按钮 */}
        <div style={{ flex: '0 0 230px', minWidth: 0, display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6 }}>
          {playerCollapsed ? (
            <CollapsedVolume volume={volume} isMuted={isMuted} onToggleMute={toggleMute} />
          ) : (
            <UpbVolume volume={volume} isMuted={isMuted} onVolumeChange={setVolume} onToggleMute={toggleMute} />
          )}

          {/* T11：均衡器（EQ）按钮：点击弹出 EqPanel 调节面板（设置页已移除 EQ section）。
              面板本身渲染在外层 zone（见下方），避免被卡片 overflow:hidden 裁剪；
              按钮样式统一走 .upb-icon-btn（透明底 + hover 浅底 + focus 焦点环） */}
          <button
            ref={eqBtnRef}
            onClick={toggleEq}
            title="均衡器（EQ）"
            aria-label="均衡器"
            aria-expanded={eqOpen}
            className="upb-icon-btn"
            data-active={eqOpen}
          >
            <Icon name="SlidersHorizontal" size="sm" />
          </button>

          {/* 展开/折叠切换按钮：内联跟随音量之后，随行居中，位置恒定不错乱 */}
          <button
            onClick={togglePlayerCollapsed}
            title={playerCollapsed ? '展开播放栏' : '折叠播放栏'}
            aria-label={playerCollapsed ? '展开播放栏' : '折叠播放栏'}
            className="upb-icon-btn"
          >
            <Icon name={playerCollapsed ? 'ChevronUp' : 'ChevronDown'} size="sm" />
          </button>

          {/* 在播队列按钮：跳转播放页查看完整队列 */}
          <button
            onClick={() => setTab('player')}
            title={`在播队列 (${queueItems.length + interruptCount} 首)`}
            aria-label="在播队列"
            className="upb-icon-btn"
          >
            <Icon name="ListMusic" size="sm" />
          </button>

          {/* 完整 / 极简 / 迷你三态单按钮：左键循环，右键直达任意态 */}
          <LayoutModeSwitch mode={layoutMode} variant="bar" />
        </div>
      </div>

      {/* 折叠态细进度条 */}
      {currentSong && playerCollapsed && (
        <CollapsedProgressbar currentTime={currentTime} duration={duration} onSeek={seek} />
      )}

    </footer>
    {/* ── 卡片上方 Toast 层（边界反馈 / 播放错误 / 操作成功） ──
        不能放进 footer：footer 有 overflow:hidden（圆角裁剪），任何定位到卡片之外的
        Toast 都会被裁掉且不报错——「点了下一首播放、什么也没发生」正是由此而来。
        故统一渲染在 footer 之外，用与卡片相同的左右内边距保持水平居中。 */}
    {(edgeFeedback || audioError || infoMessage) && (
      <div
        style={{
          position: 'fixed',
          left: 0,
          right: 0,
          bottom: curH + 18,
          padding: simpleMode ? '0 16px' : `0 16px 0 ${sidebarW + 16}px`,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 6,
          pointerEvents: 'none',
          zIndex: 103,
        }}
      >
        {edgeFeedback && (
          <div
            role="status"
            style={{
              background: 'var(--glass-strong)',
            backdropFilter: 'blur(12px)',
            border: '1px solid var(--border-accent)',
            borderRadius: 8,
            padding: '6px 16px',
            fontSize: 'var(--fs-sm)',
            color: 'var(--accent)',
            whiteSpace: 'nowrap',
            maxWidth: 'min(80vw, 480px)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}>
            {edgeFeedback.message}
          </div>
        )}
        {audioError && (
          <div
            role="alert"
            style={{
              background: 'var(--glass-strong)',
              backdropFilter: 'blur(12px)',
              border: '1px solid var(--danger-border)',
              borderRadius: 8,
              padding: '6px 14px',
              fontSize: 'var(--fs-sm)',
              color: 'var(--danger)',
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
        {infoMessage && (
          <div
            role="status"
            style={{
              background: 'var(--glass-strong)',
              backdropFilter: 'blur(12px)',
              border: '1px solid var(--border-accent)',
              borderRadius: 8,
              padding: '6px 14px',
              fontSize: 'var(--fs-sm)',
              color: 'var(--accent)',
              whiteSpace: 'nowrap',
              maxWidth: 'min(80vw, 480px)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
            title={infoMessage}
          >
            {infoMessage}
          </div>
        )}
      </div>
    )}
    {/* T11：EQ 面板渲染在外层 zone（非 footer 内）：footer 的 overflow:hidden（圆角裁剪）
        会裁掉向上弹出的面板；zone 为 fixed 容器，面板用 fixed 定位对齐卡片右边缘 */}
    {eqOpen && (
      <div
        style={{
          position: 'fixed',
          right: eqAnchor.right,
          bottom: eqAnchor.bottom,
          zIndex: 300,
          // 外层 zone 为 pointerEvents:none（留白穿透），面板本体必须恢复 auto 才可交互
          pointerEvents: 'auto',
        }}
      >
        {/* 关闭按钮已内置到 EqPanel 标题行（原绝对定位会盖住「启用」开关） */}
        <EqPanel onClose={() => setEqOpen(false)} />
      </div>
    )}
    </div>
  )
}
