/**
 * LyricsView - 完整歌词视图
 *
 * 显示当前歌曲的全部歌词，支持：
 * - 高亮当前播放行
 * - 自动滚动到当前行
 * - 显示/隐藏时间戳
 * - 纯音乐提示
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useAudioStore } from '@/stores/audioStore'
import { useUIStore } from '@/stores/uiStore'
import { useLibraryStore } from '@/stores/libraryStore'
import { LyricSyncEngine } from '@/services/LyricSyncEngine'
import { loadLyricText, invalidateLyricText, onLyricUpdated } from '@/services/LyricCache'
import { lyricCandidatesFor } from '@/utils/inferLyricPath'
import { analyzeQuoteLines } from '@/utils/lyricQuoteAnalysis'
import { formatDuration } from '@/utils/helpers'
import {
  countLyricLinkFilters,
  DEFAULT_LYRIC_LINK_FILTER,
  type LyricLinkFilter,
} from '@/utils/lyricLibraryFilter'
import { Icon } from '@/components/Icon'
import { LyricsLibraryList } from '@/components/views/LyricsLibraryList'
import { LyricCardGallery } from '@/components/views/LyricCardGallery'
import { LyricCardModal } from '@/components/views/LyricCardModal'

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
  const previewLyricPath = useUIStore((s) => s.previewLyricPath)
  const setPreviewLyricPath = useUIStore((s) => s.setPreviewLyricPath)
  const lyricFocusSong = useUIStore((s) => s.lyricFocusSong)
  const setLyricFocusSong = useUIStore((s) => s.setLyricFocusSong)
  const updateSong = useLibraryStore((s) => s.updateSong)
  // 歌词库独立搜索词（纯运行时，不再与音乐库 searchQuery 串用）
  const lyricLibraryQuery = useUIStore((s) => s.lyricLibraryQuery)
  const setLyricLibraryQuery = useUIStore((s) => s.setLyricLibraryQuery)
  /** 歌词小窗「去关联歌词」带入的目标歌曲 ID */
  const lyricLibraryTargetSongId = useUIStore((s) => s.lyricLibraryTargetSongId)
  /** 三态筛选：默认已关联（对齐封面图库 2.5.20）；与搜索 AND 组合 */
  const [linkFilter, setLinkFilter] = useState<LyricLinkFilter>(DEFAULT_LYRIC_LINK_FILTER)
  // 三态计数（全库口径，与音乐库歌词真实态同口径）
  const songs = useLibraryStore((s) => s.songs)
  const lyricExistence = useLibraryStore((s) => s.lyricExistence)
  const lyricCounts = useMemo(
    () => countLyricLinkFilters(Array.from(songs.values()), lyricExistence),
    [songs, lyricExistence],
  )
  /** 首帧探测保护：曲库非空但真实态缓存尚未回填时，避免默认「已关联」闪空态 */
  const detectingLyrics = songs.size > 0 && lyricExistence.size === 0
  // 「去关联歌词」跳转：目标 songId 变化时渲染期切「全部」并清空搜索，
  // 保证目标歌曲行内「关联」入口可达（避免 effect 内级联 setState）
  const [lastTargetSongId, setLastTargetSongId] = useState<string | null>(lyricLibraryTargetSongId)
  if (lyricLibraryTargetSongId !== lastTargetSongId) {
    setLastTargetSongId(lyricLibraryTargetSongId)
    if (lyricLibraryTargetSongId) {
      setLinkFilter('all')
      setLyricLibraryQuery('')
    }
  }
  /** 双击 .lrc 且无同名音频时的只读预览态 */
  const isPreview = !!previewLyricPath

  const [lines, setLines] = useState<LyricLine[]>([])
  const [currentIndex, setCurrentIndex] = useState(-1)
  const [error, setError] = useState<string | null>(null)
  /**
   * 歌词 / 歌词库 / 歌词卡 手动切换（null = 跟随播放状态自动：有歌曲显歌词、无歌曲显歌词库）。
   * L7：改由 uiStore 持有，供歌词小窗「在歌词页打开 / 去关联歌词」直接指定落点；离开歌词页即清空。
   */
  const tabOverride = useUIStore((s) => s.lyricTabOverride)
  const setTabOverride = useUIStore((s) => s.setLyricTabOverride)
  /** T25：歌词金句分享卡片模态开关 */
  const [cardOpen, setCardOpen] = useState(false)
  /**
   * 歌词页展示的歌曲：右键「查看歌词」聚焦的曲目优先，否则跟随当前播放曲目。
   * 聚焦态只读展示，不参与播放同步（用户并未切歌）。
   */
  const displaySong = lyricFocusSong ?? currentSong
  /** 聚焦的曲目不是当前播放曲目 → 不跟随播放进度高亮 */
  const isFocusOnly = !!lyricFocusSong && lyricFocusSong.id !== currentSong?.id
  // 离开歌词页即解除聚焦并清空分段覆盖，避免下次进入仍停留在非播放曲目 / 旧分段
  useEffect(() => () => {
    useUIStore.getState().setLyricFocusSong(null)
    useUIStore.getState().setLyricTabOverride(null)
  }, [])
  // 手动切换优先；未手动切时跟随播放状态自动（预览态也强制落到歌词页）
  const activeTab: 'lyrics' | 'library' | 'cards' = tabOverride ?? (displaySong || isPreview ? 'lyrics' : 'library')
  /** 列表内点播放后切回歌词 tab（完善列表管理 → 播放闭环，立即看到正在播放歌词） */
  const handleLibraryPlay = useCallback(() => {
    setTabOverride('lyrics')
  }, [setTabOverride])
  /**
   * 是否有可生成卡片的金句：制作人名单 / 语气词 / 超长念白整首都没有有效句时，
   * 卡片模态会返回空（null），按钮若仍可点击就是「点了没反应」的哑点击，故入口据此禁用。
   */
  const hasQuotes = useMemo(
    () => lines.length > 0 && analyzeQuoteLines(lines, 4).indexes.length > 0,
    [lines],
  )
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
    // 预览态 / 聚焦非播放曲目时只读，不跳转播放进度（否则会去 seek 另一首歌）
    if (isPreview || isFocusOnly) return
    const store = useAudioStore.getState()
    store.seek(time)
    // 使用 store 实时值判断：暂停后 rAF 循环尚未销毁时闭包 isPlaying 仍为 true
    if (!store.isPlaying) void store.play()
  }, [isPreview, isFocusOnly])

  // 滚动到指定歌词行（需先于同步循环 effect 声明，供其引用）
  const scrollIntoView = useCallback((index: number) => {
    if (index < 0 || !containerRef.current) return
    const el = lineRefs.current.get(index)
    if (el) {
      // 使用 instant 模式避免每次滚动都触发 smooth 动画导致跳动
      el.scrollIntoView({ block: 'center', behavior: 'instant' })
    }
  }, [])

  // T24：多格式候选探测——按优先级（手动关联 → 已存在的同名/变体 .lrc/.txt）加载歌词文本。
  // 返回 { text, reason }：reason='ok' 命中；'empty' 命中但空文件；'none' 无候选或全部缺失；
  // 'error' 首个命中文件存在但读取失败。
  const loadLyricTextSmart = useCallback(async (): Promise<{ text: string | null; reason: 'ok' | 'empty' | 'none' | 'error' }> => {
    if (!displaySong) return { text: null, reason: 'none' }
    const cands = lyricCandidatesFor(displaySong.lyricPath, displaySong.path)
    if (cands.length === 0) return { text: null, reason: 'none' }
    let sawEmpty = false
    for (const p of cands) {
      let exists = false
      let empty = false
      try {
        const stats = await window.electronAPI.statFiles([p])
        const entry = stats.get(p)
        exists = entry?.exists === true
        empty = exists && entry?.size === 0
      } catch {
        // 探测失败视为不存在（exists 保持 false），不重复赋值
      }
      if (exists && !empty) {
        const text = await loadLyricText(p)
        if (text) return { text, reason: 'ok' }
        return { text: null, reason: 'error' } // 文件非空但读取失败
      }
      if (empty) sawEmpty = true
    }
    return { text: null, reason: sawEmpty ? 'empty' : 'none' }
  }, [displaySong])

  // 初始化引擎并加载歌词
  useEffect(() => {
    let cancelled = false
    const engine = new LyricSyncEngine()
    engineRef.current = engine
    const loadLyrics = async () => {
      // 预览态：直接读 .lrc 文件路径，不依赖 currentSong
      if (previewLyricPath) {
        const text = await loadLyricText(previewLyricPath)
        if (cancelled) return
        setCurrentIndex(-1)
        if (text) {
          engine.loadFromLRC(text)
          setLines(engine.getLines())
          setError(null)
        } else {
          setLines([])
          setError('歌词加载失败')
        }
        return
      }
      // 无歌曲时清空歌词状态（在异步函数内 setState，避免 effect 内同步级联渲染）
      if (!displaySong) {
        setLines([])
        setError(null)
        return
      }

      // T24：多格式候选探测（手动关联 → 已存在的同名/变体 .lrc/.txt）
      const { text, reason } = await loadLyricTextSmart()
      if (cancelled) return
      if (text) {
        engine.loadFromLRC(text)
        setLines(engine.getLines())
        setError(null)
        return
      }
      // 无候选 / 空文件 → 空态；仅「文件存在但读取失败」才提示加载失败
      setLines([])
      setError(reason === 'error' ? '歌词加载失败' : null)
    }

    void loadLyrics()

    // 外部（全库列表）编辑/保存了当前歌的歌词后，重新拉取并刷新（T24：多格式候选）
    const offUpdated = onLyricUpdated(() => {
      if (cancelled || isPreview) return
      void loadLyricTextSmart().then(({ text }) => {
        if (cancelled || !text) return
        engineRef.current?.loadFromLRC(text)
        setLines(engineRef.current?.getLines() ?? [])
        setError(null)
      }).catch(() => { /* 刷新失败保留当前歌词 */ })
    })

    return () => {
      cancelled = true
      offUpdated()
      engineRef.current?.clear()
      engineRef.current = null
    }
  // isPreview / 聚焦曲目入依赖：确保 onLyricUpdated 回调不捕获旧预览态或旧聚焦曲目
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displaySong?.path, displaySong?.lyricPath, previewLyricPath, isPreview])

  // 歌词同步主循环
  // 播放时间从 store 读取而非作为依赖：原先 currentTime 在依赖里，每次 timeupdate
  // 都会销毁并重建 rAF 循环；同时索引写入 ref，使高亮与滚动在同一帧完成
  // （原先 scrollIntoView 用的是闭包中上一帧的 currentIndex，滚动滞后一帧）
  useEffect(() => {
    // 聚焦查看的是非播放曲目 → 不跟随播放进度高亮
    if (!engineRef.current || !isPlaying || isPreview || isFocusOnly) return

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
  }, [isPlaying, lines, scrollIntoView, isPreview, isFocusOnly])

  // 内容区高度契约：底部避让由 Shell 的 main padding-bottom 统一承担（固定播放栏 106/56px），
  // 歌词页根节点不再自加 paddingBottom: var(--player-bar-height)——旧实现双重预留把歌词区
  // 压矮（同 c930202 修 PlayerView 的口径）。「歌词 / 歌词库」现为常驻分段切换，不再靠
  // 播放状态硬切视图：歌词 tab 仅在无歌曲时禁用，手动切到歌词库后可管理全库。
  return (
    <div className="lyrics-view" style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* 顶部：标题 + 分段切换（歌词 / 歌词库） */}
      <header style={{ padding: '12px 20px', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
        {/* 第一行：标题 + 分段切换（歌词 / 歌词库 / 歌词卡） */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <Icon name="FileText" size="sm" style={{ color: 'var(--accent)', flexShrink: 0 }} />
            {/* 标题恒为「歌词」；「歌词库」仅出现在右侧分段按钮里，避免 getByText('歌词库') 的 strict 歧义 */}
            <span style={{ fontWeight: 600, fontSize: 'var(--fs-lg)' }}>歌词</span>
          </div>
          {/* 分段切换：歌词（无歌曲时禁用）/ 歌词库 / 歌词卡；未手动切时跟随播放状态自动 */}
          <div role="tablist" aria-label="歌词视图切换" style={{ display: 'flex', gap: 4, background: 'var(--glass-subtle)', padding: 3, borderRadius: 8, flexShrink: 0 }}>
            <button
              role="tab"
              aria-selected={activeTab === 'lyrics'}
              disabled={!displaySong && !isPreview}
              onClick={() => setTabOverride('lyrics')}
              title={!displaySong && !isPreview ? '先播放一首歌曲再看歌词' : '正在播放的歌词'}
              style={segTabBtn(activeTab === 'lyrics', !displaySong && !isPreview)}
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
            <button
              role="tab"
              aria-selected={activeTab === 'cards'}
              onClick={() => setTabOverride('cards')}
              title="生成过的歌词卡记录"
              style={segTabBtn(activeTab === 'cards')}
            >
              <Icon name="Image" size="xs" /> 歌词卡
            </button>
          </div>
        </div>
        {/* 第二行（仅歌词库 tab）：独立搜索 + 三态筛选（全部 / 已关联 / 仅看缺失，默认已关联，带全库计数） */}
        {activeTab === 'library' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
            <div style={{ position: 'relative', flex: 1, minWidth: 160, maxWidth: 380 }}>
              <Icon name="Search" size="xs" style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)', pointerEvents: 'none' }} />
              <input
                type="text"
                id="lyrics-search-input"
                data-search-input
                className="search-input has-icon"
                placeholder="搜索歌曲 / 歌手 / 专辑…"
                aria-label="搜索歌词"
                value={lyricLibraryQuery}
                onChange={(e) => setLyricLibraryQuery(e.target.value)}
                style={{ width: '100%' }}
              />
            </div>
            <div style={{ display: 'flex', gap: 4 }} role="group" aria-label="歌词关联筛选">
              {([
                { key: 'all', label: '全部', count: lyricCounts.all, title: '全部歌曲（含未检测）' },
                { key: 'linked', label: '已关联', count: lyricCounts.linked, title: '仅显示磁盘存在歌词文件的歌曲（默认）' },
                { key: 'missing', label: '仅看缺失', count: lyricCounts.missing, title: '仅显示已探测缺失歌词的歌曲' },
              ] as const).map((opt) => {
                const on = linkFilter === opt.key
                return (
                  <button
                    key={opt.key}
                    onClick={() => setLinkFilter(opt.key)}
                    aria-pressed={on}
                    title={opt.title}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 4,
                      background: on ? 'var(--accent-light)' : 'var(--glass-subtle)',
                      border: `1px solid ${on ? 'var(--border-accent)' : 'var(--border-subtle)'}`,
                      color: on ? 'var(--accent)' : 'var(--text-secondary)',
                      borderRadius: 8, padding: '6px 10px', cursor: 'pointer', fontSize: 'var(--fs-sm)',
                      transition: 'all var(--transition-fast)',
                    }}
                  >
                    {opt.label}
                    <span style={{ fontSize: 'var(--fs-xs)', color: on ? 'var(--accent)' : 'var(--text-muted)' }}>
                      {opt.count}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        )}
      </header>

      {/* 内容区：歌词（正在播放效果）/ 歌词库（全库管理）/ 歌词卡（生成记录） */}
      {activeTab === 'library' ? (
        <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
          <LyricsLibraryList
            onPlayAfter={handleLibraryPlay}
            query={lyricLibraryQuery}
            linkFilter={linkFilter}
            detecting={detectingLyrics}
            targetSongId={lyricLibraryTargetSongId}
            onClearFilter={() => { setLinkFilter('all'); setLyricLibraryQuery('') }}
            onClearQuery={() => setLyricLibraryQuery('')}
          />
        </div>
      ) : activeTab === 'cards' ? (
        <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
          <LyricCardGallery />
        </div>
      ) : (
        <>
          {/* 歌词文件预览头（双击 .lrc 且无同名音频时显示） */}
          {isPreview && (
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
                <div style={{ fontWeight: 600, fontSize: 'var(--fs-lg)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  歌词预览 · {previewLyricPath.split(/[\\/]/).pop() ?? previewLyricPath}
                </div>
                <div style={{ fontSize: 'var(--fs-md)', color: 'var(--text-secondary)', marginTop: 4 }}>
                  未找到同名音频，仅展示歌词内容
                </div>
              </div>
              {currentSong && (
                <button
                  onClick={() => {
                    void (async () => {
                      await updateSong(currentSong.id, { lyricPath: previewLyricPath })
                      invalidateLyricText(previewLyricPath)
                      useAudioStore.getState().setSong({ ...currentSong, lyricPath: previewLyricPath })
                      setPreviewLyricPath(null)
                      useUIStore.getState().pushInfoMessage(`已为《${currentSong.title}》关联歌词`)
                    })().catch((error) => {
                      const reason = error instanceof Error ? error.message : '未知错误'
                      useUIStore.getState().pushAudioError(`关联歌词失败：${reason}`)
                    })
                  }}
                  style={{
                    flexShrink: 0, padding: '5px 12px', borderRadius: 8, cursor: 'pointer',
                    border: '1px solid var(--border-accent, var(--border-subtle))',
                    background: 'var(--accent-light, transparent)', color: 'var(--accent)',
                    fontSize: 'var(--fs-xs)', fontWeight: 500,
                  }}
                >
                  关联到当前歌曲
                </button>
              )}
              <button
                onClick={() => setPreviewLyricPath(null)}
                style={{
                  flexShrink: 0, padding: '5px 12px', borderRadius: 8, cursor: 'pointer',
                  border: '1px solid var(--border-subtle)', background: 'transparent',
                  color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)',
                }}
              >
                关闭预览
              </button>
            </div>
          )}

          {/* 歌曲信息头（有展示曲目时显示；聚焦非播放曲目时标注并可一键回到当前播放） */}
          {displaySong && (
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
                <div style={{ fontWeight: 600, fontSize: 'var(--fs-lg)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{displaySong.title}</div>
                <div style={{ fontSize: 'var(--fs-md)', color: 'var(--text-secondary)', marginTop: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {displaySong.artist} · {displaySong.album}
                </div>
              </div>
              {isFocusOnly && (
                <button
                  onClick={() => setLyricFocusSong(null)}
                  title="回到正在播放歌曲的歌词"
                  style={{
                    flexShrink: 0, padding: '5px 12px', borderRadius: 8, cursor: 'pointer',
                    border: '1px solid var(--border-accent, var(--border-subtle))', background: 'transparent',
                    color: 'var(--accent)', fontSize: 'var(--fs-xs)',
                  }}
                >
                  回到当前播放
                </button>
              )}
              <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)', flexShrink: 0 }}>
                {(isFocusOnly ? displaySong.duration : duration) > 0
                  ? formatDuration(isFocusOnly ? displaySong.duration : duration)
                  : '-:--'}
              </div>
              {/* T25：生成歌词金句分享卡片（入口常驻；无歌词或无可用金句时禁用，避免功能“看不见”/哑点击） */}
              <button
                onClick={() => setCardOpen(true)}
                disabled={!hasQuotes}
                title={!hasQuotes
                  ? (lines.length === 0 ? '暂无歌词，无法生成金句卡片' : '暂无可挑选的金句（歌词可能只有制作信息）')
                  : '生成歌词金句分享卡片'}
                aria-label="生成歌词卡片"
                style={{
                  display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0,
                  padding: '5px 12px', borderRadius: 8,
                  cursor: hasQuotes ? 'pointer' : 'not-allowed',
                  opacity: hasQuotes ? 1 : 0.45,
                  border: '1px solid var(--border-accent, var(--border-subtle))',
                  background: 'var(--glass-base, transparent)',
                  color: 'var(--accent)', fontSize: 'var(--fs-xs)', fontWeight: 500,
                  transition: 'all var(--transition-fast)',
                }}
              >
                <Icon name="Share2" size="xs" /> 金句卡片
              </button>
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
                  {isPreview
                    ? '请确认该 .lrc 文件编码为 UTF-8 且未损坏'
                    : '请将 .lrc 歌词文件与音频文件放在同一目录，文件名保持一致'}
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
          {lines.length > 0 && !isPreview && <LyricProgress />}
        </>
      )}

      {/* T25：歌词金句分享卡片模态 */}
      {cardOpen && displaySong && lines.length > 0 && (
        <LyricCardModal song={displaySong} lines={lines} onClose={() => setCardOpen(false)} />
      )}
    </div>
  )
}
