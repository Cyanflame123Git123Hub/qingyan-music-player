/**
 * LyricsView - 完整歌词视图
 *
 * 显示当前歌曲的全部歌词，支持：
 * - 高亮当前播放行
 * - 自动滚动到当前行
 * - 显示/隐藏时间戳
 * - 纯音乐提示
 */

import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { useAudioStore } from '@/stores/audioStore'
import { useLibraryStore } from '@/stores/libraryStore'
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
}: LyricLineRowProps) {
  const opacity = isActive ? 1 : isNear ? 0.55 : 0.3
  return (
    <div
      ref={(el) => registerRef(index, el)}
      onClick={() => onSeek(line.time)}
      style={{
        fontSize: 'var(--fs-xl)',
        lineHeight: 1.8,
        padding: '6px 12px',
        borderRadius: 8,
        cursor: 'pointer',
        color: isActive ? 'var(--accent-soft)' : 'var(--text-secondary)',
        fontWeight: isActive ? 700 : 400,
        transition: 'all var(--transition-slow)',
        background: isActive ? 'var(--accent-light)' : 'transparent',
        transform: isActive ? 'scale(1.05)' : 'scale(1)',
        opacity,
        textShadow: isActive ? '0 0 12px var(--accent-glow)' : 'none',
      }}
    >
      {line.text || <Icon name="Music" size="xs" style={{ opacity: 0.3 }} />}
    </div>
  )
})

export function LyricsView() {
  const currentSong = useAudioStore((s) => s.currentSong)
  const isPlaying = useAudioStore((s) => s.isPlaying)
  const duration = useAudioStore((s) => s.duration)
  const songCount = useLibraryStore((s) => s.songs.size)

  const [lines, setLines] = useState<LyricLine[]>([])
  const [currentIndex, setCurrentIndex] = useState(-1)
  const [error, setError] = useState<string | null>(null)
  const engineRef = useRef<LyricSyncEngine | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const lineRefs = useRef<Map<number, HTMLDivElement>>(new Map())
  /** 当前高亮行索引：与 state 同步写入 ref，供 tick 同帧比对，避免滚动滞后一帧 */
  const currentIndexRef = useRef(-1)

  // 稳定引用：传给 memo 行组件，避免每次父组件渲染都使 memo 失效
  const registerLineRef = useCallback((index: number, el: HTMLDivElement | null) => {
    if (el) lineRefs.current.set(index, el)
    else lineRefs.current.delete(index)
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
        setError('未找到歌词文件')
        return
      }
      try {
        const text = await loadLyricText(path)
        if (cancelled) return
        if (!text) {
          setError('歌词文件为空或无法读取')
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
      }
      rafId = requestAnimationFrame(tick)
    }

    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)
  }, [isPlaying, lines, scrollIntoView])

  if (!currentSong) {
    // 无当前歌曲（未播放）：展示全库歌词管理列表（搜索 / 状态筛选 / 手动关联 / 编辑保存）
    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
        <header style={{ padding: '16px 20px', borderBottom: '1px solid var(--border)', paddingBottom: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Icon name="FileText" size="sm" style={{ color: 'var(--accent)' }} />
            <span style={{ fontWeight: 600, fontSize: 'var(--fs-lg)' }}>歌词库</span>
            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>共 {songCount} 首</span>
          </div>
          <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', marginTop: 4 }}>
            未播放时在此管理全部歌词：可自动 / 手动关联，编辑保存后即时生效
          </div>
        </header>
        <div style={{ flex: 1, overflow: 'hidden' }}>
          <LyricsLibraryList />
        </div>
      </div>
    )
  }

  return (
    <div className="lyrics-view" style={{ display: 'flex', flexDirection: 'column', height: '100%', paddingBottom: 'var(--player-bar-height)' }}>
      {/* 歌曲信息头 */}
      <div
        className="lyrics-header"
        style={{
        padding: '16px 20px',
        borderBottom: '1px solid var(--border)',
        display: 'flex',
        alignItems: 'center',
        gap: 12,
      }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontWeight: 600, fontSize: 'var(--fs-lg)' }}>{currentSong.title}</div>
          <div style={{ fontSize: 'var(--fs-md)', color: 'var(--text-secondary)', marginTop: 4 }}>
            {currentSong.artist} · {currentSong.album}
          </div>
        </div>
        <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>
          {duration > 0 ? formatDuration(duration) : '-:--'}
        </div>
      </div>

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
              />
            ))}
          </div>
        )}
      </div>

      {/* 底部进度控制：独立组件订阅 currentTime，避免歌词列表每帧重渲染 */}
      {lines.length > 0 && <LyricProgress />}
    </div>
  )
}
