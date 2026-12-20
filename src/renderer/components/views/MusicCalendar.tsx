/**
 * MusicCalendar - 日记页右侧音乐日历
 *
 * 月视图日历，自动聚合 diaryStore.calendarEvents（听歌 / 日记发布 / 设置修改）
 * 每日 cell 显示事件圆点；点击某日弹出**居中模态弹窗**展示当日记录，
 * 无记录时显示友好提示「播放音乐或发布一条灵感」。
 *
 * 设计：纯数据驱动，独立组件订阅 diaryStore.calendarEvents，
 * 不引入额外 effect，避免重渲染传播到瀑布流。
 */

import { useEffect, useMemo, useState } from 'react'
import { useDiaryStore, todayKey } from '@/stores/diaryStore'
import { Icon } from '@/components/Icon'
import type { CalendarEvent, CalendarEventKind } from '@/types'

// ── 事件类型 → 颜色 ───────────────────────────────────────────────
const KIND_COLORS: Record<CalendarEventKind, { bg: string; text: string; label: string }> = {
  song_play:       { bg: 'rgba(108, 94, 231, 0.18)', text: 'var(--accent)',         label: '🎵' },
  diary_publish:   { bg: 'rgba(46, 214, 154, 0.15)',  text: '#2ed69a',              label: '✍' },
  settings_change: { bg: 'rgba(255, 183, 74, 0.15)',  text: '#ffb74a',              label: '⚙' },
  other:           { bg: 'rgba(148, 163, 184, 0.15)', text: 'var(--text-secondary)', label: '•' },
}

/** 生成本月格子：42 格（6 行 × 7 列），对齐周一起始 */
function buildMonthGrid(year: number, month: number): (string | null)[] {
  const firstDow = new Date(year, month, 1).getDay()
  const leadBlank = firstDow === 0 ? 6 : firstDow - 1
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const cells: (string | null)[] = []
  for (let i = 0; i < leadBlank; i++) cells.push(null)
  for (let d = 1; d <= daysInMonth; d++) {
    const key = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    cells.push(key)
  }
  while (cells.length < 42) cells.push(null)
  return cells
}

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']

