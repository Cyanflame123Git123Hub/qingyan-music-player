/**
 * MusicCalendar - 日记页右侧音乐日历
 *
 * 月视图日历，自动聚合 diaryStore.calendarEvents（含听歌 / 日记发布 / 设置修改）
 * 每日 cell 显示事件数量；点击某日展开当日事件列表。
 * 响应式：窄栏（≤ 280px）时 cell 字号自动缩小，事件列表限高。
 *
 * 设计：纯数据驱动，独立组件订阅 diaryStore.calendarEvents，
 * 不引入额外 effect，避免重渲染传播到瀑布流。
 */

import { useMemo, useState } from 'react'
import { useDiaryStore, todayKey } from '@/stores/diaryStore'
import { Icon } from '@/components/Icon'
import type { CalendarEvent, CalendarEventKind } from '@/types'

// ── 事件类型 → 颜色 ───────────────────────────────────────────────
const KIND_COLORS: Record<CalendarEventKind, { bg: string; text: string; label: string }> = {
  song_play:       { bg: 'rgba(108, 94, 231, 0.18)',  text: 'var(--accent)',        label: '🎵' },
  diary_publish:   { bg: 'rgba(46, 214, 154, 0.15)',   text: '#2ed69a',              label: '✍' },
  settings_change: { bg: 'rgba(255, 183, 74, 0.15)',   text: '#ffb74a',              label: '⚙' },
  other:           { bg: 'rgba(148, 163, 184, 0.15)',  text: 'var(--text-secondary)',label: '•' },
}

/** 生成本月格子：42 格（6 行 × 7 列），对齐周一起始 */
function buildMonthGrid(year: number, month: number): (string | null)[] {
  // 该月 1 号是星期几（0=周日）
  const firstDow = new Date(year, month, 1).getDay()
  // 前导空格（周一=0）
  const leadBlank = firstDow === 0 ? 6 : firstDow - 1
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const cells: (string | null)[] = []
  // 前导
  for (let i = 0; i < leadBlank; i++) cells.push(null)
  for (let d = 1; d <= daysInMonth; d++) {
    const key = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    cells.push(key)
  }
  // 填充到 42 的倍数（实际 6 行 = 42 格）
  while (cells.length < 42) cells.push(null)
  return cells
}

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']

