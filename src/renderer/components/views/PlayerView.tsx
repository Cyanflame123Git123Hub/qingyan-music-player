/**
 * PlayerView - 播放视图（完整实现）
 *
 * 功能：
 * - 频谱可视化（SpectrumVisualizer）
 * - 歌曲列表（搜索 + 点击播放 + 当前高亮）
 * - 空状态提示
 */

import React, { useEffect, useState, useMemo, useRef, useLayoutEffect, useDeferredValue } from 'react'
import { useAudioStore } from '@/stores/audioStore'
import { useLibraryStore, compareSongsByTitle } from '@/stores/libraryStore'
import { useQueueStore } from '@/stores/queueStore'
import { useUIStore } from '@/stores/uiStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { formatDuration } from '@/utils/helpers'
import { ROW_HEIGHT, computeVirtualWindow } from '@/utils/virtualScroll'
import { SpectrumVisualizer } from './SpectrumVisualizer'
import { PlayerStatsPanel } from './PlayerStatsPanel'
import { Icon } from '@/components/Icon'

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
  const accentColor = useSettingsStore((s) => s.accentColor)

  // 只订阅 songs 本身，避免在 selector 内构造新数组导致 store 任意更新都触发重渲染
  const songsMap = useLibraryStore((s) => s.songs)
  const songs = useMemo(
    () => Array.from(songsMap.values()).sort(compareSongsByTitle),
    [songsMap],
  )
  const isLoading = useLibraryStore((s) => s.isLoading)
  const loadLibrary = useLibraryStore((s) => s.loadLibrary)
  const searchQuery = useUIStore((s) => s.searchQuery)
  const setSearchQuery = useUIStore((s) => s.setSearchQuery)

  // 挂载时加载音乐库（空状态由 store 的 isLoading 驱动，无需额外的挂载标志）
  useEffect(() => {
    loadLibrary()
  }, [])

  // 搜索过滤：useDeferredValue 将搜索词与输入解耦，每 keystroke 不再触发全表 O(n) filter 重渲染
  // React 自动调度：低优先级时跳过中间帧，仅最终稳定值触发过滤
  const deferredQuery = useDeferredValue(searchQuery)
  // 过滤后的歌曲列表
  const filteredSongs = useMemo(() => {
    if (!deferredQuery.trim()) return songs
    const q = deferredQuery.toLowerCase()
    // P1-2：优先走 searchKey（单字段 O(n)），避免对 3 字段各做一次 toLowerCase + includes（O(3n)）
    // searchKey 在入库时由 generateSearchKey 生成（title/artist/album 小写拼接）；
    // 旧数据无此字段时 fallback 临时计算
    return songs.filter(
      (s) => (s.searchKey ?? `${s.title} ${s.artist} ${s.album}`.toLowerCase()).includes(q)
    )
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
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', gap: 16, paddingBottom: 'var(--player-bar-height)' }}>
      {/* 频谱可视化（颜色跟随 accentColor 主题变量）：高度随视口 clamp 伸缩，矮窗不挤压下方列表 */}
      <SpectrumVisualizer
        height="clamp(120px, 20vh, 180px)"
        barCount={48}
        color={accentColor}
      />

      {/* 搜索栏 */}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <input
          type="text"
          id="search-input"
          placeholder="搜索歌曲..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          style={{
            flex: 1,
            padding: '8px 12px',
            borderRadius: 8,
            border: '1px solid var(--border-glass)',
            background: 'var(--glass-strong)',
            color: 'var(--text-primary)',
            fontSize: 'var(--fs-md)',
            outline: 'none',
          }}
        />
        <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>
          {filteredSongs.length} 首
        </span>
      </div>

      {/* 双栏统计面板：最近 7 天播放 / 播放次数（各 10 首，次数可升/降序切换） */}
      <PlayerStatsPanel />

      {/* 歌曲列表 */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        style={{
          flex: 1,
          overflow: 'auto',
          borderRadius: 12,
          border: '1px solid var(--border-glass)',
          background: 'var(--glass-base)',
        }}
      >
        {isLoading ? (
          <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)' }}>
            正在加载音乐库...
          </div>
        ) : filteredSongs.length === 0 ? (
          <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)' }}>
            {searchQuery ? (
              '没有找到匹配的歌曲'
            ) : (
              <>
                <div>音乐库为空</div>
                <div style={{ fontSize: 'var(--fs-sm)', marginTop: 4 }}>请在设置中添加音乐文件夹</div>
              </>
            )}
          </div>
        ) : (
          <table className="data-table">
            <thead>
              <tr style={{ position: 'sticky', top: 0, background: 'var(--bg-secondary)', zIndex: 1 }}>
                <th style={thStyle}>#</th>
                <th style={thStyle}>标题</th>
                <th style={thStyle}>艺术家</th>
                <th style={thStyle}>专辑</th>
                <th style={{ ...thStyle, width: 60, textAlign: 'right' }}>时长</th>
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
                    <td style={{ ...tdStyle, color: 'var(--text-secondary)', fontSize: 'var(--fs-sm)' }}>
                      {song.album}
                    </td>
                    <td className="col-muted" style={{ ...tdStyle, textAlign: 'right' }}>
                      {song.duration > 0 ? formatDuration(song.duration) : '-:--'}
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
