/**
 * MusicCalendar - 日记页右侧音乐日历（听歌热力图 + 当日回顾）
 *
 * 月视图日历：
 * - 每日格子按当日收听时长呈现 4 档热力底色（见 diaryReview.getListenHeatLevel）；
 * - 事件圆点保留：听歌已由热力底色表达，热力格上仅叠加日记发布 / 设置修改等其他事件标记；
 * - 点击某日弹出**居中模态弹窗**展示当日回顾：收听时长与曲目（可播放）、当日日记（可打开详情）、
 *   完整事件动态；无记录时显示友好提示「播放音乐或发布一条灵感」。
 *
 * 设计：纯数据驱动，独立组件订阅 diaryStore，不引入额外 effect，避免重渲染传播到瀑布流。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { useDiaryStore, todayKey } from '@/stores/diaryStore'
import { useEscapeClose } from '@/hooks/useEscapeClose'
import { Icon } from '@/components/Icon'
import { formatDuration } from '@/utils/helpers'
import { resolveCoverUrl } from '@/utils/coverUrl'
import { playDiarySong } from '@/utils/diaryPlay'
import {
  LISTEN_HEAT_BG,
  getListenHeatLevel,
  selectPostsByDate,
  sortDiarySongs,
} from '@/utils/diaryReview'
import type {
  CalendarEvent,
  CalendarEventKind,
  DailyDiaryEntry,
  DiaryPost,
} from '@/types'

// ── 事件类型 → 颜色 ───────────────────────────────────────────────
const KIND_COLORS: Record<CalendarEventKind, { bg: string; text: string; label: string }> = {
  song_play:       { bg: 'rgba(108, 94, 231, 0.18)', text: 'var(--accent)',         label: '🎵' },
  diary_publish:   { bg: 'rgba(46, 214, 154, 0.15)',  text: '#2ed69a',              label: '✍' },
  settings_change: { bg: 'rgba(255, 183, 74, 0.15)',  text: '#ffb74a',              label: '⚙' },
  other:           { bg: 'rgba(148, 163, 184, 0.15)', text: 'var(--text-secondary)', label: '•' },
}

/** 热力图例等级（1–4 递增；0 级无收听不参与图例，与格子透明底色一致） */
const HEAT_LEVELS = [1, 2, 3, 4] as const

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

// ── 当日详情弹窗（回顾入口） ───────────────────────────────────────
/**
 * DayDetailModal - 点击日历某日时弹出的居中模态
 * - 当日收听：时长 / 次数 / 曲目列表（可播放）
 * - 当日日记：标题与心情，点击打开日记详情
 * - 当日动态：倒序事件列表
 * - 无记录：友好提示「播放音乐或发布一条灵感」
 * - ESC / 点击遮罩关闭
 */
