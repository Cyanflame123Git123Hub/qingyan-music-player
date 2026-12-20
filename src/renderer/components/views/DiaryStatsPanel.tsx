/**
 * DiaryStatsPanel - 日记页右侧统计面板
 *
 * 展示三类信息：
 * - 歌曲数量统计：库中歌曲总数
 * - 歌词数量统计：有歌词文件的歌曲数（statFiles 批量探测 inferLyricPath/lyricPath 存在性）
 * - 播放统计：累计播放次数 / 收听时长 / 最热歌曲（来自 StatsPlugin；未启用时降级提示）
 * - 今日速览：当日听歌次数与收听时长（diaryStore 自动累积）
 *
 * 独立组件订阅各 store，避免把大列表的重渲染传播到日记瀑布流。
 * 合规：派生值走 useMemo、统计快照走惰性初始化 + setTimeout(0) 刷新，
 * 不在 effect 体内同步 setState（react-hooks/set-state-in-effect）。
 */

import { useEffect, useMemo, useState } from 'react'
import { useLibraryStore } from '@/stores/libraryStore'
import { useDiaryStore, todayKey } from '@/stores/diaryStore'
import { MusicCalendar } from './MusicCalendar'
import { inferLyricPath } from '@/utils/inferLyricPath'
import { formatDuration } from '@/utils/helpers'
import { PluginManager } from '@/plugins/PluginManager'
import { StatsPlugin } from '@/plugins/StatsPlugin'
import { Icon } from '@/components/Icon'

/** 计算歌曲的有效歌词路径（手动关联优先，否则同名推断） */
function lyricPathOf(song: { path: string; lyricPath?: string }): string | null {
  return song.lyricPath || inferLyricPath(song.path) || null
}

/** 播放统计快照（纯函数，供惰性初始化 + 定时刷新读取） */
interface PlayStats {
  enabled: boolean
  totalPlays: number
  totalTime: number
  mostPlayed: string | null
}

function readPlayStats(): PlayStats {
  try {
    const pm = PluginManager.getInstance()
    if (!pm.isEnabled('stats')) {
      return { enabled: false, totalPlays: 0, totalTime: 0, mostPlayed: null }
    }
    const data = pm.getPlugin<StatsPlugin>('stats')?.getStats()
    return {
      enabled: true,
      totalPlays: data?.totalPlays ?? 0,
      totalTime: data?.totalTime ?? 0,
      mostPlayed: data?.mostPlayed ? `${data.mostPlayed.song} · ${data.mostPlayed.artist}` : null,
    }
  } catch {
    // 插件系统尚未就绪 / 读取失败：降级为未启用态，UI 显示提示而非报错
    return { enabled: false, totalPlays: 0, totalTime: 0, mostPlayed: null }
  }
}