// ── 事件条目 ──────────────────────────────────────────────────────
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
      <span style={{ flexShrink: 0, width: 14, textAlign: 'center' }}>{c.label}</span>
      <span style={{ color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
        {event.label}
      </span>
      <span style={{ flexShrink: 0, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
        {hh}:{mm}
      </span>
    </div>
  )
}

// ── 当日详情弹窗 ───────────────────────────────────────────────────
/**
 * DayDetailModal - 点击日历某日时弹出的居中模态
 * - 有记录：倒序事件列表
 * - 无记录：友好提示「播放音乐或发布一条灵感」
 * - ESC / 点击遮罩关闭
 */
function DayDetailModal({ dateKey, events, onClose }: {
  dateKey: string
  events: CalendarEvent[]
  onClose: () => void
}) {
  const [closing, setClosing] = useState(false)

  const requestClose = () => {
    if (closing) return
    setClosing(true)
    setTimeout(onClose, 160)
  }

  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') requestClose() }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [closing])

  const isToday = dateKey === todayKey()
  const dateDisplay = new Date(dateKey).toLocaleDateString('zh-CN', {
    year: 'numeric', month: 'long', day: 'numeric', weekday: 'long',
  })

  return (
    <>
      <style>{`
        @keyframes mc-overlay-in { from { opacity: 0 } to { opacity: 1 } }
        @keyframes mc-panel-in  { from { opacity: 0; transform: translate(-50%, -50%) scale(0.94) }
                                  to   { opacity: 1; transform: translate(-50%, -50%) scale(1) } }
      `}</style>
      {/* 遮罩 */}
      <div
        onClick={requestClose}
        style={{
          position: 'fixed', inset: 0, zIndex: 1500,
          background: 'var(--scrim)',
          backdropFilter: 'blur(4px)', WebkitBackdropFilter: 'blur(4px)',
          opacity: closing ? 0 : 1,
          transition: 'opacity 160ms ease',
          animation: 'mc-overlay-in 180ms ease',
        }}
      />
      {/* 居中面板 */}
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${dateDisplay} 的音乐记录`}
        style={{
          position: 'fixed', top: '50%', left: '50%', zIndex: 1501,
          width: 'min(440px, 92vw)', maxHeight: '70vh',
          transform: 'translate(-50%, -50%)',
          background: 'var(--glass-panel)',
          backdropFilter: 'blur(var(--blur-lg))', WebkitBackdropFilter: 'blur(var(--blur-lg))',
          border: '1px solid var(--border-glass)',
          borderRadius: 14,
          boxShadow: 'var(--shadow-glass-lg)',
          padding: 18,
          overflowY: 'auto',
          opacity: closing ? 0 : 1,
          transition: 'opacity 160ms ease, transform 160ms ease',
          animation: 'mc-panel-in 200ms cubic-bezier(0.22, 1, 0.36, 1)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14 }}>
          <Icon name="CalendarDays" size="sm" style={{ color: 'var(--accent)' }} />
          <span style={{ fontSize: 'var(--fs-lg)', fontWeight: 600, color: 'var(--text-primary)' }}>
            {dateDisplay}
          </span>
          {isToday && (
            <span style={{
              fontSize: 'var(--fs-xs)', color: 'var(--accent)',
              background: 'var(--accent-light)', borderRadius: 4, padding: '1px 6px',
            }}>
              今天
            </span>
          )}
          <button
            onClick={requestClose}
            aria-label="关闭"
            title="关闭（Esc）"
            style={{
              marginLeft: 'auto', background: 'none', border: 'none', cursor: 'pointer',
              color: 'var(--text-muted)', padding: 4, borderRadius: 6, lineHeight: 1, display: 'flex',
            }}
            onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-primary)' }}
            onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-muted)' }}
          >
            <Icon name="X" size="sm" />
          </button>
        </div>

        {/* 记录内容 */}
        {events.length > 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginBottom: 4 }}>
              共 {events.length} 条记录
            </div>
            {/* 倒序：最新在最上 */}
            {[...events].reverse().map((ev, i) => (
              <EventItem key={`${ev.at}-${i}`} event={ev} />
            ))}
          </div>
        ) : (
          /* 无记录：友好提示 */
          <div
            style={{
              display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10,
              padding: '24px 16px',
              border: '1px dashed var(--border-subtle)', borderRadius: 10,
              background: 'var(--glass-base)',
            }}
          >
            <Icon name="Music" size="lg" style={{ opacity: 0.35 }} />
            <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)' }}>
              这天还没有记录
            </span>
            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', textAlign: 'center', lineHeight: 1.6 }}>
              播放喜欢的音乐，或发布一条听歌灵感，<br />
              会自动出现在这里
            </span>
          </div>
        )}
      </div>
    </>
  )
}

// ── 日历主组件 ─────────────────────────────────────────────────────
export function MusicCalendar() {
  const calendarEvents = useDiaryStore((s) => s.calendarEvents)
  const today = todayKey()

  const [viewYear, setViewYear] = useState(() => new Date().getFullYear())
  const [viewMonth, setViewMonth] = useState(() => new Date().getMonth())
  /** 弹窗显示的日期键（null = 弹窗关闭） */
  const [popupDate, setPopupDate] = useState<string | null>(null)

  const grid = useMemo(() => buildMonthGrid(viewYear, viewMonth), [viewYear, viewMonth])

  const monthEvents = useMemo(() => {
    const prefix = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}`
    const map: Record<string, CalendarEvent[]> = {}
    for (const [key, events] of Object.entries(calendarEvents)) {
      if (key.startsWith(prefix)) map[key] = events
    }
    return map
  }, [calendarEvents, viewYear, viewMonth])

  const popupEvents = useMemo(
    () => (popupDate ? (calendarEvents[popupDate] ?? []) : []),
    [calendarEvents, popupDate],
  )

  const monthCount = useMemo(
    () => Object.values(monthEvents).reduce((sum, arr) => sum + arr.length, 0),
    [monthEvents],
  )

  const monthLabel = `${viewYear} 年 ${viewMonth + 1} 月`

  const goPrevMonth = () => {
    if (viewMonth === 0) { setViewMonth(11); setViewYear((y) => y - 1) }
    else setViewMonth((m) => m - 1)
  }
  const goNextMonth = () => {
    if (viewMonth === 11) { setViewMonth(0); setViewYear((y) => y + 1) }
    else setViewMonth((m) => m + 1)
  }
  const goToday = () => {
    const now = new Date()
    setViewYear(now.getFullYear())
    setViewMonth(now.getMonth())
    setPopupDate(todayKey())
  }

  return (
    <>
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          border: '1px solid var(--border-subtle)',
          borderRadius: 10,
          background: 'var(--glass-base)',
          padding: '12px 12px 8px',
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
            aria-label="查看今天的记录"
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
              style={{ textAlign: 'center', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', paddingBottom: 4 }}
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
            const isToday = key === today
            const dotCount = Math.min(events.length, 3)
            const hasEvents = events.length > 0
            return (
              <button
                key={i}
                onClick={() => setPopupDate(key)}
                aria-label={`查看 ${key} 的记录`}
                style={{
                  height: 36,
                  borderRadius: 6,
                  border: isToday ? '1px dashed var(--accent)' : '1px solid transparent',
                  background: hasEvents ? 'var(--glass-base)' : 'transparent',
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 2,
                  padding: 0,
                  transition: 'background var(--transition-fast)',
                }}
                onMouseEnter={(e) => {
                  ;(e.currentTarget as HTMLButtonElement).style.background = 'var(--accent-light)'
                }}
                onMouseLeave={(e) => {
                  ;(e.currentTarget as HTMLButtonElement).style.background = hasEvents ? 'var(--glass-base)' : 'transparent'
                }}
              >
                <span
                  style={{
                    fontSize: 'var(--fs-xs)',
                    color: isToday ? 'var(--text-primary)' : 'var(--text-secondary)',
                    fontWeight: isToday ? 600 : 400,
                    lineHeight: 1,
                  }}
                >
                  {parseInt(key.slice(8))}
                </span>
                {hasEvents ? (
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

        {/* 图例 */}
        <div style={{
          display: 'flex', gap: 10, flexWrap: 'wrap',
          paddingTop: 6, borderTop: '1px solid var(--border-subtle)',
        }}>
          {(Object.entries(KIND_COLORS) as [CalendarEventKind, typeof KIND_COLORS[CalendarEventKind]][])
            .filter(([kind]) => kind !== 'other')
            .map(([kind, c]) => (
              <span
                key={kind}
                style={{ display: 'flex', alignItems: 'center', gap: 3, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}
              >
                <span style={{ width: 5, height: 5, borderRadius: '50%', background: c.text, display: 'block' }} />
                {kind === 'song_play' ? '听歌' : kind === 'diary_publish' ? '发布' : '设置'}
              </span>
            ))}
        </div>
      </div>

      {/* 当日详情弹窗 */}
      {popupDate && (
        <DayDetailModal
          dateKey={popupDate}
          events={popupEvents}
          onClose={() => setPopupDate(null)}
        />
      )}
    </>
  )
}

export default MusicCalendar
