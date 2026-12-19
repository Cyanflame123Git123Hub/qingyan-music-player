/**
 * PlayerStatsPanel - 播放页双栏统计面板
 *
 * 左栏：最近 7 天播放列表（按歌曲最后播放时间降序，10 首）
 * 右栏：最近 7 天播放次数列表（按累计次数排序，可手动升序/降序切换，10 首）
 *
 * 数据源：diaryStore.dailyRecords（每日自动听歌记录）。
 * 每日记录的 songs 含 playCount（当日次数，旧数据按 1 兜底）与 lastPlayedAt
 * （当日最后播放时间，旧数据回退日记录的 lastPlayedAt）。
 */

import { useMemo, useState } from 'react'
import { useDiaryStore, todayKey } from '@/stores/diaryStore'
import { useLibraryStore } from '@/stores/libraryStore'
import { useAudioStore } from '@/stores/audioStore'
import { useQueueStore } from '@/stores/queueStore'
import { Icon } from '@/components/Icon'
import type { DiarySongRef, Song } from '@/types'

const DISPLAY_COUNT = 10

/** 最近 7 天的日期键（今天为第 7 天，含今日） */
function last7DayKeys(): string[] {
  const keys: string[] = []
  for (let i = 6; i >= 0; i--) {
    const d = new Date()
    d.setDate(d.getDate() - i)
    keys.push(todayKey(d))
  }
  return keys
}

/** 日内条目排序键：歌曲级 lastPlayedAt 缺失时回退日记录的 lastPlayedAt */
function songTs(song: DiarySongRef, dayLastPlayedAt: number): number {
  return song.lastPlayedAt ?? dayLastPlayedAt
}

/** 聚合 7 天内每首歌：最后一次播放时间 + 累计次数 */
interface AggSong {
  path: string
  title: string
  artist: string
  count: number
  lastPlayedAt: number
}

function aggregateLast7(dailyRecords: Record<string, { songs: DiarySongRef[]; lastPlayedAt: number }>): AggSong[] {
  const map = new Map<string, AggSong>()
  for (const key of last7DayKeys()) {
    const entry = dailyRecords[key]
    if (!entry) continue
    for (const song of entry.songs) {
      const ts = songTs(song, entry.lastPlayedAt)
      const count = song.playCount ?? 1
      const prev = map.get(song.path)
      if (prev) {
        prev.count += count
        prev.lastPlayedAt = Math.max(prev.lastPlayedAt, ts)
      } else {
        map.set(song.path, { path: song.path, title: song.title, artist: song.artist, count, lastPlayedAt: ts })
      }
    }
  }
  return Array.from(map.values())
}

/** 日期键 → 「今天 / 昨天 / M-D」短标签 */
function dayLabel(dateKey: string): string {
  const today = todayKey()
  const yesterday = todayKey(new Date(Date.now() - 86400000))
  if (dateKey === today) return '今天'
  if (dateKey === yesterday) return '昨天'
  return dateKey.slice(5).replace('-', '/')
}

/** 时间戳 → 「今天 / 昨天 / M-D」相对标签 */
function dayLabelOfTs(ts: number): string {
  return dayLabel(todayKey(new Date(ts)))
}

/** 周内累计播放总次数（信息密度：右栏头部展示核心指标） */
function totalWeekPlays(dailyRecords: Record<string, { songs: Array<{ playCount?: number }> }>): number {
  let total = 0
  for (const key of last7DayKeys()) {
    const entry = dailyRecords[key]
    if (!entry) continue
    for (const s of entry.songs) total += s.playCount ?? 1
  }
  return total
}

const rowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '4px 10px',
  borderRadius: 6,
  cursor: 'pointer',
  transition: 'background var(--transition-fast)',
  minHeight: 28,
}

