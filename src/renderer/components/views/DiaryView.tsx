/**
 * DiaryView - 日记首页（左侧瀑布流 + 右侧统计）
 *
 * 布局（对应需求）：
 *  [左侧 瀑布流]  每日听歌记录（自动累积）+ 手动发布的日记灵感，混排按时间倒序
 *  [右侧]        歌曲数量 / 歌词数量 / 播放统计（DiaryStatsPanel）
 *
 * 瀑布流用 CSS 多列（column-count）实现 masonry 效果，卡片 break-inside: avoid
 * 避免跨列断裂；窄屏（≤ --bp-md）退化为单列 + 统计面板置顶。
 *
 * 数据来源：
 * - diaryStore.dailyRecords：每日自动听歌记录（useDiaryAutoLog 累积）
 * - diaryStore.posts：手动发布的灵感
 * - 统计：DiaryStatsPanel 独立订阅
 */

import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { useDiaryStore, todayKey } from '@/stores/diaryStore'
import { formatDuration } from '@/utils/helpers'
import { Icon } from '@/components/Icon'
import { DiaryStatsPanel } from './DiaryStatsPanel'
import type { DiaryPost, DailyDiaryEntry } from '@/types'

/** 心情预设（可选标签，非必填） */
const MOODS = ['开心', '平静', '怀旧', '感动', '专注', '疲惫'] as const

interface CardShellProps {
  children: ReactNode
  accent?: boolean
}
/** 瀑布流卡片外壳（玻璃态 + break-inside 防断裂） */
function CardShell({ children, accent = false }: CardShellProps) {
  return (
    <div
      style={{
        breakInside: 'avoid',
        marginBottom: 14,
        padding: '14px 16px',
        background: accent ? 'var(--accent-light)' : 'var(--glass-base)',
        border: accent ? '1px solid var(--accent)' : '1px solid var(--border-subtle)',
        borderRadius: 12,
        boxShadow: 'var(--shadow-glass-sm)',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
      }}
    >
      {children}
    </div>
  )
}

/** 每日听歌记录卡 */
function DailyCard({ entry }: { entry: DailyDiaryEntry }) {
  const isToday = entry.date === todayKey()
  const topSongs = entry.songs.slice(0, 3)
  return (
    <CardShell accent={isToday}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Icon name="CalendarDays" size="sm" style={{ color: isToday ? 'var(--accent)' : 'var(--text-muted)' }} />
        <span style={{ fontSize: 'var(--fs-md)', fontWeight: 600, color: 'var(--text-primary)' }}>
          {isToday ? '今天' : entry.date}
        </span>
        {isToday && (
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)', background: 'var(--glass-base)', borderRadius: 4, padding: '1px 6px' }}>
            进行中
          </span>
        )}
      </div>

      <div style={{ display: 'flex', gap: 14, fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)' }}>
        <span>🎵 {entry.playCount} 次</span>
        <span>⏱ {formatDuration(entry.totalListenSeconds)}</span>
      </div>

      {topSongs.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>今日在听</span>
          {topSongs.map((s) => (
            <div key={s.path} style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {s.title} · {s.artist}
            </div>
          ))}
          {entry.songs.length > 3 && (
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>… 及另外 {entry.songs.length - 3} 首</div>
          )}
        </div>
      )}
    </CardShell>
  )
}

/** 手动日记灵感卡 */
function PostCard({ post, onDelete }: { post: DiaryPost; onDelete: (id: string) => void }) {
  const [confirming, setConfirming] = useState(false)
  return (
    <CardShell>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Icon name="PenLine" size="sm" style={{ color: 'var(--accent)' }} />
        <span style={{ fontSize: 'var(--fs-md)', fontWeight: 600, color: 'var(--text-primary)' }}>灵感</span>
        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{post.date}</span>
        {post.mood && (
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)', border: '1px solid var(--accent)', borderRadius: 4, padding: '0 6px' }}>
            {post.mood}
          </span>
        )}
      </div>
      <p style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', whiteSpace: 'pre-wrap', margin: 0, lineHeight: 1.6 }}>
        {post.content}
      </p>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 4 }}>
        {confirming ? (
          <button
            onClick={() => onDelete(post.id)}
            style={{ fontSize: 'var(--fs-xs)', color: 'var(--danger)', background: 'none', border: 'none', cursor: 'pointer' }}
          >
            确认删除？
          </button>
        ) : (
          <button
            onClick={() => setConfirming(true)}
            onBlur={() => setConfirming(false)}
            style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', background: 'none', border: 'none', cursor: 'pointer' }}
            aria-label="删除这条灵感"
          >
            删除
          </button>
        )}
      </div>
    </CardShell>
  )
}

