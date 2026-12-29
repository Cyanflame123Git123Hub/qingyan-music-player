/**
 * DiaryStatsPanel - 日记页右侧统计面板
 *
 * T1/T2 调整：歌曲相关统计（歌曲数 / 歌词数 / 累计播放 / 累计收听 / 最热歌曲）
 * 已迁移到播放页（PlayerView 的速览卡），此处仅保留：
 * - 今日收听：当日听歌次数与收听时长（diaryStore 自动累积）
 * - 音乐日历（MusicCalendar）
 *
 * 独立组件订阅 diaryStore，避免把大列表的重渲染传播到日记瀑布流。
 */

import { useDiaryStore, todayKey } from '@/stores/diaryStore'
import { MusicCalendar } from './MusicCalendar'
import { formatDuration } from '@/utils/helpers'
import { Icon } from '@/components/Icon'
import type { DiaryPost } from '@/types'

/** 统计卡（数值 + 标签 + 图标） */
function StatCard({
  icon,
  value,
  label,
}: {
  icon: 'CalendarDays' | 'Clock'
  value: string
  label: string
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
    </div>
  )
}

export function DiaryStatsPanel({ onOpenPost }: { onOpenPost?: (post: DiaryPost) => void }) {
  const today = useDiaryStore((s) => s.dailyRecords[todayKey()])

  // 今日速览
  const todayCount = today?.playCount ?? 0
  const todaySeconds = today?.totalListenSeconds ?? 0

  return (
    <div className="diary-stats" style={{ display: 'flex', flexDirection: 'column', gap: 12, height: '100%', overflow: 'auto' }}>
      <h3 style={{ fontSize: 'var(--fs-lg)', fontWeight: 600, color: 'var(--text-primary)', margin: '4px 0 0', display: 'flex', alignItems: 'center', gap: 8 }}>
        <Icon name="ChartBar" size="sm" style={{ color: 'var(--accent)' }} /> 数据速览
      </h3>

      {/* 今日速览（T1：歌曲相关统计已迁移到播放页） */}
      <div>
        <div style={{ fontSize: 'var(--fs-xs)', letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 8 }}>今日收听</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <StatCard icon="CalendarDays" label="听歌次数" value={String(todayCount)} />
          <StatCard icon="Clock" label="收听时长" value={formatDuration(todaySeconds)} />
        </div>
      </div>

      {/* 音乐日历 */}
      <div>
        <div style={{ fontSize: 'var(--fs-xs)', letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 8 }}>音乐日历</div>
        <MusicCalendar onOpenPost={onOpenPost} />
      </div>
    </div>
  )
}

export default DiaryStatsPanel
