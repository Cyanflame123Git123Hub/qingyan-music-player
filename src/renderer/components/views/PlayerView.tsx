/**
 * PlayerView - 播放视图（完整实现）
 *
 * 三标签页：在播队列（默认）/ 播放历史 / 全库列表
 * - 在播队列：当前播放队列（虚拟滚动），点击切歌
 * - 播放历史：最近播放记录（最新在前），点击重播
 * - 全库列表：歌曲列表（搜索 + 点击播放 + 当前高亮）+ 双栏统计面板
 * 注：顶部频谱可视化已移除，实时频谱改由全局频谱背景层（VisualizerBackground，
 * 可调用插件）在任意页面背景呈现，见 可视化 页管理。
 */

import React, { useEffect, useState, useMemo, useRef, useLayoutEffect, useDeferredValue } from 'react'
import { useAudioStore } from '@/stores/audioStore'
import { useLibraryStore, selectSortedSongs } from '@/stores/libraryStore'
import { useQueueStore } from '@/stores/queueStore'
import { useUIStore } from '@/stores/uiStore'
import { formatDuration } from '@/utils/helpers'
import { resolveCoverUrl } from '@/utils/coverUrl'
import { matchSongQuery } from '@/utils/libraryFilter'
import { ROW_HEIGHT, computeVirtualWindow } from '@/utils/virtualScroll'
import { PlayerStatsPanel, readPlayerOverviewStats } from './PlayerStatsPanel'
import { Icon, type IconName } from '@/components/Icon'
import { EmptyState } from '@/components/EmptyState'
import { SongContextMenu } from '@/components/SongContextMenu'
import { usePlayStatsVersion } from '@/hooks/usePlayStatsVersion'
import type { Song } from '@/types'

