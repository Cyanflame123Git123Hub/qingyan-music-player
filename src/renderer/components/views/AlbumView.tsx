/**
 * AlbumView - 专辑列表页
 *
 * 按 `Song.album` 聚合为专辑封面墙（专辑名 / 首数 / 封面），
 * 点卡片进入专辑详情，内嵌该专辑歌曲列表（虚拟滚动 + 复用「更多」菜单），
 * 支持播放整张专辑 / 逐首播放。无专辑信息的歌曲归「未知专辑」桶并排末尾。
 */

import { useCallback, useMemo, useState, useRef, useEffect, useLayoutEffect } from 'react'
import type { CSSProperties } from 'react'
import type { Song } from '@/types'
import { useLibraryStore, selectSortedSongs } from '@/stores/libraryStore'
import { useAudioStore } from '@/stores/audioStore'
import { useQueueStore } from '@/stores/queueStore'
import { useUIStore } from '@/stores/uiStore'
import { formatDuration } from '@/utils/helpers'
import { resolveCoverUrl } from '@/utils/coverUrl'
import { matchSongQuery } from '@/utils/libraryFilter'
import { groupSongsByAlbum, songsInAlbum, type AlbumGroup } from '@/utils/albumGroups'
import { computeVirtualWindow, ROW_HEIGHT } from '@/utils/virtualScroll'
import { Icon } from '@/components/Icon'
import { EmptyState } from '@/components/EmptyState'
import { SongContextMenu } from '@/components/SongContextMenu'
import { requestNextPlay } from '@/utils/requestNextPlay'

// ===== 封面墙卡片 =====

function AlbumCard({ group, onOpen, style }: { group: AlbumGroup; onOpen: () => void; style?: CSSProperties }) {
  const [failed, setFailed] = useState(false)
  const showCover = group.cover && !failed
  return (
    <button
      onClick={onOpen}
      style={{
        display: 'flex', flexDirection: 'column', gap: 8, padding: 12,
        background: 'var(--glass-subtle)', border: `1px solid ${group.unknown ? 'var(--border-subtle)' : 'var(--border-glass)'}`,
        borderRadius: 14, cursor: 'pointer', minWidth: 0, textAlign: 'left',
        boxShadow: 'var(--shadow-glass-sm)', transition: 'transform var(--transition-fast), border-color var(--transition-fast)',
        ...style,
      }}
      onMouseEnter={(e) => { e.currentTarget.style.transform = 'translateY(-2px)'; e.currentTarget.style.borderColor = 'var(--border-highlight)' }}
      onMouseLeave={(e) => { e.currentTarget.style.transform = ''; e.currentTarget.style.borderColor = group.unknown ? 'var(--border-subtle)' : 'var(--border-glass)' }}
    >
      <div style={{
        width: '100%', aspectRatio: '1', borderRadius: 10, overflow: 'hidden',
        background: 'var(--bg-tertiary)', display: 'flex', alignItems: 'center', justifyContent: 'center',
        border: '1px solid var(--border-glass)',
      }}>
        {showCover ? (
          <img
            src={resolveCoverUrl(group.cover, 256)!}
            alt={group.name}
            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
            onError={() => setFailed(true)}
          />
        ) : (
          <Icon name={group.unknown ? 'HelpCircle' : 'Disc3'} size="xl" style={{ opacity: 0.4 }} />
        )}
      </div>
      <div style={{ fontSize: 'var(--fs-md)', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: group.unknown ? 'var(--text-muted)' : 'var(--text-primary)' }}>
        {group.name}
      </div>
      <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{group.count} 首</div>
    </button>
  )
}

// ===== 专辑详情内的歌曲行（虚拟滚动） =====

interface AlbumDetailProps {
  album: AlbumGroup
  songs: Song[]
  onBack: () => void
}