/** 统计卡（数值 + 标签 + 图标） */
function StatCard({
  icon,
  value,
  label,
  hint,
}: {
  icon: 'Music' | 'FileText' | 'Activity' | 'Flame' | 'Clock' | 'CalendarDays'
  value: string
  label: string
  hint?: string
}) {
  return (
    <div style={{
      padding: '12px 14px',
      background: 'var(--glass-base)',
      border: '1px solid var(--border-subtle)',
      borderRadius: 10,
      display: 'flex',
      flexDirection: 'column',
      gap: 4,
      minWidth: 0,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--text-muted)' }}>
        <Icon name={icon} size="xs" />
        <span style={{ fontSize: 'var(--fs-xs)' }}>{label}</span>
      </div>
      <div className="qy-metric-value" style={{ fontSize: 'var(--fs-2xl)', color: 'var(--text-primary)', lineHeight: 1.2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{value}</div>
      {hint && <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{hint}</div>}
    </div>
  )
}

export function DiaryStatsPanel() {
  const songs = useLibraryStore((s) => s.songs)
  const today = useDiaryStore((s) => s.dailyRecords[todayKey()])

  // 歌曲总数（响应式）
  const songCount = useMemo(() => songs.size, [songs])

  // 歌词候选路径：歌曲集变化时重算（派生值不进 effect，避免 effect 体内同步 setState）
  const lyricPaths = useMemo(
    () => Array.from(songs.values()).map(lyricPathOf).filter((p): p is string => Boolean(p)),
    [songs],
  )

  // 歌词数量：批量 statFiles 探测有效歌词路径存在性（仅异步回调内 setState，合规）
  const [lyricCount, setLyricCount] = useState<number | null>(null)
  useEffect(() => {
    if (lyricPaths.length === 0) return
    let cancelled = false
    // 浏览器模式（无 Electron 桥）：可选链短路，歌词计数降级为「—」
    void window.electronAPI
      ?.statFiles(lyricPaths)
      .then((stats) => {
        if (cancelled) return
        let n = 0
        for (const p of lyricPaths) if (stats.get(p)?.exists === true) n++
        setLyricCount(n)
      })
      .catch(() => {
        if (!cancelled) setLyricCount(null) // 探测不可用：降级为未知，不显示错误数字
      })
    return () => {
      cancelled = true
    }
  }, [lyricPaths])

  // 歌词数显示值：无候选路径直接为 0；有候选但未探测完成时降级为「—」
  const lyricCountText = useMemo(() => {
    if (lyricPaths.length === 0) return '0'
    return lyricCount === null ? '—' : String(lyricCount)
  }, [lyricPaths, lyricCount])

  // 播放统计快照：惰性初始化 + 延迟一帧刷新（插件系统异步加载完成后再读，
  // 与 UnifiedPlayerBar 的 setTimeout(0) 模式一致，避免 effect 体内同步 setState）
  const [playStats, setPlayStats] = useState(readPlayStats)
  useEffect(() => {
    const id = setTimeout(() => setPlayStats(readPlayStats()), 0)
    return () => clearTimeout(id)
  }, [])

  // 今日速览
  const todayCount = today?.playCount ?? 0
  const todaySeconds = today?.totalListenSeconds ?? 0

  return (
    <div className="diary-stats" style={{ display: 'flex', flexDirection: 'column', gap: 12, height: '100%', overflow: 'auto' }}>
      <h3 style={{ fontSize: 'var(--fs-lg)', fontWeight: 600, color: 'var(--text-primary)', margin: '4px 0 0', display: 'flex', alignItems: 'center', gap: 8 }}>
        <Icon name="ChartBar" size="sm" style={{ color: 'var(--accent)' }} /> 数据速览
      </h3>

      {/* 核心计数：歌曲 / 歌词 */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
        <StatCard icon="Music" label="歌曲" value={String(songCount)} />
        <StatCard icon="FileText" label="歌词" value={lyricCountText} hint={lyricCountText !== '—' ? '含同名 .lrc' : undefined} />
      </div>

      {/* 播放统计 */}
      <div>
        <div style={{ fontSize: 'var(--fs-xs)', letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 8 }}>播放统计</div>
        {playStats.enabled ? (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <StatCard icon="Activity" label="累计播放" value={String(playStats.totalPlays)} />
            <StatCard icon="Clock" label="累计收听" value={formatDuration(playStats.totalTime)} />
            {playStats.mostPlayed && (
              <div style={{ gridColumn: '1 / -1' }}>
                <StatCard icon="Flame" label="最热歌曲" value={playStats.mostPlayed} />
              </div>
            )}
          </div>
        ) : (
          <div style={{ padding: '12px 14px', background: 'var(--glass-base)', border: '1px dashed var(--border-subtle)', borderRadius: 10, fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>
            在「设置 → 插件」中启用「播放统计」后可在此查看累计播放数据
          </div>
        )}
      </div>

      {/* 音乐日历 */}
      <div>
        <div style={{ fontSize: 'var(--fs-xs)', letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 8 }}>音乐日历</div>
        <MusicCalendar />
      </div>

      {/* 今日速览 */}
      <div>
        <div style={{ fontSize: 'var(--fs-xs)', letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 8 }}>今日</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <StatCard icon="CalendarDays" label="听歌次数" value={String(todayCount)} />
          <StatCard icon="Clock" label="收听时长" value={formatDuration(todaySeconds)} />
        </div>
      </div>
    </div>
  )
}

export default DiaryStatsPanel