function DayDetailModal({ dateKey, events, dailyEntry, dayPosts, onClose, onOpenPost }: {
  dateKey: string
  events: CalendarEvent[]
  dailyEntry?: DailyDiaryEntry
  dayPosts: DiaryPost[]
  onClose: () => void
  onOpenPost?: (post: DiaryPost) => void
}) {
  const [closing, setClosing] = useState(false)
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const closingRef = useRef(false)

  // 卸载时清理关闭动画定时器，避免晚到回调操作已卸载组件或误开日记详情
  useEffect(() => () => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }, [])

  /** 播放 160ms 关闭动画后执行收尾；用 ref 防重入并记录定时器以便卸载清理 */
  const scheduleAfterClose = (after?: () => void) => {
    if (closingRef.current) return
    closingRef.current = true
    setClosing(true)
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null
      onClose()
      after?.()
    }, 160)
  }

  const requestClose = () => scheduleAfterClose()

  useEscapeClose(requestClose)

  const today = todayKey()
  const isToday = dateKey === today
  // 按本地时区构造日期：'2026-12-20' 走 new Date(string) 会按 UTC 解析，
  // 在 UTC 以西的时区会显示成前一天，故拆成数字再构造。
  const [yearNum, monthNum, dayNum] = dateKey.split('-').map(Number)
  const dateDisplay = new Date(yearNum, monthNum - 1, dayNum).toLocaleDateString('zh-CN', {
    year: 'numeric', month: 'long', day: 'numeric', weekday: 'long',
  })

  const daySongs = useMemo(() => sortDiarySongs(dailyEntry?.songs ?? []), [dailyEntry])
  const listenSeconds = dailyEntry?.totalListenSeconds ?? 0
  const playCount = dailyEntry?.playCount ?? 0
  const hasListen = listenSeconds > 0 || playCount > 0 || daySongs.length > 0
  const hasAny = events.length > 0 || dayPosts.length > 0 || hasListen

  /**
   * 打开日记详情：先让日历弹窗关闭动画播完再打开日记详情，
   * 避免两个模态在 160ms 内同时监听 Esc（一次按键关掉两个弹窗）。
   */
  const openPost = (post: DiaryPost) => {
    if (!onOpenPost) return
    scheduleAfterClose(() => onOpenPost(post))
  }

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
          background: 'var(--modal-scrim)',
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
          width: 'min(480px, 92vw)', maxHeight: '76vh',
          transform: 'translate(-50%, -50%)',
          background: 'var(--modal-surface)',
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
        {hasAny ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {/* 当日收听 */}
            {hasListen && (
              <section className="mc-day-section" aria-label="当日收听">
                <div className="mc-day-section-title">
                  <Icon name="Headphones" size="xs" /> 当日收听
                </div>
                <div className="mc-day-listen-stats">
                  <span>{formatDuration(listenSeconds)}</span>
                  <span aria-hidden="true">·</span>
                  <span>{playCount} 次</span>
                  {daySongs.length > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{daySongs.length} 首</span>
                    </>
                  )}
                </div>
                {daySongs.length > 0 && (
                  <div className="mc-day-songs">
                    {daySongs.slice(0, 8).map((song) => {
                      const cover = resolveCoverUrl(song.cover)
                      return (
                        <div key={song.path} className="mc-day-song">
                          {cover ? (
                            <img src={cover} alt="" className="mc-day-song-cover" />
                          ) : (
                            <span className="mc-day-song-cover mc-day-song-cover--empty">
                              <Icon name="Music" size="xs" />
                            </span>
                          )}
                          <span className="mc-day-song-text" title={`${song.title} · ${song.artist}`}>
                            {song.title} · {song.artist}
                          </span>
                          <button
                            type="button"
                            className="mc-day-song-play"
                            onClick={() => playDiarySong(song)}
                            aria-label={`播放 ${song.title}`}
                            title="播放"
                          >
                            <Icon name="Play" size="xs" />
                          </button>
                        </div>
                      )
                    })}
                    {daySongs.length > 8 && (
                      <div className="mc-day-more">… 另有 {daySongs.length - 8} 首</div>
                    )}
                  </div>
                )}
              </section>
            )}

            {/* 当日日记 */}
            {dayPosts.length > 0 && (
              <section className="mc-day-section" aria-label="当日日记">
                <div className="mc-day-section-title">
                  <Icon name="NotebookPen" size="xs" /> 当日日记（{dayPosts.length}）
                </div>
                <div className="mc-day-posts">
                  {dayPosts.map((post) => (
                    <button
                      key={post.id}
                      type="button"
                      className="mc-day-post"
                      onClick={() => openPost(post)}
                      disabled={!onOpenPost}
                      title={onOpenPost ? '查看日记详情' : undefined}
                      aria-label={`查看日记：${post.title || '灵感'}`}
                    >
                      <span className="mc-day-post-title">{post.title || '灵感'}</span>
                      {post.mood && <span className="mc-day-post-mood">{post.mood}</span>}
                      {onOpenPost && (
                        <Icon name="ChevronRight" size="xs" style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                      )}
                    </button>
                  ))}
                </div>
              </section>
            )}

            {/* 当日动态 */}
            {events.length > 0 && (
              <section className="mc-day-section" aria-label="当日动态">
                <div className="mc-day-section-title">
                  <Icon name="Activity" size="xs" /> 当日动态（{events.length}）
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {/* 倒序：最新在最上 */}
                  {[...events].reverse().map((ev, i) => (
                    <EventItem key={`${ev.at}-${i}`} event={ev} />
                  ))}
                </div>
              </section>
            )}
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
export function MusicCalendar({ onOpenPost }: { onOpenPost?: (post: DiaryPost) => void }) {
  const calendarEvents = useDiaryStore((s) => s.calendarEvents)
  const dailyRecords = useDiaryStore((s) => s.dailyRecords)
  const posts = useDiaryStore((s) => s.posts)
  const today = todayKey()

  const [viewYear, setViewYear] = useState(() => new Date().getFullYear())
  const [viewMonth, setViewMonth] = useState(() => new Date().getMonth())
  /** 弹窗显示的日期键（null = 弹窗关闭） */
  const [popupDate, setPopupDate] = useState<string | null>(null)

  const grid = useMemo(() => buildMonthGrid(viewYear, viewMonth), [viewYear, viewMonth])

  const monthPrefix = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}`

  const monthEvents = useMemo(() => {
    const map: Record<string, CalendarEvent[]> = {}
    for (const [key, events] of Object.entries(calendarEvents)) {
      if (key.startsWith(monthPrefix)) map[key] = events
    }
    return map
  }, [calendarEvents, monthPrefix])

  /** 本月有收听记录的天数（热力 > 0） */
  const monthListenDays = useMemo(() => {
    let days = 0
    for (const [key, entry] of Object.entries(dailyRecords)) {
      if (key.startsWith(monthPrefix) && getListenHeatLevel(entry) > 0) days++
    }
    return days
  }, [dailyRecords, monthPrefix])

  const popupEvents = useMemo(
    () => (popupDate ? (calendarEvents[popupDate] ?? []) : []),
    [calendarEvents, popupDate],
  )
  const popupEntry = popupDate ? dailyRecords[popupDate] : undefined
  const popupPosts = useMemo(
    () => (popupDate ? selectPostsByDate(posts, popupDate) : []),
    [posts, popupDate],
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
            {(monthCount > 0 || monthListenDays > 0) && (
              <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
                {monthCount} 条记录
                {monthListenDays > 0 ? ` · ${monthListenDays} 天收听` : ''}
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

        {/* 日期格子（热力底色 = 当日收听强度） */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 2, flexShrink: 0 }}>
          {grid.map((key, i) => {
            if (!key) return <div key={i} style={{ height: 36 }} />
            const events = monthEvents[key] ?? []
            const entry = dailyRecords[key]
            const heatLevel = getListenHeatLevel(entry)
            const isToday = key === today
            const hasEvents = events.length > 0
            const baseBg = heatLevel > 0
              ? LISTEN_HEAT_BG[heatLevel]
              : hasEvents ? 'var(--glass-base)' : 'transparent'
            // 听歌已由热力底色表达，热力格上只叠加日记发布 / 设置修改等其他事件标记
            const markerEvents = heatLevel > 0
              ? events.filter((e) => e.kind !== 'song_play')
              : events
            const tooltipParts = [key]
            if (entry && heatLevel > 0) {
              tooltipParts.push(`收听 ${formatDuration(entry.totalListenSeconds)} · ${entry.playCount} 次`)
            }
            if (hasEvents) tooltipParts.push(`${events.length} 条记录`)
            // 文字统一用 --text-primary：热力底色是半透明 accent 混合，白字在浅色主题下对比不足
            const dayTextColor = isToday || heatLevel > 0 ? 'var(--text-primary)' : 'var(--text-secondary)'
            return (
              <button
                key={i}
                type="button"
                className="mc-day"
                data-heat={heatLevel}
                onClick={() => setPopupDate(key)}
                aria-label={`查看 ${key} 的记录`}
                title={tooltipParts.join(' · ')}
                style={{
                  height: 36,
                  borderRadius: 6,
                  border: isToday ? '1px dashed var(--accent)' : '1px solid transparent',
                  background: baseBg,
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 2,
                  padding: 0,
                }}
              >
                <span
                  style={{
                    fontSize: 'var(--fs-xs)',
                    color: dayTextColor,
                    fontWeight: isToday ? 600 : 400,
                    lineHeight: 1,
                  }}
                >
                  {parseInt(key.slice(8), 10)}
                </span>
                {markerEvents.length > 0 ? (
                  markerEvents.length > 3 ? (
                    <span style={{
                      fontSize: 'calc(var(--fs-xs) * 0.8)',
                      color: heatLevel >= 3 ? 'var(--text-primary)' : 'var(--accent)',
                      lineHeight: 1,
                    }}>
                      {markerEvents.length}
                    </span>
                  ) : (
                    <div style={{ display: 'flex', gap: 2, flexWrap: 'wrap', justifyContent: 'center' }}>
                      {markerEvents.slice(0, 3).map((ev, idx) => (
                        <span
                          key={idx}
                          style={{
                            width: 4, height: 4, borderRadius: '50%',
                            background: (KIND_COLORS[ev.kind] ?? KIND_COLORS.other).text,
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

        {/* 图例：收听热力 + 事件类型 */}
        <div className="mc-legend">
          <div className="mc-heat-legend" aria-label="收听热力等级图例">
            <span>收听热力</span>
            <span>少</span>
            {HEAT_LEVELS.map((level) => (
              <span
                key={level}
                className="mc-heat-swatch"
                style={{ background: LISTEN_HEAT_BG[level] }}
              />
            ))}
            <span>多</span>
          </div>
          <div className="mc-kind-legend">
            {(Object.entries(KIND_COLORS) as [CalendarEventKind, typeof KIND_COLORS[CalendarEventKind]][])
              // 听歌已由热力底色表达（热力格不绘制 song_play 圆点），图例只列出会叠加的标记；
              // 包含 other 与格子实际绘制保持一致
              .filter(([kind]) => kind !== 'song_play')
              .map(([kind, c]) => (
                <span
                  key={kind}
                  style={{ display: 'flex', alignItems: 'center', gap: 3, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}
                >
                  <span style={{ width: 5, height: 5, borderRadius: '50%', background: c.text, display: 'block' }} />
                  {kind === 'diary_publish' ? '发布' : kind === 'settings_change' ? '设置' : '其他'}
                </span>
              ))}
          </div>
        </div>
      </div>

      {/* 当日详情弹窗 */}
      {popupDate && (
        <DayDetailModal
          dateKey={popupDate}
          events={popupEvents}
          dailyEntry={popupEntry}
          dayPosts={popupPosts}
          onClose={() => setPopupDate(null)}
          onOpenPost={onOpenPost}
        />
      )}
    </>
  )
}

export default MusicCalendar