function AlbumDetail({ album, songs, onBack }: AlbumDetailProps) {
  const currentSong = useAudioStore((s) => s.currentSong)
  const isPlaying = useAudioStore((s) => s.isPlaying)
  const setSong = useAudioStore((s) => s.setSong)
  const play = useAudioStore((s) => s.play)
  const setQueue = useQueueStore((s) => s.setQueue)
  const [songMenu, setSongMenu] = useState<{ song: Song; x: number; y: number } | null>(null)

  // 虚拟滚动
  const scrollRef = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(0)
  const pendingScrollTop = useRef(0)
  const rafId = useRef<number | null>(null)

  const hasRows = songs.length > 0

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const measure = () => setViewportHeight(el.clientHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasRows])

  useEffect(() => () => { if (rafId.current !== null) cancelAnimationFrame(rafId.current) }, [])

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    pendingScrollTop.current = e.currentTarget.scrollTop
    if (rafId.current !== null) return
    rafId.current = requestAnimationFrame(() => { rafId.current = null; setScrollTop(pendingScrollTop.current) })
  }

  const { start, end, topPad, bottomPad } = computeVirtualWindow(scrollTop, viewportHeight, songs.length)

  const playAlbum = () => {
    if (songs.length === 0) return
    setQueue(songs, 0)
    setSong(songs[0])
    void play()
  }

  const playRow = (song: Song) => {
    const idx = Math.max(0, songs.findIndex((s) => s.id === song.id))
    setQueue(songs, idx)
    setSong(song)
    void play()
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {/* 详情头部 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '14px 20px', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
        <button onClick={onBack} aria-label="返回专辑列表" title="返回专辑列表" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-secondary)', display: 'inline-flex', padding: 4, borderRadius: 6 }}>
          <Icon name="ArrowLeft" size="sm" />
        </button>
        {album.cover ? (
          <img src={resolveCoverUrl(album.cover, 112)!} alt={album.name} style={{ width: 56, height: 56, borderRadius: 8, objectFit: 'cover', border: '1px solid var(--border-glass)', flexShrink: 0 }} />
        ) : (
          <div style={{ width: 56, height: 56, borderRadius: 8, background: 'var(--bg-tertiary)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <Icon name="Disc3" size="md" style={{ opacity: 0.5 }} />
          </div>
        )}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 'var(--fs-lg)', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{album.name}</div>
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{album.count} 首</div>
        </div>
        <button
          onClick={playAlbum}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 14px', borderRadius: 8, border: 'none', background: 'var(--accent)', color: 'var(--text-on-accent)', fontSize: 'var(--fs-sm)', fontWeight: 600, cursor: 'pointer', boxShadow: 'var(--shadow-accent)' }}
        >
          <Icon name="Play" size="xs" /> 播放全部
        </button>
      </div>

      {/* 歌曲列表 */}
      <div ref={scrollRef} onScroll={handleScroll} style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '4px 12px 12px' }}>
        {songs.length === 0 ? (
          <EmptyState icon="Music" compact title="该专辑暂无歌曲" description="专辑信息已存在，但歌曲可能已被移除" />
        ) : (
          <>
            {topPad > 0 && <div style={{ height: topPad }} />}
            {songs.slice(start, end).map((song, i) => {
              const idx = start + i
              const isCurrent = currentSong?.id === song.id
              return (
                <div
                  key={song.id}
                  className="album-song-row"
                  onClick={() => playRow(song)}
                  style={{
                    height: ROW_HEIGHT, display: 'flex', alignItems: 'center', gap: 10,
                    padding: '0 8px', borderRadius: 8, cursor: 'pointer',
                    background: isCurrent ? 'var(--accent-light)' : 'transparent',
                  }}
                  onMouseEnter={(e) => { if (!isCurrent) (e.currentTarget as HTMLElement).style.background = 'var(--glass-hover)' }}
                  onMouseLeave={(e) => { if (!isCurrent) (e.currentTarget as HTMLElement).style.background = isCurrent ? 'var(--accent-light)' : 'transparent' }}
                  onContextMenu={(e) => { e.preventDefault(); const r = e.currentTarget.getBoundingClientRect(); setSongMenu({ song, x: r.right - 196, y: r.bottom + 4 }) }}
                >
                  <span style={{ width: 24, textAlign: 'center', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', flexShrink: 0 }}>
                    {isCurrent && isPlaying ? <Icon name="Music" size="xs" active /> : idx + 1}
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 'var(--fs-md)', fontWeight: isCurrent ? 600 : 400, color: isCurrent ? 'var(--accent)' : 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {song.title}
                    </div>
                    <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {song.artist || '—'}
                    </div>
                  </div>
                  <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', flexShrink: 0 }}>
                    {song.duration > 0 ? formatDuration(song.duration) : '-:--'}
                  </span>
                  <button
                    onClick={(e) => { e.stopPropagation(); requestNextPlay(song) }}
                    title="下一首播放" aria-label={`下一首播放 ${song.title}`}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', padding: 4, borderRadius: 4, flexShrink: 0 }}
                  >
                    <Icon name="ListPlus" size="xs" />
                  </button>
                </div>
              )
            })}
            {bottomPad > 0 && <div style={{ height: bottomPad }} />}
          </>
        )}
      </div>

      {songMenu && (
        <SongContextMenu
          song={songMenu.song}
          x={songMenu.x}
          y={songMenu.y}
          onClose={() => setSongMenu(null)}
          onPlay={(s) => { const i = songs.findIndex((x) => x.id === s.id); if (i >= 0) { setQueue(songs, i); setSong(s); void play() } else { setSong(s); void play() } }}
        />
      )}
    </div>
  )
}