/** 发布灵感编辑器 */
function PostComposer() {
  const publishPost = useDiaryStore((s) => s.publishPost)
  const [content, setContent] = useState('')
  const [mood, setMood] = useState<string | null>(null)

  const canPublish = content.trim().length > 0

  const handlePublish = () => {
    if (!canPublish) return
    publishPost(content, mood ?? undefined)
    setContent('')
    setMood(null)
  }

  return (
    <div
      style={{
        padding: '14px 16px',
        background: 'var(--glass-base)',
        border: '1px solid var(--border-subtle)',
        borderRadius: 12,
        boxShadow: 'var(--shadow-glass-sm)',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        marginBottom: 14,
      }}
    >
      <div style={{ fontSize: 'var(--fs-md)', fontWeight: 600, color: 'var(--text-primary)' }}>写点什么…</div>
      <textarea
        value={content}
        onChange={(e) => setContent(e.target.value)}
        placeholder="记录此刻的听歌灵感、心情或想法…"
        aria-label="日记灵感内容"
        rows={3}
        style={{
          resize: 'vertical',
          minHeight: 64,
          background: 'var(--bg-input, var(--glass-subtle))',
          border: '1px solid var(--border-subtle)',
          borderRadius: 8,
          padding: 10,
          color: 'var(--text-primary)',
          fontSize: 'var(--fs-sm)',
          lineHeight: 1.6,
          outline: 'none',
        }}
      />
      {/* 心情标签（可选） */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {MOODS.map((m) => {
          const active = mood === m
          return (
            <button
              key={m}
              onClick={() => setMood(active ? null : m)}
              aria-pressed={active}
              style={{
                fontSize: 'var(--fs-xs)',
                padding: '3px 10px',
                borderRadius: 12,
                border: active ? '1px solid var(--accent)' : '1px solid var(--border-subtle)',
                background: active ? 'var(--accent-light)' : 'transparent',
                color: active ? 'var(--accent)' : 'var(--text-secondary)',
                cursor: 'pointer',
              }}
            >
              {m}
            </button>
          )
        })}
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <button
          onClick={handlePublish}
          disabled={!canPublish}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '7px 16px',
            borderRadius: 8,
            border: 'none',
            background: canPublish ? 'var(--accent)' : 'var(--glass-subtle)',
            color: canPublish ? 'var(--text-on-accent)' : 'var(--text-muted)',
            cursor: canPublish ? 'pointer' : 'not-allowed',
            fontSize: 'var(--fs-sm)',
            fontWeight: 600,
            opacity: canPublish ? 1 : 0.7,
          }}
        >
          <Icon name="Send" size="xs" /> 发布
        </button>
      </div>
    </div>
  )
}

export function DiaryView() {
  const dailyRecords = useDiaryStore((s) => s.dailyRecords)
  const posts = useDiaryStore((s) => s.posts)
  const deletePost = useDiaryStore((s) => s.deletePost)

  // 瀑布流数据源：每日记录 + 手动灵感，统一按日期/时间倒序混排
  const cards = useMemo(() => {
    const dailyCards = Object.values(dailyRecords).map((entry) => ({
      key: `day-${entry.date}`,
      sortKey: entry.date,
      node: <DailyCard entry={entry} />,
    }))
    const postCards = posts.map((post) => ({
      key: `post-${post.id}`,
      sortKey: post.date,
      sortTs: post.createdAt,
      node: <PostCard post={post} onDelete={deletePost} />,
    }))
    const all = [...dailyCards, ...postCards]
    // 按日期倒序；同日按 createdAt（灵感在后），每日卡无 createdAt 视为 0
    all.sort((a, b) => {
      if (a.sortKey !== b.sortKey) return a.sortKey < b.sortKey ? 1 : -1
      const at = (a as { sortTs?: number }).sortTs ?? 0
      const bt = (b as { sortTs?: number }).sortTs ?? 0
      return bt - at
    })
    return all
  }, [dailyRecords, posts, deletePost])

  return (
    <div
      className="diary-view"
      style={{
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 2fr) minmax(260px, 1fr)',
        gap: 18,
        height: '100%',
        minHeight: 0,
      }}
    >
      {/* 左侧：发布灵感 + 瀑布流 */}
      <div style={{ overflow: 'auto', minHeight: 0, paddingRight: 4 }}>
        <h2 style={{ fontSize: 'var(--fs-xl)', fontWeight: 700, color: 'var(--text-primary)', margin: '0 0 14px', display: 'flex', alignItems: 'center', gap: 10 }}>
          <Icon name="NotebookPen" size="md" style={{ color: 'var(--accent)' }} />
          听歌日记
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', fontWeight: 400 }}>每日记录 · 灵感随写</span>
        </h2>

        <PostComposer />

        {/* 瀑布流：CSS 多列 masonry */}
        {cards.length === 0 ? (
          <div style={{ padding: '40px 16px', textAlign: 'center', color: 'var(--text-muted)' }}>
            <Icon name="Music" size="xl" style={{ opacity: 0.4 }} />
            <p style={{ marginTop: 12 }}>今天还没有听歌记录</p>
            <p style={{ fontSize: 'var(--fs-sm)', marginTop: 4 }}>播放音乐后会自动记录，也可以写下一条灵感</p>
          </div>
        ) : (
          <div className="diary-masonry" style={{ columnCount: 2, columnGap: 14 }}>
            {cards.map((c) => (
              <div key={c.key}>{c.node}</div>
            ))}
          </div>
        )}
      </div>

      {/* 右侧：统计面板 */}
      <div style={{ overflow: 'auto', minHeight: 0, borderLeft: '1px solid var(--border-subtle)', paddingLeft: 14 }}>
        <DiaryStatsPanel />
      </div>
    </div>
  )
}

export default DiaryView