// 封面图懒加载组件（IntersectionObserver）
const LazyCover = React.memo(function LazyCover({ src, alt }: { src: string; alt: string }) {
  const imgRef = useRef<HTMLImageElement>(null)
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    const el = imgRef.current
    if (!el) return
    const observer = new IntersectionObserver(
      (entries) => {
        // M-2 修复：移除 `&& el.src` 守卫（与 LazyCover.tsx 同源缺陷）
        if (entries[0].isIntersecting) {
          setLoaded(true)
          observer.disconnect()
        }
      },
      { rootMargin: '100px' }
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  return (
    <img
      ref={imgRef}
      src={loaded ? src : undefined}
      alt={alt}
      loading="lazy"
      style={{
        width: 28, height: 28, borderRadius: 4, objectFit: 'cover', flexShrink: 0,
        boxShadow: 'var(--shadow-glass-sm)',
        opacity: loaded ? 1 : 0, transition: 'opacity var(--transition-fast)',
      }}
    />
  )
})

export function PlayerView() {
  const currentSong = useAudioStore((s) => s.currentSong)
  const isPlaying = useAudioStore((s) => s.isPlaying)
  const play = useAudioStore((s) => s.play)

  // 三标签页：在播队列 / 播放历史 / 全库列表
  const [activeTab, setActiveTab] = useState<'queue' | 'history' | 'library'>('queue')
  const queueItems = useQueueStore((s) => s.items)
  const queueHistory = useQueueStore((s) => s.history)
  const queueCurrentIndex = useQueueStore((s) => s.currentIndex)
  // 「下一首播放」插队队列：与 items 独立存储，必须在在播队列视图显式呈现，
  // 否则插队后界面看起来「毫无变化」
  const interrupt = useQueueStore((s) => s.interrupt)
  const activeInterrupt = useQueueStore((s) => s.activeInterrupt)

  // 只订阅 songs 本身，避免在 selector 内构造新数组导致 store 任意更新都触发重渲染
  const songsMap = useLibraryStore((s) => s.songs)
  const songs = useMemo(() => selectSortedSongs(songsMap), [songsMap])
  const isLoading = useLibraryStore((s) => s.isLoading)
  const loadLibrary = useLibraryStore((s) => s.loadLibrary)
  // L3：歌词真实存在性（曲库级缓存）——统计卡「歌词 N 首」据此计算，与音乐库筛选同口径
  const lyricExistence = useLibraryStore((s) => s.lyricExistence)
  const refreshLyricExistence = useLibraryStore((s) => s.refreshLyricExistence)
  const searchQuery = useUIStore((s) => s.searchQuery)
  const setSearchQuery = useUIStore((s) => s.setSearchQuery)
  /** 歌曲右键菜单（与音乐库同一套动作）：null 表示关闭 */
  const [songMenu, setSongMenu] = useState<{ song: Song; x: number; y: number } | null>(null)

  // 仅在曲库尚未载入时补一次（启动由 useAppBootstrap 统一加载）。
  // 每次进入播放页都全量重读 IndexedDB 会把整表切回「加载中」占位并触发全库重排，
  // 是大库下「切换页面后卡一下」的直接原因。
  useEffect(() => {
    const state = useLibraryStore.getState()
    if (state.isLoading || state.songs.size > 0) return
    void loadLibrary()
  }, [loadLibrary])

  // 歌曲相关数据速览（迁移自日记页）：曲库总数 / 歌词数 / 累计播放 / 累计收听 / 今日收听
  const [overview, setOverview] = useState(() => readPlayerOverviewStats())
  // 订阅核心统计版本：播放结束 / 重置 / 治理清理后实时刷新统计卡
  const playStatsVersion = usePlayStatsVersion()
  // 真实态歌词缓存就绪后重算统计卡（lyricCount 由恒真推断改为 lyricExistence status==='has'）
  useEffect(() => {
    const id = setTimeout(() => setOverview(readPlayerOverviewStats()), 0)
    return () => clearTimeout(id)
  }, [songsMap, lyricExistence, playStatsVersion])

  // 曲库就绪后补一次歌词真实态刷新（服务层按候选路径缓存，无重复 IPC）：
  // 旧实现在挂载时即刷新，若 loadLibrary 尚未完成（空库）会漏刷，统计卡歌词数显示 0
  const lyricRefreshed = useRef(false)
  useEffect(() => {
    if (lyricRefreshed.current || songs.length === 0) return
    lyricRefreshed.current = true
    void refreshLyricExistence()
  }, [songs.length, refreshLyricExistence])

  // 搜索过滤：useDeferredValue 将搜索词与输入解耦，每 keystroke 不再触发全表 O(n) filter 重渲染
  // React 自动调度：低优先级时跳过中间帧，仅最终稳定值触发过滤
  const deferredQuery = useDeferredValue(searchQuery)
  // 过滤后的歌曲列表：统一走 matchSongQuery（单字段 searchKey 子串，O(n)；
  // searchKey 入库时由 generateSearchKey 生成，旧数据无此字段时内部 fallback 临时拼接，
  // 与播放/音乐库/歌词库同一匹配口径，避免逻辑漂移）
  const filteredSongs = useMemo(() => {
    if (!deferredQuery.trim()) return songs
    return songs.filter((s) => matchSongQuery(s, deferredQuery))
  }, [songs, deferredQuery])

  // ===== 虚拟滚动：曲库上千时整表 map 会阻塞主线程数百毫秒 =====
  const scrollRef = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(0)
  const pendingScrollTop = useRef(0)
  const rafId = useRef<number | null>(null)
  const hasRows = filteredSongs.length > 0

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const measure = () => setViewportHeight(el.clientHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
    // activeTab 必须进依赖：默认落在 queue 标签页时 scrollRef 尚未挂载（el=null 提前返回），
    // 切到 library 后容器才出现；缺 activeTab 会导致 ResizeObserver 永不挂载、viewportHeight 恒为 0
  }, [hasRows, activeTab])

  useEffect(() => () => {
    if (rafId.current !== null) cancelAnimationFrame(rafId.current)
  }, [])

  const handleScroll = (event: React.UIEvent<HTMLDivElement>) => {
    pendingScrollTop.current = event.currentTarget.scrollTop
    if (rafId.current !== null) return
    rafId.current = requestAnimationFrame(() => {
      rafId.current = null
      setScrollTop(pendingScrollTop.current)
    })
  }

  const { start, end, topPad, bottomPad } = computeVirtualWindow(
    scrollTop,
    viewportHeight,
    filteredSongs.length,
  )

  // 在播队列标签页同样虚拟滚动：从音乐库播放时 queue.items 即全库（可能上千首），
  // 作为默认标签页若整表 map 会阻塞主线程（与全库列表虚拟滚动同口径）
  const queueWindow = computeVirtualWindow(
    scrollTop,
    viewportHeight,
    queueItems.length,
    QUEUE_ROW_HEIGHT,
  )

  // 切换标签页：两个列表共用 scrollTop / scrollRef 虚拟滚动状态，
  // 容器重新挂载后 DOM scrollTop 归零，状态不重置会渲染错位
  const switchTab = React.useCallback((tab: 'queue' | 'history' | 'library') => {
    if (tab === activeTab) return
    if (rafId.current !== null) {
      cancelAnimationFrame(rafId.current)
      rafId.current = null
    }
    setActiveTab(tab)
    setScrollTop(0)
    pendingScrollTop.current = 0
  }, [activeTab])

  // Ctrl+K 聚焦搜索联动：搜索框只在「全库列表」标签页渲染，队列 / 历史标签页下
  // App 全局 Ctrl+K（找不到可见搜索框）会静默失效 → 这里先切到全库列表再聚焦
  const pendingSearchFocus = useRef(false)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'k') return
      if (activeTab === 'library') return
      pendingSearchFocus.current = true
      switchTab('library')
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeTab, switchTab])

  useEffect(() => {
    if (activeTab !== 'library' || !pendingSearchFocus.current) return
    pendingSearchFocus.current = false
    // 全库列表标签页提交渲染后搜索框才在 DOM 中
    const input = document.getElementById('search-input') as HTMLInputElement | null
    input?.focus()
    input?.select()
  }, [activeTab])

  const handlePlay = (song: typeof currentSong) => {
    if (!song) return
    // 与 LibraryView.playFromLibrary 同口径：同时设置完整队列 + 当前歌曲，
    // 否则 queueStore 为空时「下一首 / 上一首」的 playNext/playPrev 返回 null，切歌不生效
    const songIndex = filteredSongs.findIndex((s) => s.id === song.id)
    useQueueStore.getState().setQueue(filteredSongs, Math.max(0, songIndex))
    useAudioStore.getState().setSong(song)
    void play()
  }

  return (
    <>
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* 三标签页切换：在播队列 / 播放历史 / 全库列表 */}
      <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
        {(([
          { key: 'queue', label: `在播队列 (${queueItems.length + interrupt.length + (activeInterrupt ? 1 : 0)})`, icon: 'ListMusic' as IconName },
          { key: 'history', label: `播放历史 (${queueHistory.length})`, icon: 'History' as IconName },
          { key: 'library', label: `全库列表 (${songs.length})`, icon: 'Library' as IconName },
        ]) as Array<{ key: 'queue' | 'history' | 'library'; label: string; icon: IconName }>).map((tab) => (
          <button
            key={tab.key}
            type="button"
            data-player-tab={tab.key}
            onClick={() => switchTab(tab.key)}
            style={{
              padding: '6px 12px',
              border: '1px solid ' + (activeTab === tab.key ? 'var(--border-accent)' : 'var(--border-subtle)'),
              borderRadius: 8,
              background: activeTab === tab.key ? 'var(--accent-light)' : 'transparent',
              color: activeTab === tab.key ? 'var(--accent)' : 'var(--text-muted)',
              cursor: 'pointer',
              fontSize: 'var(--fs-xs)',
              display: 'flex',
              alignItems: 'center',
              gap: 5,
              transition: 'all var(--transition-fast)',
            }}
          >
            <Icon name={tab.icon} size="xs" />
            {tab.label}
          </button>
        ))}
      </div>

      {/* 在播队列 / 播放历史 标签页内容 */}
      {activeTab === 'queue' && (
        <>
          {/* 「下一首播放」插队区：与 queueStore.interrupt 实时同步，置于原队列之前。
              放在滚动容器之外，避免影响下方虚拟滚动的行偏移计算 */}
          {(activeInterrupt || interrupt.length > 0) && (
            <div style={{ flexShrink: 0, background: 'var(--glass-base)', border: '1px solid var(--border-subtle)', borderRadius: 12, padding: '6px 8px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '2px 4px 6px', fontSize: 'var(--fs-xs)', color: 'var(--accent)', fontWeight: 600 }}>
                <Icon name="ListPlus" size="xs" />
                下一首播放 ({interrupt.length + (activeInterrupt ? 1 : 0)})
              </div>
              {activeInterrupt && (
                <div
                  data-interrupt-current="true"
                  onContextMenu={(event) => {
                    event.preventDefault()
                    setSongMenu({ song: activeInterrupt.song, x: event.clientX, y: event.clientY })
                  }}
                  style={{ ...interruptRowStyle, background: 'var(--accent-light)', color: 'var(--accent)' }}
                >
                  <Icon name="AudioLines" size="xs" style={{ marginRight: 6, flexShrink: 0 }} />
                  <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    正在播放 · {activeInterrupt.song.title} · {activeInterrupt.song.artist || '未知艺术家'}
                  </span>
                </div>
              )}
              {interrupt.map((item, index) => (
                <div
                  key={`${item.song.id}-${index}`}
                  data-interrupt-index={index}
                  onContextMenu={(event) => {
                    event.preventDefault()
                    setSongMenu({ song: item.song, x: event.clientX, y: event.clientY })
                  }}
                  style={interruptRowStyle}
                >
                  <span style={{ flexShrink: 0, marginRight: 8, fontSize: 'var(--fs-xs)', color: 'var(--accent)' }}>
                    {index === 0 ? '下一首' : `+${index + 1}`}
                  </span>
                  <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {item.song.title} · {item.song.artist || '未知艺术家'}
                  </span>
                  <button
                    type="button"
                    onClick={() => useQueueStore.getState().removeInterrupt(index)}
                    title="移出下一首播放队列"
                    aria-label={`移出下一首播放队列 ${item.song.title}`}
                    style={{ border: 'none', background: 'transparent', color: 'var(--text-muted)', cursor: 'pointer', padding: 4, display: 'flex', alignItems: 'center' }}
                  >
                    <Icon name="X" size="xs" />
                  </button>
                </div>
              ))}
            </div>
          )}
          <div
            ref={scrollRef}
            onScroll={handleScroll}
            style={{ flex: 1, minHeight: 0, overflowY: 'auto', background: 'var(--glass-base)', border: '1px solid var(--border-subtle)', borderRadius: 12, padding: 8 }}
          >
            {queueItems.length === 0 && !activeInterrupt && interrupt.length === 0 && (
              <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)', fontSize: 'var(--fs-sm)' }}>队列为空，从音乐库点击歌曲开始播放</div>
            )}
            {queueItems.length > 0 && (
              <div style={{ position: 'relative', height: queueItems.length * QUEUE_ROW_HEIGHT }}>
                {queueItems.slice(queueWindow.start, queueWindow.end).map((item, i) => {
                  const idx = queueWindow.start + i
                  // 正在播插队曲时，原队列的 currentIndex 不是实际在播项，不应错误高亮
                  const isCurrent = !activeInterrupt && idx === queueCurrentIndex
                  return (
                    <div
                      key={item.song.id}
                      onClick={() => {
                        useQueueStore.getState().setCurrentIndex(idx)
                        useAudioStore.getState().setSong(item.song)
                        void play()
                      }}
                      onContextMenu={(event) => {
                        event.preventDefault()
                        setSongMenu({ song: item.song, x: event.clientX, y: event.clientY })
                      }}
                      style={{
                        position: 'absolute',
                        left: 0,
                        right: 0,
                        top: idx * QUEUE_ROW_HEIGHT,
                        height: QUEUE_ROW_HEIGHT,
                        display: 'flex',
                        alignItems: 'center',
                        padding: '0 12px',
                        borderRadius: 6,
                        cursor: 'pointer',
                        background: isCurrent ? 'var(--accent-light)' : 'transparent',
                        color: isCurrent ? 'var(--accent)' : 'var(--text-primary)',
                        fontSize: 'var(--fs-sm)',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                      }}
                    >
                      {isCurrent && <Icon name="AudioLines" size="xs" style={{ marginRight: 6, flexShrink: 0 }} />}
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {item.song.title} · {item.song.artist || '未知艺术家'}
                      </span>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </>
      )}

      {activeTab === 'history' && (
        <div style={{ flex: 1, overflowY: 'auto', background: 'var(--glass-base)', border: '1px solid var(--border-subtle)', borderRadius: 12, padding: 8 }}>
          {queueHistory.length === 0 && <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)', fontSize: 'var(--fs-sm)' }}>暂无播放历史</div>}
          {[...queueHistory].reverse().map((item, i) => (
            <div
              key={`${item.song.id}-${i}`}
              onClick={() => {
                const qs = useQueueStore.getState()
                let idx = qs.items.findIndex((q) => q.song.id === item.song.id)
                if (idx === -1) {
                  // 历史曲可能已不在当前队列（如插队歌）：补入队尾再定位，
                  // 否则 setCurrentIndex(-1) 会让播放模式推进/上一首回溯全部错位
                  qs.addToQueue(item.song)
                  idx = useQueueStore.getState().items.length - 1
                }
                qs.setCurrentIndex(idx)
                useAudioStore.getState().setSong(item.song)
                void play()
              }}
              onContextMenu={(event) => {
                event.preventDefault()
                setSongMenu({ song: item.song, x: event.clientX, y: event.clientY })
              }}
              style={{
                padding: '8px 12px',
                cursor: 'pointer',
                borderRadius: 6,
                background: 'transparent',
                color: 'var(--text-primary)',
                fontSize: 'var(--fs-sm)',
                marginBottom: 2,
              }}
            >
              {item.song.title} · {item.song.artist || '未知艺术家'}
            </div>
          ))}
        </div>
      )}

      {/* 全库列表（原内容，仅 activeTab === 'library' 时渲染） */}
      {activeTab === 'library' && (
        <>
      {/* 歌曲相关数据速览（T1：从日记页迁移） */}
      <div style={{ display: 'flex', gap: 10, flexShrink: 0 }}>
        <div style={{ flex: 1, minWidth: 0, padding: '8px 12px', background: 'var(--glass-base)', border: '1px solid var(--border-glass)', borderRadius: 10, display: 'flex', alignItems: 'center', gap: 8 }}>
          <Icon name="Music" size="sm" style={{ color: 'var(--accent)', flexShrink: 0 }} />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>曲库</div>
            <div style={{ fontSize: 'var(--fs-lg)', fontWeight: 600, color: 'var(--text-primary)' }}>{overview.songCount} 首</div>
          </div>
          <div style={{ marginLeft: 'auto', minWidth: 0 }}>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>歌词</div>
            <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)' }}>{overview.lyricCount} 首</div>
          </div>
        </div>
        <div style={{ flex: 1, minWidth: 0, padding: '8px 12px', background: 'var(--glass-base)', border: '1px solid var(--border-glass)', borderRadius: 10, display: 'flex', alignItems: 'center', gap: 8 }}>
          <Icon name="Activity" size="sm" style={{ color: 'var(--accent)', flexShrink: 0 }} />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>累计播放</div>
            <div style={{ fontSize: 'var(--fs-lg)', fontWeight: 600, color: 'var(--text-primary)' }}>{overview.totalPlays} 次</div>
          </div>
          <div style={{ marginLeft: 'auto', minWidth: 0 }}>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>累计收听</div>
            <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)' }}>{formatDuration(overview.totalTime)}</div>
          </div>
        </div>
        <div style={{ flex: 1, minWidth: 0, padding: '8px 12px', background: 'var(--glass-base)', border: '1px solid var(--border-glass)', borderRadius: 10, display: 'flex', alignItems: 'center', gap: 8 }}>
          <Icon name="CalendarDays" size="sm" style={{ color: 'var(--accent)', flexShrink: 0 }} />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>今日收听</div>
            <div style={{ fontSize: 'var(--fs-lg)', fontWeight: 600, color: 'var(--text-primary)' }}>{overview.todayPlays} 次 · {formatDuration(overview.todaySeconds)}</div>
          </div>
        </div>
        {/* 热门歌曲（原「设置 → 播放统计」迁出项；数据来自核心统计服务，无记录时占位提示） */}
        <div style={{ flex: 1, minWidth: 0, padding: '8px 12px', background: 'var(--glass-base)', border: '1px solid var(--border-glass)', borderRadius: 10, display: 'flex', alignItems: 'center', gap: 8 }}>
          <Icon name="Flame" size="sm" style={{ color: 'var(--accent)', flexShrink: 0 }} />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>热门歌曲</div>
            <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {overview.mostPlayed ?? '暂无记录'}
            </div>
          </div>
        </div>
      </div>

      {/* 双栏主区（T-布局优化）：左侧歌曲列表占主宽，右侧 7 天统计窄栏；
          统计不再压在列表上方，列表不再被遮挡；矮窗时右栏内部滚动、左栏保持主高度 */}
      <div style={{ flex: 1, minHeight: 0, display: 'flex', gap: 16 }}>
      {/* 左栏：搜索框固定在列表上方（不随列表滚动），列表本体独立滚动 */}
      <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
      {/* 搜索栏（左栏列表上方，不压缩：任何窗口高度下始终完整可见） */}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexShrink: 0 }}>
        <div style={{ position: 'relative', flex: 1, minWidth: 0 }}>
          <Icon name="Search" size="xs" style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)', pointerEvents: 'none' }} />
          <input
            type="text"
            id="search-input"
            data-search-input
            className="search-input has-icon"
            placeholder="搜索歌曲..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{ width: '100%' }}
          />
        </div>
        {/* 搜索数量提示：仅在有搜索词时显示「匹配 N 首」；空词时全库总数已由「曲库 N 首」
            统计卡呈现，此处再渲染会与其同屏重复 */}
        {deferredQuery.trim() && (
          <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)', flexShrink: 0 }}>
            匹配 {filteredSongs.length} 首
          </span>
        )}
      </div>
      {/* 歌曲列表（左）：虚拟滚动；flex:1 占主宽。底部避让已由 Shell 的 main padding-bottom 统一承担 */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          overflow: 'auto',
          borderRadius: 12,
          border: '1px solid var(--border-glass)',
          background: 'var(--glass-base)',
        }}
      >
        {isLoading ? (
          <EmptyState icon="Loader" busy compact title="加载中…" description="正在读取本地曲库" />
        ) : filteredSongs.length === 0 ? (
          <EmptyState
            icon={searchQuery ? 'SearchX' : 'Library'}
            compact
            title={searchQuery ? '没有符合条件的歌曲' : '音乐库为空'}
            description={searchQuery ? '换个关键词，或清空搜索框查看全部歌曲' : '在设置中添加音乐文件夹后会自动扫描入库'}
          />
        ) : (
          <table className="data-table">
            <thead>
              <tr style={{ position: 'sticky', top: 0, background: 'var(--bg-secondary)', zIndex: 1 }}>
                <th style={{ ...thStyle, width: 32, textAlign: 'center' }}>#</th>
                <th style={thStyle}>标题</th>
                <th style={thStyle}>艺术家</th>
                <th style={{ ...thStyle, width: 60, textAlign: 'right' }}>时长</th>
                <th style={{ ...thStyle, width: 56, textAlign: 'center' }}>更多</th>
              </tr>
            </thead>
            <tbody>
              {topPad > 0 && (
                <tr style={{ height: topPad }}>
                  <td colSpan={5} style={spacerCellStyle} />
                </tr>
              )}
              {filteredSongs.slice(start, end).map((song, i) => {
                const idx = start + i
                const isActive = currentSong?.id === song.id
                return (
                  <tr
                    key={song.id}
                    className="player-song-row"
                    onClick={() => handlePlay(song)}
                    style={{
                      ...trStyle,
                      height: ROW_HEIGHT,
                      background: isActive ? 'var(--accent-light)' : 'transparent',
                      cursor: 'pointer',
                    }}
                    onMouseEnter={(e) => {
                      if (!isActive) (e.currentTarget as HTMLElement).style.background = 'var(--glass-hover)'
                    }}
                    onMouseLeave={(e) => {
                      if (!isActive) (e.currentTarget as HTMLElement).style.background = 'transparent'
                    }}
                    onContextMenu={(event) => {
                      // 右键：与音乐库同一套歌曲操作菜单（下一首播放 / 歌单 / 信息 / 歌词 / 定位文件）
                      event.preventDefault()
                      setSongMenu({ song, x: event.clientX, y: event.clientY })
                    }}
                  >
                    <td className="col-muted" style={{ ...tdStyle, width: 32, textAlign: 'center' }}>
                      {isActive && isPlaying ? (
                        <Icon name="Music" size="sm" active />
                      ) : (
                        idx + 1
                      )}
                    </td>
                    <td style={{ ...tdStyle, fontWeight: isActive ? 600 : 400 }}>
                      {song.cover ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <LazyCover src={resolveCoverUrl(song.cover, 64)!} alt={song.title} />
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{song.title}</span>
                        </div>
                      ) : (
                        song.title
                      )}
                    </td>
                    <td style={{ ...tdStyle, color: 'var(--text-secondary)' }}>
                      {song.artist}
                    </td>
                    <td className="col-muted" style={{ ...tdStyle, width: 60, textAlign: 'right' }}>
                      {song.duration > 0 ? formatDuration(song.duration) : '-:--'}
                    </td>
                    <td className="col-muted" style={{ ...tdStyle, width: 56, textAlign: 'center' }}>
                      <button
                        className="player-song-row-action"
                        onClick={(event) => {
                          event.stopPropagation()
                          // 与音乐库同一套歌曲操作菜单，锚定在按钮右下角（靠近边缘由菜单自身夹紧）
                          const rect = event.currentTarget.getBoundingClientRect()
                          setSongMenu({ song, x: rect.right - 196, y: rect.bottom + 4 })
                        }}
                        title="更多操作"
                        aria-label={`更多操作 ${song.title}`}
                        aria-haspopup="menu"
                        style={{
                          background: 'transparent', border: 'none', color: 'var(--text-secondary)',
                          cursor: 'pointer', padding: '3px', borderRadius: 4, lineHeight: 1,
                        }}
                      ><Icon name="MoreVertical" size="xs" /></button>
                    </td>
                  </tr>
                )
              })}
              {bottomPad > 0 && (
                <tr style={{ height: bottomPad }}>
                  <td colSpan={5} style={spacerCellStyle} />
                </tr>
              )}
            </tbody>
          </table>
        )}
      </div>
      </div>

      {/* 右栏：7 天统计（纵向双卡：最近 7 天播放 / 播放次数 7 天累计）；窄视口自动隐藏右栏
          避免挤占列表（1100px 以下）——Electron 主窗 minWidth 900 + 侧栏后主区约 700px，
          此时右栏以内部纵向滚动承载，保持可用 */}
      <div style={{ flexShrink: 0, width: 360, maxWidth: '38%', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <PlayerStatsPanel />
      </div>
      </div>
        </>
      )}
    </div>
    {songMenu && (
      <SongContextMenu
        song={songMenu.song}
        x={songMenu.x}
        y={songMenu.y}
        onClose={() => setSongMenu(null)}
      />
    )}
    </>
  )
}

/** 在播队列行高（固定行高供虚拟滚动计算） */
const QUEUE_ROW_HEIGHT = 40

/** 「下一首播放」插队区行样式 */
const interruptRowStyle: React.CSSProperties = {
  height: QUEUE_ROW_HEIGHT,
  display: 'flex',
  alignItems: 'center',
  padding: '0 12px',
  borderRadius: 6,
  color: 'var(--text-primary)',
  fontSize: 'var(--fs-sm)',
  cursor: 'context-menu',
}

const thStyle: React.CSSProperties = {
  textAlign: 'left',
  color: 'var(--text-muted)',
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.06em',
  borderBottom: '1px solid var(--border-subtle)',
}

const trStyle: React.CSSProperties = {
  transition: 'background var(--transition-fast)',
}

/** 虚拟滚动占位行单元格：不能有 padding/border，否则占位行会被撑高 */
const spacerCellStyle: React.CSSProperties = { padding: 0, border: 'none' }

const tdStyle: React.CSSProperties = {
  borderBottom: '1px solid var(--border-subtle)',
  color: 'var(--text-primary)',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  maxWidth: 200,
}