// ===== 主视图 =====

export function AlbumView() {
  const songsMap = useLibraryStore((s) => s.songs)
  const songs = useMemo(() => selectSortedSongs(songsMap), [songsMap])
  const searchQuery = useUIStore((s) => s.searchQuery)
  const setSearchQuery = useUIStore((s) => s.setSearchQuery)
  const [openAlbum, setOpenAlbum] = useState<AlbumGroup | null>(null)

  const filtered = useMemo(
    () => (searchQuery.trim() ? songs.filter((s) => matchSongQuery(s, searchQuery)) : songs),
    [songs, searchQuery],
  )
  const albums = useMemo(() => groupSongsByAlbum(filtered), [filtered])
  const openSongs = useMemo(
    () => (openAlbum ? songsInAlbum(songs, openAlbum.name) : []),
    [openAlbum, songs],
  )

  const handleBack = useCallback(() => { setOpenAlbum(null); setSearchQuery('') }, [setSearchQuery])

  if (openAlbum) {
    return <AlbumDetail album={openAlbum} songs={openSongs} onBack={handleBack} />
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {/* 标题行 */}
      <div style={{ padding: '12px 20px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
        <Icon name="Disc3" size="sm" style={{ color: 'var(--accent)' }} />
        <span style={{ fontSize: 'var(--fs-lg)', fontWeight: 600 }}>专辑</span>
        <div style={{ marginLeft: 'auto', position: 'relative', width: 220, maxWidth: '40%' }}>
          <Icon name="Search" size="xs" style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)', pointerEvents: 'none' }} />
          <input
            type="text"
            className="search-input has-icon"
            placeholder="搜索专辑 / 歌手…"
            aria-label="搜索专辑"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{ width: '100%' }}
          />
        </div>
      </div>

      {/* 封面墙 */}
      <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '16px 20px' }}>
        {albums.length === 0 ? (
          <EmptyState
            icon={searchQuery.trim() ? 'SearchX' : 'Disc3'}
            compact
            title={songs.length === 0 ? '曲库为空' : '当前搜索无匹配专辑'}
            description={songs.length === 0 ? '先在音乐库中添加音乐文件夹' : '可清除搜索词查看全部专辑'}
            actions={songs.length > 0 && searchQuery.trim() ? [{ label: '清除搜索', onClick: () => setSearchQuery('') }] : undefined}
          />
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 14 }}>
            {albums.map((group) => (
              <AlbumCard key={group.key} group={group} onOpen={() => setOpenAlbum(group)} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
