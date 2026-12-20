/**
 * LyricsView - 完整歌词视图
 *
 * 显示当前歌曲的全部歌词，支持：
 * - 高亮当前播放行
 * - 自动滚动到当前行
 * - 显示/隐藏时间戳
 * - 纯音乐提示
 */

import { memo, useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { useAudioStore } from '@/stores/audioStore'
import { LyricSyncEngine } from '@/services/LyricSyncEngine'
import { loadLyricText, onLyricUpdated } from '@/services/LyricCache'
import { inferLyricPath } from '@/utils/inferLyricPath'
import { formatDuration } from '@/utils/helpers'
import { Icon } from '@/components/Icon'
import { LyricsLibraryList } from '@/components/views/LyricsLibraryList'

// ============================================================================
// 进度条子组件：独立订阅 currentTime，避免歌词列表因每帧进度变化而重渲染
// ============================================================================

function LyricProgress() {
  const currentTime = useAudioStore((s) => s.currentTime)
  const duration = useAudioStore((s) => s.duration)
  const seek = useAudioStore((s) => s.seek)
  return (
    <div style={{
      padding: '12px 20px',
      borderTop: '1px solid var(--border)',
      display: 'flex',
      alignItems: 'center',
      gap: 12,
    }}>
      <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', width: 40 }}>
        {formatDuration(currentTime)}
      </span>
      <input
        type="range"
        min={0}
        max={100}
        step={0.1}
        value={duration > 0 ? Math.min((currentTime / duration) * 100, 100) : 0}
        onChange={(e) => {
          const ratio = parseFloat(e.target.value) / 100
          if (duration > 0) seek(ratio * duration)
        }}
        style={{ flex: 1, accentColor: 'var(--accent)' }}
      />
      <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', width: 40, textAlign: 'right' }}>
        {formatDuration(duration)}
      </span>
    </div>
  )
}

// ============================================================================
// 单行歌词（memo）：高亮切换时只重渲染受影响的行，避免整份歌词逐行重建样式对象。
// onSeek / registerRef 必须是稳定引用，否则 memo 失效。
// ============================================================================

interface LyricLine {
  time: number
  text: string
}

interface LyricLineRowProps {
  line: LyricLine
  index: number
  isActive: boolean
  isNear: boolean
  onSeek: (time: number) => void
  registerRef: (index: number, el: HTMLDivElement | null) => void
  /** 行内进度条 DOM（仅激活行渲染）：rAF tick 直接写 width，不触发重渲染 */
  registerProgressRef: (index: number, el: HTMLDivElement | null) => void
}

/**
 * 单行歌词（memo）：高亮切换时只重渲染受影响的行，避免整份歌词逐行重建样式对象。
 * onSeek / registerRef 必须是稳定引用，否则 memo 失效。
 */
const LyricLineRow = memo(function LyricLineRow({
  line,
  index,
  isActive,
  isNear,
  onSeek,
  registerRef,
  registerProgressRef,
}: LyricLineRowProps) {
  // 正在播放效果：激活行强调（accent + 加粗 + 光晕 + 左侧强调条 + 轻微放大），
  // 近邻行半透明过渡，其余行弱化；opacity 分级避免整列每帧重建
  const opacity = isActive ? 1 : isNear ? 0.6 : 0.32
  return (
    <div
      ref={(el) => registerRef(index, el)}
      onClick={() => onSeek(line.time)}
      style={{
        position: 'relative',
        fontSize: 'var(--fs-xl)',
        lineHeight: 1.8,
        padding: '6px 12px 6px 16px',
        borderRadius: 8,
        cursor: 'pointer',
        color: isActive ? 'var(--accent)' : isNear ? 'var(--text-secondary)' : 'var(--text-muted)',
        fontWeight: isActive ? 700 : 400,
        transition: 'all var(--transition-normal)',
        background: isActive ? 'var(--accent-light)' : 'transparent',
        borderLeft: isActive ? '3px solid var(--accent)' : '3px solid transparent',
        transform: isActive ? 'scale(1.03)' : 'scale(1)',
        opacity,
        textShadow: isActive ? '0 0 14px var(--accent-glow)' : 'none',
      }}
    >
      {line.text || <Icon name="Music" size="xs" style={{ opacity: 0.3 }} />}
      {/* 行内进度条：仅激活行渲染，宽度由 rAF tick 经 registerProgressRef 直接写入 */}
      {isActive && (
        <div
          ref={(el) => registerProgressRef(index, el)}
          style={{
            position: 'absolute',
            left: 16,
            bottom: 2,
            height: 2,
            width: 0,
            borderRadius: 2,
            background: 'var(--accent)',
            opacity: 0.7,
            transition: 'width var(--transition-fast)',
          }}
        />
      )}
    </div>
  )
})

/** 分段切换按钮样式（歌词 / 歌词库 tab） */
function segTabBtn(active: boolean, disabled = false): CSSProperties {
  return {
    display: 'inline-flex', alignItems: 'center', gap: 5,
    padding: '5px 12px', borderRadius: 6, border: 'none',
    cursor: disabled ? 'not-allowed' : 'pointer',
    background: active ? 'var(--accent-light)' : 'transparent',
    color: active ? 'var(--accent)' : disabled ? 'var(--text-muted)' : 'var(--text-secondary)',
    fontSize: 'var(--fs-sm)', fontWeight: active ? 600 : 400,
    opacity: disabled ? 0.5 : 1,
    transition: 'all var(--transition-fast)',
  }
}

export function LyricsView() {
  const currentSong = useAudioStore((s) => s.currentSong)
  const isPlaying = useAudioStore((s) => s.isPlaying)
  const duration = useAudioStore((s) => s.duration)

  const [lines, setLines] = useState<LyricLine[]>([])
  const [currentIndex, setCurrentIndex] = useState(-1)
  const [error, setError] = useState<string | null>(null)
  /** 歌词 / 歌词库 手动切换（null = 跟随播放状态自动：有歌曲显歌词、无歌曲显歌词库） */
  const [tabOverride, setTabOverride] = useState<'lyrics' | 'library' | null>(null)
  // 手动切换优先；未手动切时跟随播放状态自动（原行为：无歌曲显歌词库、有歌曲显歌词）
  const activeTab: 'lyrics' | 'library' = tabOverride ?? (currentSong ? 'lyrics' : 'library')
  /** 列表内点播放后切回歌词 tab（完善列表管理 → 播放闭环，立即看到正在播放歌词） */
  const handleLibraryPlay = useCallback(() => {
    setTabOverride('lyrics')
  }, [])
  const engineRef = useRef<LyricSyncEngine | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const lineRefs = useRef<Map<number, HTMLDivElement>>(new Map())
  /** 行内进度条 DOM：rAF tick 直接写 width，不触发重渲染（正在播放效果的行级进度） */
  const progressRefs = useRef<Map<number, HTMLDivElement>>(new Map())
  /** 当前高亮行索引：与 state 同步写入 ref，供 tick 同帧比对，避免滚动滞后一帧 */
  const currentIndexRef = useRef(-1)

  // 稳定引用：传给 memo 行组件，避免每次父组件渲染都使 memo 失效
  const registerLineRef = useCallback((index: number, el: HTMLDivElement | null) => {
    if (el) lineRefs.current.set(index, el)
    else lineRefs.current.delete(index)
  }, [])

  const registerProgressRef = useCallback((index: number, el: HTMLDivElement | null) => {
    if (el) progressRefs.current.set(index, el)
    else progressRefs.current.delete(index)
  }, [])

  const handleLineSeek = useCallback((time: number) => {
    const store = useAudioStore.getState()
    store.seek(time)
    // 使用 store 实时值判断：暂停后 rAF 循环尚未销毁时闭包 isPlaying 仍为 true
    if (!store.isPlaying) void store.play()
  }, [])

  // 滚动到指定歌词行（需先于同步循环 effect 声明，供其引用）
  const scrollIntoView = useCallback((index: number) => {
    if (index < 0 || !containerRef.current) return
    const el = lineRefs.current.get(index)
    if (el) {
      // 使用 instant 模式避免每次滚动都触发 smooth 动画导致跳动
      el.scrollIntoView({ block: 'center', behavior: 'instant' })
    }
  }, [])

  // 初始化引擎并加载歌词
  useEffect(() => {
    let cancelled = false
    const loadLyrics = async () => {
      // 无歌曲时清空歌词状态（在异步函数内 setState，避免 effect 内同步级联渲染）
      if (!currentSong) {
        setLines([])
        setError(null)
        return
      }

      const engine = new LyricSyncEngine()
      engineRef.current = engine

      // 优先用歌曲手动关联的 lyricPath，其次按文件同名校验
      const path = currentSong.lyricPath ?? inferLyricPath(currentSong.path)
      if (!path) {
        // 无候选歌词路径（非受支持音频等）：属于「无歌词」空态，而非加载错误
        setLines([])
        setError(null)
        return
      }
      try {
        const text = await loadLyricText(path)
        if (cancelled) return
        if (!text) {
          // 受支持音频总会推断出同名 .lrc 路径（即使文件不存在）。
          // 区分「无歌词文件 / 空文件」与真实读取失败：前者走「暂无歌词」空态，
          // 只有确认文件存在但有内容却读取失败、或无法判定（权限/I/O）时才显示错误。
          let noLyricContent = false
          try {
            const stats = await window.electronAPI.statFiles([path])
            const entry = stats.get(path)
            noLyricContent =
              entry?.missing === true || (entry?.exists === true && entry.size === 0)
          } catch {
            noLyricContent = false
          }
          if (cancelled) return
          setLines([])
          setError(noLyricContent ? null : '歌词加载失败')
          return
        }
        engine.loadFromLRC(text)
        setLines(engine.getLines())
        setError(null)
      } catch {
        if (!cancelled) setError('歌词加载失败')
      }
    }

    void loadLyrics()

    // 外部（全库列表）编辑/保存了当前歌的歌词后，重新拉取并刷新
    const offUpdated = onLyricUpdated(() => {
      if (cancelled) return
      const path = currentSong?.lyricPath ?? inferLyricPath(currentSong?.path ?? '')
      if (!path) return
      void loadLyricText(path).then((text) => {
        if (cancelled || !text) return
        engineRef.current?.loadFromLRC(text)
        setLines(engineRef.current?.getLines() ?? [])
        setError(null)
      })
    })

    return () => {
      cancelled = true
      offUpdated()
      engineRef.current?.clear()
      engineRef.current = null
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentSong?.path, currentSong?.lyricPath])

  // 歌词同步主循环
  // 播放时间从 store 读取而非作为依赖：原先 currentTime 在依赖里，每次 timeupdate
  // 都会销毁并重建 rAF 循环；同时索引写入 ref，使高亮与滚动在同一帧完成
  // （原先 scrollIntoView 用的是闭包中上一帧的 currentIndex，滚动滞后一帧）
  useEffect(() => {
    if (!engineRef.current || !isPlaying) return

    // 循环重建时重置索引，保证首帧必定重新定位并滚动（换歌、暂停后恢复播放）
    currentIndexRef.current = -1

    let rafId = 0
    const tick = () => {
      const now = useAudioStore.getState().currentTime
      const result = engineRef.current?.getCurrentLine(now)
      if (result?.line) {
        // LRC 时间戳单调递增，currentIndex 即当前高亮行，比对时间戳即可确认同行，
        // 避免每帧 O(n) findIndex；重复时间戳场景下不会错位
        const lineTime = result.line.time
        if (currentIndexRef.current >= 0 && lines[currentIndexRef.current]?.time !== lineTime) {
          // 换行了：用 findIndex 定位新行（仅在换行时发生一次，不在每帧路径）
          const newIdx = lines.findIndex((l) => l.time === lineTime)
          if (newIdx !== -1) {
            currentIndexRef.current = newIdx
            setCurrentIndex(newIdx)
            scrollIntoView(newIdx)
          }
        } else if (currentIndexRef.current < 0) {
          // 首帧 / 刚重置：定位当前行
          const newIdx = lines.findIndex((l) => l.time === lineTime)
          if (newIdx !== -1) {
            currentIndexRef.current = newIdx
            setCurrentIndex(newIdx)
            scrollIntoView(newIdx)
          }
        }
        // 行内进度条（正在播放效果）：当前行从开始到下一行的进度，直接写 DOM width
        // （ref 不触发重渲染；换行时旧行的进度条随该行走 memo 卸载而清除）
        const activeIdx = currentIndexRef.current
        const progressEl = activeIdx >= 0 ? progressRefs.current.get(activeIdx) : null
        if (progressEl) {
          const progress = engineRef.current ? engineRef.current.getLineProgress(now) : 1
          progressEl.style.width = `${progress * 100}%`
        }
      }
      rafId = requestAnimationFrame(tick)
    }

    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)
  }, [isPlaying, lines, scrollIntoView])

  // 内容区高度契约：底部避让由 Shell 的 main padding-bottom 统一承担（固定播放栏 106/56px），
  // 歌词页根节点不再自加 paddingBottom: var(--player-bar-height)——旧实现双重预留把歌词区
  // 压矮（同 c930202 修 PlayerView 的口径）。「歌词 / 歌词库」现为常驻分段切换，不再靠
  // 播放状态硬切视图：歌词 tab 仅在无歌曲时禁用，手动切到歌词库后可管理全库。
  return (
    <div className="lyrics-view" style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* 顶部：标题 + 分段切换（歌词 / 歌词库） */}
      <header style={{ padding: '12px 20px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <Icon name="FileText" size="sm" style={{ color: 'var(--accent)', flexShrink: 0 }} />
          {/* 标题恒为「歌词」；「歌词库」仅出现在右侧分段按钮里，避免 getByText('歌词库') 的 strict 歧义 */}
          <span style={{ fontWeight: 600, fontSize: 'var(--fs-lg)' }}>歌词</span>
        </div>
        {/* 分段切换：歌词（无歌曲时禁用）/ 歌词库；未手动切时跟随播放状态自动 */}
        <div role="tablist" aria-label="歌词视图切换" style={{ display: 'flex', gap: 4, background: 'var(--glass-subtle)', padding: 3, borderRadius: 8, flexShrink: 0 }}>
          <button
            role="tab"
            aria-selected={activeTab === 'lyrics'}
            disabled={!currentSong}
            onClick={() => setTabOverride('lyrics')}
            title={!currentSong ? '先播放一首歌曲再看歌词' : '正在播放的歌词'}
            style={segTabBtn(activeTab === 'lyrics', !currentSong)}
          >
            <Icon name="Music" size="xs" /> 歌词
          </button>
          <button
            role="tab"
            aria-selected={activeTab === 'library'}
            onClick={() => setTabOverride('library')}
            title="全库歌词管理（搜索 / 关联 / 编辑）"
            style={segTabBtn(activeTab === 'library')}
          >
            <Icon name="FileText" size="xs" /> 歌词库
          </button>
        </div>
      </header>

      {/* 内容区：歌词（正在播放效果）/ 歌词库（全库管理） */}
      {activeTab === 'library' ? (
        <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
          <LyricsLibraryList onPlayAfter={handleLibraryPlay} />
        </div>
      ) : (
        <>
          {/* 歌曲信息头（有当前歌曲时显示） */}
          {currentSong && (
            <div
              className="lyrics-header"
              style={{
                padding: '14px 20px',
                borderBottom: '1px solid var(--border)',
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                flexShrink: 0,
              }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 'var(--fs-lg)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{currentSong.title}</div>
                <div style={{ fontSize: 'var(--fs-md)', color: 'var(--text-secondary)', marginTop: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {currentSong.artist} · {currentSong.album}
                </div>
              </div>
              <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)', flexShrink: 0 }}>
                {duration > 0 ? formatDuration(duration) : '-:--'}
              </div>
            </div>
          )}

          {/* 歌词列表：flex:1 + minHeight:0 保证滚动区高度随窗口/头部/进度条动态分配，
              内容溢出时内部滚动而非整体撑破布局 */}
          <div
            ref={containerRef}
            className="lyrics-scroll"
            style={{
              flex: 1,
              minHeight: 0,
              overflow: 'auto',
              padding: '24px 20px',
            }}
          >
            {error ? (
              <div style={{ minHeight: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: '40px 0', color: 'var(--text-muted)' }}>
                <div style={{ fontSize: 'var(--fs-3xl)', marginBottom: 12 }}>📄</div>
                <p>{error}</p>
                <p style={{ fontSize: 'var(--fs-sm)', marginTop: 8 }}>
                  请将 .lrc 歌词文件与音频文件放在同一目录，文件名保持一致
                </p>
              </div>
            ) : lines.length === 0 ? (
              <div style={{ minHeight: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: '40px 0', color: 'var(--text-muted)' }}>
                <div style={{ marginBottom: 12 }}><Icon name="Music" size="xl" style={{ opacity: 0.4 }} /></div>
                <p>暂无歌词</p>
                <p style={{ fontSize: 'var(--fs-sm)', marginTop: 8 }}>
                  纯音乐或歌词文件尚未加载
                </p>
              </div>
            ) : (
              <div style={{ maxWidth: 600, margin: '0 auto' }}>
                {lines.map((line, idx) => (
                  <LyricLineRow
                    key={idx}
                    line={line}
                    index={idx}
                    isActive={idx === currentIndex}
                    isNear={idx === currentIndex - 1 || idx === currentIndex + 1}
                    onSeek={handleLineSeek}
                    registerRef={registerLineRef}
                    registerProgressRef={registerProgressRef}
                  />
                ))}
              </div>
            )}
          </div>

          {/* 底部进度控制：独立组件订阅 currentTime，避免歌词列表每帧重渲染 */}
          {lines.length > 0 && <LyricProgress />}
        </>
      )}
    </div>
  )
}