/** 事件列表条目 */
function EventItem({ event }: { event: CalendarEvent }) {
  const c = KIND_COLORS[event.kind] ?? KIND_COLORS.other
  const time = new Date(event.at)
  const hh = String(time.getHours()).padStart(2, '0')
  const mm = String(time.getMinutes()).padStart(2, '0')
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 6,
        padding: '5px 8px',
        borderRadius: 6,
        background: c.bg,
        fontSize: 'var(--fs-xs)',
        color: 'var(--text-secondary)',
        lineHeight: 1.4,
      }}
    >
      <span style={{ flexShrink: 0, fontSize: 'var(--fs-xs)', opacity: 0.9, width: 14, textAlign: 'center' }}>
        {c.label}
      </span>
      <span style={{ color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
        {event.label}
      </span>
      <span style={{ flexShrink: 0, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
        {hh}:{mm}
      </span>
    </div>
  )
}

/**
 * MusicCalendar - 月视图音乐日历
 *
 * props:
 * - 无，直接从 diaryStore 读数据
 */
export function MusicCalendar() {
  const calendarEvents = useDiaryStore((s) => s.calendarEvents)
  const today = todayKey()

  // 当前显示的年月（默认为今天）
  const [viewYear, setViewYear] = useState(() => new Date().getFullYear())
  const [viewMonth, setViewMonth] = useState(() => new Date().getMonth())
  // 选中的日期键（null = 未展开任何日）
  const [selectedDate, setSelectedDate] = useState<string | null>(today)

  const grid = useMemo(
    () => buildMonthGrid(viewYear, viewMonth),
    [viewYear, viewMonth],
  )

  // 当月事件索引：dateKey → events[]
  const monthEvents = useMemo(() => {
    const prefix = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}`
    const map: Record<string, CalendarEvent[]> = {}
    for (const [key, events] of Object.entries(calendarEvents)) {
      if (key.startsWith(prefix)) map[key] = events
    }
    return map
  }, [calendarEvents, viewYear, viewMonth])

  // 该日事件
  const selectedEvents: CalendarEvent[] = useMemo(() => {
    if (!selectedDate) return []
    return calendarEvents[selectedDate] ?? []
  }, [calendarEvents, selectedDate])

  // 当月事件总数（用于头部摘要）
  const monthCount = useMemo(
    () => Object.values(monthEvents).reduce((sum, arr) => sum + arr.length, 0),
    [monthEvents],
  )

  const monthLabel = `${viewYear} 年 ${viewMonth + 1} 月`

  const goPrevMonth = () => {
    setSelectedDate(null)
    if (viewMonth === 0) { setViewMonth(11); setViewYear((y) => y - 1) }
    else setViewMonth((m) => m - 1)
  }
  const goNextMonth = () => {
    setSelectedDate(null)
    if (viewMonth === 11) { setViewMonth(0); setViewYear((y) => y + 1) }
    else setViewMonth((m) => m + 1)
  }
  const goToday = () => {
    const now = new Date()
    setViewYear(now.getFullYear())
    setViewMonth(now.getMonth())
    setSelectedDate(todayKey())
  }

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        border: '1px solid var(--border-subtle)',
        borderRadius: 10,
        background: 'var(--glass-base)',
        padding: '12px 12px 8px',
        maxHeight: 420,
        overflow: 'hidden',
      }}
    >
      {/* 头部：月份导航 + 摘要 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <button
          onClick={goPrevMonth}
          aria-label="上月"
          style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', padding: 2, display: 'flex' }}
        >
          <Icon name="ChevronLeft" size="sm" />
        </button>
        <div style={{ flex: 1, textAlign: 'center' }}>
          <div style={{ fontSize: 'var(--fs-sm)', fontWeight: 600, color: 'var(--text-primary)' }}>
            {monthLabel}
          </div>
          {monthCount > 0 && (
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
              {monthCount} 条记录
            </div>
          )}
        </div>
        <button
          onClick={goToday}
          aria-label="回到今天"
          style={{
            background: 'none', border: '1px solid var(--border-subtle)', borderRadius: 4,
            cursor: 'pointer', color: 'var(--text-muted)', fontSize: 'var(--fs-xs)', padding: '2px 6px',
          }}
        >
          今天
        </button>
        <button
          onClick={goNextMonth}
          aria-label="下月"
          style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', padding: 2, display: 'flex' }}
        >
          <Icon name="ChevronRight" size="sm" />
        </button>
      </div>

      {/* 周头部 */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 2 }}>
        {WEEKDAYS.map((d) => (
          <div
            key={d}
            style={{
              textAlign: 'center', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)',
              paddingBottom: 4,
            }}
          >
            {d}
          </div>
        ))}
      </div>

      {/* 日期格子 */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 2, flexShrink: 0 }}>
        {grid.map((key, i) => {
          if (!key) return <div key={i} style={{ height: 36 }} />
          const events = monthEvents[key] ?? []
          const isSelected = selectedDate === key
          const isToday = key === today
          const dotCount = Math.min(events.length, 3)
          return (
            <button
              key={i}
              onClick={() => setSelectedDate(isSelected ? null : key)}
              aria-label={`选择 ${key}`}
              aria-pressed={isSelected}
              style={{
                height: 36,
                borderRadius: 6,
                border: isSelected
                  ? '1px solid var(--accent)'
                  : isToday
                    ? '1px dashed var(--accent)'
                    : '1px solid transparent',
                background: isSelected
                  ? 'var(--accent-light)'
                  : isToday
                    ? 'var(--glass-base)'
                    : 'transparent',
                cursor: 'pointer',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 2,
                padding: 0,
                transition: 'background var(--transition-fast), border var(--transition-fast)',
              }}
            >
              <span
                style={{
                  fontSize: 'var(--fs-xs)',
                  color: isSelected ? 'var(--accent)' : isToday ? 'var(--text-primary)' : 'var(--text-secondary)',
                  fontWeight: isSelected ? 600 : 400,
                  lineHeight: 1,
                }}
              >
                {parseInt(key.slice(8))}
              </span>
              {/* 事件圆点（最多 3 个，超出显示数字） */}
              {events.length > 0 ? (
                dotCount < events.length ? (
                  <span style={{ fontSize: 'calc(var(--fs-xs) * 0.8)', color: 'var(--accent)', lineHeight: 1 }}>
                    {events.length}
                  </span>
                ) : (
                  <div style={{ display: 'flex', gap: 2, flexWrap: 'wrap', justifyContent: 'center' }}>
                    {Array.from({ length: dotCount }).map((_, idx) => (
                      <span
                        key={idx}
                        style={{
                          width: 4, height: 4, borderRadius: '50%',
                          background: KIND_COLORS[events[idx]?.kind ?? 'other'].text,
                          display: 'block',
                        }}
                      />
                    ))}
                  </div>
                )
              ) : null}
            </button>
          )
        })}
      </div>

      {/* 当日事件列表 */}
      {selectedDate && selectedEvents.length > 0 && (
        <div
          style={{
            borderTop: '1px solid var(--border-subtle)',
            marginTop: 6,
            paddingTop: 6,
            display: 'flex',
            flexDirection: 'column',
            gap: 3,
            maxHeight: 180,
            overflowY: 'auto',
          }}
        >
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginBottom: 2 }}>
            {selectedDate} · {selectedEvents.length} 条
          </div>
          {/* 倒序展示（最新的在最上面） */}
          {[...selectedEvents].reverse().map((ev, i) => (
            <EventItem key={`${ev.at}-${i}`} event={ev} />
          ))}
        </div>
      )}

      {selectedDate && selectedEvents.length === 0 && (
        <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', paddingTop: 6, textAlign: 'center' }}>
          当日暂无记录
        </div>
      )}
    </div>
  )
}

export default MusicCalendar
