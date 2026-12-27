/**
 * PlayerView - 播放视图（完整实现）
 *
 * 功能：
 * - 歌曲列表（搜索 + 点击播放 + 当前高亮）
 * - 双栏统计面板（最近 7 天播放 / 播放次数）
 * - 空状态提示
 * 注：顶部频谱可视化已移除，实时频谱改由全局频谱背景层（VisualizerBackground，
 * 可调用插件）在任意页面背景呈现，见 可视化 页管理。
 */

import React, { useEffect, useState, useMemo, useRef, useLayoutEffect, useDeferredValue } from 'react'
import { useAudioStore } from '@/stores/audioStore'
import { useLibraryStore, selectSortedSongs } from '@/stores/libraryStore'
import { useQueueStore } from '@/stores/queueStore'
import { useUIStore } from '@/stores/uiStore'
import { formatDuration } from '@/utils/helpers'
import { matchSongQuery } from '@/utils/libraryFilter'
import { ROW_HEIGHT, computeVirtualWindow } from '@/utils/virtualScroll'
import { PlayerStatsPanel, readPlayerOverviewStats } from './PlayerStatsPanel'
import { Icon } from '@/components/Icon'
import { EmptyState } from '@/components/EmptyState'
import { SongContextMenu } from '@/components/SongContextMenu'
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
  // 真实态歌词缓存就绪后重算统计卡（lyricCount 由恒真推断改为 lyricExistence status==='has'）
  useEffect(() => {
    const id = setTimeout(() => setOverview(readPlayerOverviewStats()), 0)
    return () => clearTimeout(id)
  }, [songsMap, lyricExistence])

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
  }, [hasRows])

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
        {/* 热门歌曲（原「设置 → 播放统计」迁出项；StatsPlugin 未启用时占位提示） */}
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
                          <LazyCover src={song.cover} alt={song.title} />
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