export function PlayerStatsPanel() {
  const dailyRecords = useDiaryStore((s) => s.dailyRecords)
  const songsMap = useLibraryStore((s) => s.songs)
  const currentSong = useAudioStore((s) => s.currentSong)
  // 播放次数列表排序方向：默认降序（最热在前），可手动切换升序
  const [countDir, setCountDir] = useState<'desc' | 'asc'>('desc')

  const recentTop = useMemo(() => {
    const records = dailyRecords as Record<string, { songs: DiarySongRef[]; lastPlayedAt: number }>
    const merged = new Map<string, AggSong>()
    for (const key of last7DayKeys()) {
      const entry = records[key]
      if (!entry) continue
      for (const song of entry.songs) {
        const ts = songTs(song, entry.lastPlayedAt)
        const prev = merged.get(song.path)
        if (!prev) {
          merged.set(song.path, { path: song.path, title: song.title, artist: song.artist, count: song.playCount ?? 1, lastPlayedAt: ts })
        } else {
          prev.count += song.playCount ?? 1
          prev.lastPlayedAt = Math.max(prev.lastPlayedAt, ts)
        }
      }
    }
    return [...merged.values()].sort((a, b) => b.lastPlayedAt - a.lastPlayedAt).slice(0, DISPLAY_COUNT)
  }, [dailyRecords])

  const countTop = useMemo(() => {
    const agg = aggregateLast7(dailyRecords)
    agg.sort((a, b) => (countDir === 'desc' ? b.count - a.count : a.count - b.count))
    return agg.slice(0, DISPLAY_COUNT)
  }, [dailyRecords, countDir])

  const playByPath = (path: string) => {
    const allSongs = Array.from(songsMap.values())
    const song: Song | undefined = allSongs.find((s) => s.path === path)
    if (!song) return
    // 用完整曲库做队列（而非单曲队列）：单曲队列会让顺序模式下「下一首/上一首」
    // 永远无目标而切歌失败——这是「部分情况下切歌不成功」的根因之一（从统计面板
    // 起播时队列退化为单首，而普通列表/歌单起播用全量队列则正常）。song 命中保证 idx ≥0。
    const idx = Math.max(0, allSongs.findIndex((s) => s.path === path))
    useQueueStore.getState().setQueue(allSongs, idx)
    useAudioStore.getState().setSong(song)
    void useAudioStore.getState().play()
  }

  const cardStyle: React.CSSProperties = {
    flex: 1,
    minWidth: 0,
    // 作为 grid 项：minHeight:0 才允许被网格行高压缩到内容以下，内部滚动生效
    minHeight: 0,
    background: 'var(--glass-base)',
    border: '1px solid var(--border-glass)',
    borderRadius: 12,
    padding: '8px 0 4px',
    // 面板被矮窗压缩时内部可滚动（而非被剪断或挤压歌曲列表）
    overflow: 'auto',
  }
  const headerStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '0 10px 6px',
    borderBottom: '1px solid var(--border-subtle)',
  }
  const titleStyle: React.CSSProperties = {
    fontSize: 'var(--fs-sm)',
    fontWeight: 600,
    color: 'var(--text-secondary)',
  }
  const emptyStyle: React.CSSProperties = {
    padding: '18px 10px',
    textAlign: 'center',
    color: 'var(--text-muted)',
    fontSize: 'var(--fs-sm)',
  }

  const renderRow = (item: AggSong, index: number, meta: string, isActive: boolean) => (
    <div
      key={item.path}
      role="button"
      tabIndex={0}
      aria-label={`播放 ${item.title}`}
      className="qy-pressable"
      style={{ ...rowStyle, background: isActive ? 'var(--accent-light)' : 'transparent' }}
      onClick={() => playByPath(item.path)}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); playByPath(item.path) } }}
      onMouseEnter={(e) => { if (!isActive) e.currentTarget.style.background = 'var(--glass-hover)' }}
      onMouseLeave={(e) => { if (!isActive) e.currentTarget.style.background = 'transparent' }}
    >
      <span style={{
        width: 20, textAlign: 'center', fontSize: 'var(--fs-xs)', flexShrink: 0,
        // Top3 排名用 accent 强调（视觉层次：核心条目突出）
        color: index < 3 ? 'var(--accent)' : 'var(--text-muted)',
        fontWeight: index < 3 ? 700 : 400,
      }}>
        {index + 1}
      </span>
      <span style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <span style={{ fontSize: 'var(--fs-sm)', color: isActive ? 'var(--accent)' : 'var(--text-primary)', fontWeight: isActive ? 600 : 400, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {item.title}
        </span>
        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {item.artist}
        </span>
      </span>
      <span className="qy-metric-value" style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', flexShrink: 0 }}>
        {meta}
      </span>
    </div>
  )

  return (
    // 双栏网格：窄窗口自动堆叠为单列（多端布局一致）；
    // maxHeight 上限 + minmax(0,1fr) 行高：矮窗时面板被压缩、卡片内部滚动，把空间让给歌曲列表；
    // 高窗时也封顶，避免统计区吃掉列表可视高度（“列表看不到”根因）
    <div style={{
      display: 'grid',
      gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
      gridAutoRows: 'minmax(0, 1fr)',
      gap: 12,
      flexShrink: 1,
      minHeight: 0,
      maxHeight: 'min(42vh, 380px)',
      overflow: 'hidden',
    }}>
      {/* 左栏：最近 7 天播放（按最后播放时间降序） */}
      <div style={cardStyle}>
        <div style={headerStyle}>
          <span style={titleStyle}>最近 7 天播放</span>
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
            {recentTop.length > 0 ? `最久未听：${dayLabelOfTs(recentTop[0].lastPlayedAt)}` : '暂无记录'}
          </span>
        </div>
        {recentTop.length === 0 ? (
          <div style={emptyStyle}>近 7 天暂无播放记录</div>
        ) : (
          recentTop.map((item, i) => {
            const day = last7DayKeys().find((k) => {
              const records = dailyRecords as Record<string, { songs: DiarySongRef[] }>
              return records[k]?.songs.some((s) => s.path === item.path)
            })
            return renderRow(item, i, day ? dayLabel(day) : '', currentSong?.path === item.path)
          })
        )}
      </div>

      {/* 右栏：播放次数（7 天累计，可升/降序切换） */}
      <div style={cardStyle}>
        <div style={headerStyle}>
          <span style={titleStyle}>播放次数（7 天累计）</span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <span className="qy-metric-value" style={{ fontSize: 'var(--fs-sm)', color: 'var(--accent)' }}>
              合计 {totalWeekPlays(dailyRecords as Record<string, { songs: Array<{ playCount?: number }> }>)} 次
            </span>
            <button
              onClick={() => setCountDir((d) => (d === 'desc' ? 'asc' : 'desc'))}
              title={countDir === 'desc' ? '当前：降序（点击切换升序）' : '当前：升序（点击切换降序）'}
              aria-label={countDir === 'desc' ? '切换为升序' : '切换为降序'}
              className="qy-pressable"
              style={{
                display: 'flex', alignItems: 'center', gap: 4,
                background: 'transparent', border: '1px solid var(--border-subtle)',
                borderRadius: 6, padding: '2px 8px', cursor: 'pointer',
                color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)',
              }}
              onMouseEnter={(e) => { e.currentTarget.style.color = 'var(--accent)'; e.currentTarget.style.borderColor = 'var(--border-accent)' }}
              onMouseLeave={(e) => { e.currentTarget.style.color = 'var(--text-secondary)'; e.currentTarget.style.borderColor = 'var(--border-subtle)' }}
            >
              <Icon name={countDir === 'desc' ? 'ArrowDownWideNarrow' : 'ArrowUpNarrowWide'} size="xs" />
              {countDir === 'desc' ? '降序' : '升序'}
            </button>
          </span>
        </div>
        {countTop.length === 0 ? (
          <div style={emptyStyle}>近 7 天暂无播放记录</div>
        ) : (
          countTop.map((item, i) => renderRow(item, i, `${item.count} 次`, currentSong?.path === item.path))
        )}
      </div>
    </div>
  )
}
