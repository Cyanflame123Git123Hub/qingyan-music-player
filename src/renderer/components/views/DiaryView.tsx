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

import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { useDiaryStore, todayKey } from '@/stores/diaryStore'
import { useAudioStore } from '@/stores/audioStore'
import { useLibraryStore } from '@/stores/libraryStore'
import { formatDuration } from '@/utils/helpers'
import { Icon } from '@/components/Icon'
import { useEscapeClose } from '@/hooks/useEscapeClose'
import { DiaryStatsPanel } from './DiaryStatsPanel'
import { DiaryEntryEditor } from './DiaryEntryEditor'
import { DiaryDetailModal } from './DiaryDetailModal'
import { resolveCoverUrl } from '@/utils/coverUrl'
import { playDiarySong } from '@/utils/diaryPlay'
import { DIARY_MOODS } from '@/utils/diaryEntry'
import {
  ALL_REVIEW_FILTER,
  collectMoodStats,
  collectTrackStats,
  filterDailyEntries,
  filterDiaryPosts,
  sortDiarySongs,
  type DiaryReviewFilter,
} from '@/utils/diaryReview'
import type { DiaryPost, DailyDiaryEntry } from '@/types'

/** 心情预设（可选标签，非必填） */
const MOODS = DIARY_MOODS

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
  // 实时听歌态：播放中才显示「正在听」，暂停/停止后不残留该状态
  const isPlaying = useAudioStore((s) => s.isPlaying)
  const playingPath = useAudioStore((s) => s.currentSong?.path ?? null)
  // 实时查询曲库：歌曲编辑艺术家名/锁定目录后，日记里的旧 artist 会被新值覆盖
  const songsMap = useLibraryStore((s) => s.songs)
  const topSongs = sortDiarySongs(entry.songs)
    .slice(0, 3)
    .map((s) => {
      // 从曲库 Map 实时查询 artist，避免日记历史记录里的旧值/空值
      const freshSong = [...songsMap.values()].find((x) => x.path === s.path)
      return freshSong ? { ...s, artist: freshSong.artist || s.artist } : s
    })
  const listening = isToday && isPlaying
  return (
    <CardShell accent={isToday}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Icon name="CalendarDays" size="sm" style={{ color: isToday ? 'var(--accent)' : 'var(--text-muted)' }} />
        <span style={{ fontSize: 'var(--fs-md)', fontWeight: 600, color: 'var(--text-primary)' }}>
          {isToday ? '今天' : entry.date}
        </span>
        {listening && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 'var(--fs-xs)', color: 'var(--accent)', background: 'var(--accent-light)', border: '1px solid var(--border-accent)', borderRadius: 4, padding: '1px 6px' }}>
            <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--accent)', display: 'inline-block' }} />
            正在听
          </span>
        )}
      </div>

      <div style={{ display: 'flex', gap: 14, fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)' }}>
        <span>🎵 {entry.playCount} 次</span>
        <span>⏱ {formatDuration(entry.totalListenSeconds)}</span>
      </div>

      {topSongs.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{listening ? '正在听' : '今日在听'}</span>
          {topSongs.map((s) => {
            const active = listening && s.path === playingPath
            return (
              <div key={s.path} style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 'var(--fs-xs)', color: active ? 'var(--accent)' : 'var(--text-secondary)', fontWeight: active ? 600 : 400, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {active && <Icon name="AudioLines" size="xs" style={{ flexShrink: 0 }} />}
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.title} · {s.artist}</span>
              </div>
            )
          })}
          {entry.songs.length > 3 && (
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>… 及另外 {entry.songs.length - 3} 首</div>
          )}
        </div>
      )}
    </CardShell>
  )
}

/** 手动听歌日记卡（含旧版纯文字灵感） */
function PostCard({ post, onDelete, onOpen, onEdit, onMoodClick }: {
  post: DiaryPost
  onDelete: (id: string) => void
  onOpen: (post: DiaryPost) => void
  onEdit: (post: DiaryPost) => void
  /** 点击心情标签 → 按该心情回顾 */
  onMoodClick?: (mood: string) => void
}) {
  const [confirming, setConfirming] = useState(false)
  const images = post.images ?? []
  const songs = post.songs ?? []
  const title = post.title || '灵感'
  const cardAction: React.CSSProperties = {
    fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', background: 'none', border: 'none', cursor: 'pointer', padding: 0,
  }

  return (
    <CardShell>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Icon name="PenLine" size="sm" style={{ color: 'var(--accent)' }} />
        <button
          onClick={() => onOpen(post)}
          style={{
            fontSize: 'var(--fs-md)', fontWeight: 600, color: 'var(--text-primary)',
            background: 'none', border: 'none', padding: 0, cursor: 'pointer',
            textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
          }}
          title="查看日记详情"
        >
          {title}
        </button>
        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', flexShrink: 0 }}>{post.date}</span>
        {post.mood && (
          onMoodClick ? (
            <button
              type="button"
              onClick={() => onMoodClick(post.mood!)}
              title={`按心情「${post.mood}」回看日记`}
              aria-label={`按心情「${post.mood}」回看日记`}
              style={{
                fontSize: 'var(--fs-xs)', color: 'var(--accent)', background: 'transparent',
                border: '1px solid var(--accent)', borderRadius: 4, padding: '0 6px',
                flexShrink: 0, cursor: 'pointer', lineHeight: 1.6,
              }}
            >
              {post.mood}
            </button>
          ) : (
            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)', border: '1px solid var(--accent)', borderRadius: 4, padding: '0 6px', flexShrink: 0 }}>
              {post.mood}
            </span>
          )
        )}
      </div>
      <p style={{
        fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', whiteSpace: 'pre-wrap', margin: 0, lineHeight: 1.6,
        display: '-webkit-box', WebkitLineClamp: 4, WebkitBoxOrient: 'vertical', overflow: 'hidden',
      }}>
        {post.content}
      </p>

      {/* 图片缩略图预览 */}
      {images.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {images.slice(0, 3).map((src, idx) => (
            <img
              key={`${idx}-${src.slice(-12)}`}
              src={src}
              alt={`${title} 图片 ${idx + 1}`}
              onClick={() => onOpen(post)}
              style={{ width: 64, height: 64, objectFit: 'cover', borderRadius: 6, border: '1px solid var(--border-subtle)', cursor: 'pointer' }}
            />
          ))}
          {images.length > 3 && (
            <span style={{ alignSelf: 'flex-end', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>+{images.length - 3}</span>
          )}
        </div>
      )}

      {/* 嵌入歌曲信息 + 播放入口 */}
      {songs.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>嵌入歌曲（{songs.length}）</span>
          {songs.slice(0, 3).map((s) => {
            const cover = resolveCoverUrl(s.cover)
            return (
              <div key={s.path} style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                {cover ? (
                  <img src={cover} alt="" style={{ width: 22, height: 22, borderRadius: 3, objectFit: 'cover', flexShrink: 0 }} />
                ) : (
                  <Icon name="Music" size="xs" style={{ color: 'var(--accent)', flexShrink: 0 }} />
                )}
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                  {s.title} · {s.artist}
                </span>
                <button
                  onClick={() => playDiarySong(s)}
                  aria-label={`播放 ${s.title}`}
                  title="播放"
                  style={{ ...cardAction, color: 'var(--accent)', display: 'flex', alignItems: 'center' }}
                >
                  <Icon name="Play" size="xs" />
                </button>
              </div>
            )
          })}
          {songs.length > 3 && (
            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>… 及另外 {songs.length - 3} 首</span>
          )}
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 4 }}>
        <button onClick={() => onOpen(post)} style={cardAction}>详情</button>
        <button onClick={() => onEdit(post)} style={cardAction} aria-label={`编辑${title}`}>编辑</button>
        {confirming ? (
          <button onClick={() => onDelete(post.id)} style={{ ...cardAction, color: 'var(--danger)' }}>
            确认删除？
          </button>
        ) : (
          <button
            onClick={() => setConfirming(true)}
            onBlur={() => setConfirming(false)}
            style={cardAction}
            aria-label="删除这条灵感"
          >
            删除
          </button>
        )}
      </div>
    </CardShell>
  )
}

/** 发布确认模态（居中小窗）：内容预览 + 确认发布 / 取消关闭。
 *  淡入用 keyframes、淡出用 transition（closing 态），遮罩点击 / ESC 均可关闭；
 *  发布请求进行中显示加载态并禁用重复提交。 */
function PublishConfirmModal({ content, mood, publishing, onConfirm, onClose }: {
  content: string
  mood: string | null
  publishing: boolean
  onConfirm: () => void
  onClose: () => void
}) {
  /** 淡出中：先播 160ms 退出过渡再真正卸载，避免突兀消失 */
  const [closing, setClosing] = useState(false)
  const requestClose = () => {
    if (publishing || closing) return
    setClosing(true)
    setTimeout(onClose, 160)
  }

  // ESC 快速关闭（发布中不响应，防误关丢状态）—— requestClose 已含 publishing/closing 守卫，
  // 经 useEscapeClose 的 ref 始终取最新闭包，无需再挂监听与依赖数组
  useEscapeClose(requestClose)

  return (
    <>
      <style>{`
        @keyframes pv-overlay-in { from { opacity: 0 } to { opacity: 1 } }
        @keyframes pv-panel-in  { from { opacity: 0; transform: translate(-50%, -50%) scale(0.94) }
                                  to   { opacity: 1; transform: translate(-50%, -50%) scale(1) } }
      `}</style>
      {/* 遮罩：点击空白区关闭 */}
      <div
        onClick={requestClose}
        style={{
          position: 'fixed', inset: 0, zIndex: 1500,
          background: 'var(--modal-scrim)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(4px)',
          opacity: closing ? 0 : 1,
          transition: 'opacity 160ms ease',
          animation: 'pv-overlay-in 180ms ease',
        }}
      />
      {/* 居中面板 */}
      <div
        role="dialog"
        aria-modal="true"
        aria-label="确认发布灵感"
        style={{
          position: 'fixed', top: '50%', left: '50%', zIndex: 1501,
          width: 'min(520px, 92vw)', maxHeight: '80vh', overflowY: 'auto',
          transform: 'translate(-50%, -50%)',
          background: 'var(--modal-surface)', backdropFilter: 'blur(var(--blur-lg))', WebkitBackdropFilter: 'blur(var(--blur-lg))',
          border: '1px solid var(--border-glass)', borderRadius: 14,
          boxShadow: 'var(--shadow-glass-lg)',
          padding: 18,
          opacity: closing ? 0 : 1,
          transition: 'opacity 160ms ease, transform 160ms ease',
          animation: 'pv-panel-in 200ms cubic-bezier(0.22, 1, 0.36, 1)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
          <Icon name="Send" size="sm" style={{ color: 'var(--accent)' }} />
          <span style={{ fontSize: 'var(--fs-lg)', fontWeight: 600, color: 'var(--text-primary)' }}>发布灵感</span>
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

        {/* 内容预览 */}
        <div style={{
          padding: '10px 12px', borderRadius: 8, background: 'var(--glass-base)',
          border: '1px solid var(--border-subtle)', marginBottom: 8,
        }}>
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginBottom: 6 }}>即将发布的内容</div>
          <div style={{
            fontSize: 'var(--fs-sm)', color: 'var(--text-primary)', lineHeight: 1.7,
            whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 200, overflowY: 'auto',
          }}>
            {content.trim()}
          </div>
        </div>
        {mood && (
          <div style={{ marginBottom: 14 }}>
            <span style={{
              fontSize: 'var(--fs-xs)', padding: '3px 10px', borderRadius: 12,
              border: '1px solid var(--accent)', background: 'var(--accent-light)', color: 'var(--accent)',
            }}>
              心情：{mood}
            </span>
          </div>
        )}

        {/* 操作区 */}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button
            onClick={requestClose}
            disabled={publishing}
            className="glass-btn glass-btn--sm"
          >
            取消
          </button>
          <button
            onClick={onConfirm}
            disabled={publishing}
            style={{
              display: 'flex', alignItems: 'center', gap: 6,
              padding: '7px 18px', borderRadius: 8, border: 'none',
              background: 'var(--accent)', color: 'var(--text-on-accent)',
              fontSize: 'var(--fs-sm)', fontWeight: 600, cursor: publishing ? 'not-allowed' : 'pointer',
              opacity: publishing ? 0.7 : 1, transition: 'opacity var(--transition-fast)',
            }}
          >
            {publishing ? (
              <>
                <span style={{
                  width: 12, height: 12, borderRadius: '50%', display: 'block',
                  border: '2px solid var(--border-subtle)', borderTopColor: 'var(--text-on-accent)',
                  animation: 'pv-spin 0.8s linear infinite',
                }} />
                发布中…
              </>
            ) : (
              <>
                <Icon name="Check" size="xs" /> 确认发布
              </>
            )}
          </button>
        </div>
        <style>{`@keyframes pv-spin { to { transform: rotate(360deg) } }`}</style>
      </div>
    </>
  )
}

/** 发布灵感编辑器：点击「发布」→ 校验 → 弹出确认模态 → 确认后实际发布 */
function PostComposer({ onAdvanced }: { onAdvanced?: (draft: { title?: string; content?: string; mood?: string }) => void }) {
  const publishPost = useDiaryStore((s) => s.publishPost)
  const [content, setContent] = useState('')
  const [mood, setMood] = useState<string | null>(null)
  /** 确认模态开关 */
  const [confirmOpen, setConfirmOpen] = useState(false)
  /** 发布请求进行中（模态内加载态 + 禁用重复提交） */
  const [publishing, setPublishing] = useState(false)
  /** 校验失败提示（不满足发布条件时不弹窗，就地提示） */
  const [composerError, setComposerError] = useState<string | null>(null)
  /** 发布成功提示（模态关闭后就地展示，列表由 store 驱动自动更新） */
  const [publishedMsg, setPublishedMsg] = useState<string | null>(null)

  const canPublish = content.trim().length > 0

  // 提示自动清除（校验失败 / 发布成功共用 2s 生命周期）
  useEffect(() => {
    if (!composerError && !publishedMsg) return
    const id = setTimeout(() => { setComposerError(null); setPublishedMsg(null) }, 2000)
    return () => clearTimeout(id)
  }, [composerError, publishedMsg])

  /** 模态内确认发布：加载态 → 实际发布 → 清空编辑器 → 关窗 + 成功提示（列表自动更新） */
  const handleConfirmPublish = () => {
    if (publishing) return
    setPublishing(true)
    // publishPost 为同步 store 写入；包一层短延迟让加载态至少可见一帧，
    // 同时请求期间禁用确认/取消与 ESC，杜绝重复提交
    setTimeout(() => {
      publishPost(content, mood ?? undefined)
      setPublishing(false)
      setConfirmOpen(false)
      setContent('')
      setMood(null)
      setPublishedMsg('发布成功')
    }, 250)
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
      {/* 校验失败 / 发布成功提示条（就地，不弹窗） */}
      {(composerError || publishedMsg) && (
        <div
          role="status"
          style={{
            display: 'flex', alignItems: 'center', gap: 6,
            padding: '6px 10px', borderRadius: 8, fontSize: 'var(--fs-xs)',
            background: composerError ? 'var(--danger-bg, var(--glass-base))' : 'var(--accent-light)',
            border: `1px solid ${composerError ? 'var(--danger-border, var(--border-subtle))' : 'var(--border-accent)'}`,
            color: composerError ? 'var(--danger, var(--text-secondary))' : 'var(--accent)',
          }}
        >
          <Icon name={composerError ? 'AlertTriangle' : 'CheckCircle2'} size="xs" style={{ flexShrink: 0 }} />
          {composerError ?? publishedMsg}
        </div>
      )}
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
      {/* 心情标签 + 操作按钮同一行：左侧心情区可换行，右侧按钮组固定单行不换行（发布键不再被挤到下一行） */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, flex: 1, minWidth: 0 }}>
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
                  whiteSpace: 'nowrap',
                }}
              >
                {m}
              </button>
            )
          })}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          {/* 快速发布框只收文字；插图 / 嵌入歌曲走完整编辑器（带入当前文字与心情） */}
          <button
            type="button"
            onClick={() => {
              if (!onAdvanced) return
              const text = content.trim()
              onAdvanced({ title: text.slice(0, 12) || '听歌灵感', content, mood: mood ?? undefined })
              setContent('')
              setMood(null)
            }}
            title="打开完整编辑器：可插入多张图片、嵌入曲库歌曲"
            style={{
              display: 'flex', alignItems: 'center', gap: 5,
              padding: '6px 10px', borderRadius: 8,
              border: '1px dashed var(--border-subtle)',
              background: 'transparent', color: 'var(--text-secondary)',
              cursor: 'pointer', fontSize: 'var(--fs-xs)',
              whiteSpace: 'nowrap', flexShrink: 0,
            }}
          >
            <Icon name="ImagePlus" size="xs" /> 插图/歌曲
          </button>
          <button
            disabled={!canPublish}
            onClick={() => {
              if (!canPublish) {
                setComposerError('请先输入灵感内容再发布')
                return
              }
              setConfirmOpen(true)
            }}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '7px 16px',
              borderRadius: 8,
              border: '1px solid var(--border-subtle)',
              background: 'var(--glass-base)',
              color: 'var(--text-primary)',
              // 空内容时禁用发布：与 E2E「空内容校验：发布按钮禁用，不弹窗」契约一致
              cursor: canPublish ? 'pointer' : 'not-allowed',
              opacity: canPublish ? 1 : 0.5,
              fontSize: 'var(--fs-sm)',
              fontWeight: 600,
              whiteSpace: 'nowrap',
              flexShrink: 0,
              transition: 'border var(--transition-fast), background var(--transition-fast), opacity var(--transition-fast)',
            }}
            onMouseEnter={(e) => {
              if (canPublish) (e.currentTarget as HTMLButtonElement).style.borderColor = 'var(--accent)'
            }}
            onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.borderColor = 'var(--border-subtle)' }}
          >
            <Icon name="Send" size="xs" /> 发布
          </button>
        </div>
      </div>

      {/* 确认发布模态 */}
      {confirmOpen && (
        <PublishConfirmModal
          content={content}
          mood={mood}
          publishing={publishing}
          onConfirm={handleConfirmPublish}
          onClose={() => setConfirmOpen(false)}
        />
      )}
    </div>
  )
}

export function DiaryView() {
  const dailyRecords = useDiaryStore((s) => s.dailyRecords)
  const posts = useDiaryStore((s) => s.posts)
  const deletePost = useDiaryStore((s) => s.deletePost)

  /** 编辑器开关：null 关闭；{ initial: null } 新建；{ initial: post } 编辑 */
  const [editorInitial, setEditorInitial] = useState<DiaryPost | null | undefined>(undefined)
  /** 新建模式的预填草稿（快速发布框「插图 / 嵌入歌曲」入口带入） */
  const [editorDraft, setEditorDraft] = useState<{ title?: string; content?: string; mood?: string } | undefined>(undefined)
  /** 详情展示中的日记 */
  const [detailPost, setDetailPost] = useState<DiaryPost | null>(null)
  /** 保存成功提示 */
  const [savedNotice, setSavedNotice] = useState<string | null>(null)
  /** 回顾筛选：全部 / 按心情 / 按曲目 */
  const [reviewFilter, setReviewFilter] = useState<DiaryReviewFilter>(ALL_REVIEW_FILTER)

  useEffect(() => {
    if (!savedNotice) return
    const id = setTimeout(() => setSavedNotice(null), 2200)
    return () => clearTimeout(id)
  }, [savedNotice])

  const openEditor = useCallback((post: DiaryPost | null = null, draft?: { title?: string; content?: string; mood?: string }) => {
    setDetailPost(null)
    setEditorDraft(draft)
    setEditorInitial(post)
  }, [])

  const moodStats = useMemo(() => collectMoodStats(posts), [posts])
  const trackStats = useMemo(() => collectTrackStats(posts, dailyRecords), [posts, dailyRecords])

  const reviewPosts = useMemo(() => filterDiaryPosts(posts, reviewFilter), [posts, reviewFilter])
  const reviewDays = useMemo(() => filterDailyEntries(dailyRecords, reviewFilter), [dailyRecords, reviewFilter])

  const startMoodReview = useCallback((mood: string) => {
    setReviewFilter((prev) => (
      prev.kind === 'mood' && prev.mood === mood ? ALL_REVIEW_FILTER : { kind: 'mood', mood }
    ))
  }, [])

  const handleTrackSelect = useCallback((path: string) => {
    if (!path) {
      setReviewFilter(ALL_REVIEW_FILTER)
      return
    }
    const hit = trackStats.find((t) => t.path === path)
    if (hit) setReviewFilter({ kind: 'track', path: hit.path, title: hit.title, artist: hit.artist })
  }, [trackStats])

  const clearReview = useCallback(() => setReviewFilter(ALL_REVIEW_FILTER), [])

  // 瀑布流数据源：每日记录 + 手动日记，统一按日期/时间倒序混排
  const cards = useMemo(() => {
    const dailyCards = reviewDays.map((entry) => ({
      key: `day-${entry.date}`,
      sortKey: entry.date,
      node: <DailyCard entry={entry} />,
    }))
    const postCards = reviewPosts.map((post) => ({
      key: `post-${post.id}`,
      sortKey: post.date,
      sortTs: post.updatedAt ?? post.createdAt,
      node: (
        <PostCard
          post={post}
          onDelete={deletePost}
          onOpen={setDetailPost}
          onEdit={(p) => openEditor(p)}
          onMoodClick={startMoodReview}
        />
      ),
    }))
    const all = [...dailyCards, ...postCards]
    // 按日期倒序；同日按 createdAt/updatedAt（日记在后），每日卡无时间戳视为 0
    all.sort((a, b) => {
      if (a.sortKey !== b.sortKey) return a.sortKey < b.sortKey ? 1 : -1
      const at = (a as { sortTs?: number }).sortTs ?? 0
      const bt = (b as { sortTs?: number }).sortTs ?? 0
      return bt - at
    })
    return all
  }, [reviewDays, reviewPosts, deletePost, openEditor, startMoodReview])

  const reviewActive = reviewFilter.kind !== 'all'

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
        <h2 style={{ fontSize: 'var(--fs-xl)', fontWeight: 700, color: 'var(--text-primary)', margin: '0 0 14px', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <Icon name="NotebookPen" size="md" style={{ color: 'var(--accent)' }} />
          听歌日记
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', fontWeight: 400 }}>每日记录 · 灵感随写</span>
          <button
            onClick={() => openEditor(null)}
            style={{
              marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 6,
              padding: '6px 14px', borderRadius: 8, border: 'none',
              background: 'var(--accent)', color: 'var(--text-on-accent)',
              fontSize: 'var(--fs-sm)', fontWeight: 600, cursor: 'pointer',
            }}
          >
            <Icon name="Plus" size="xs" /> 写听歌日记
          </button>
        </h2>

        {savedNotice && (
          <div role="status" style={{
            display: 'flex', alignItems: 'center', gap: 6, padding: '6px 10px', borderRadius: 8,
            marginBottom: 10, fontSize: 'var(--fs-xs)', color: 'var(--accent)',
            background: 'var(--accent-light)', border: '1px solid var(--border-accent)',
          }}>
            <Icon name="CheckCircle2" size="xs" /> {savedNotice}
          </div>
        )}

        <PostComposer onAdvanced={(draft) => openEditor(null, draft)} />

        {/* 回顾筛选：按心情 / 曲目回看日记与听歌记录 */}
        {(moodStats.length > 0 || trackStats.length > 0 || reviewActive) && (
          <section className="diary-review" aria-label="回顾筛选">
            <div className="diary-review-row">
              <span className="diary-review-label">
                <Icon name="History" size="xs" /> 回顾
              </span>
              {moodStats.length > 0 && (
                <div className="diary-review-chips" role="group" aria-label="按心情回看">
                  {moodStats.map(({ mood, count }) => {
                    const active = reviewFilter.kind === 'mood' && reviewFilter.mood === mood
                    return (
                      <button
                        key={mood}
                        type="button"
                        className={`diary-review-chip${active ? ' is-active' : ''}`}
                        aria-pressed={active}
                        onClick={() => startMoodReview(mood)}
                        title={`按心情「${mood}」回看日记`}
                      >
                        {mood}
                        <span className="diary-review-chip-count">{count}</span>
                      </button>
                    )
                  })}
                </div>
              )}
              {trackStats.length > 0 && (
                <label className="diary-review-track">
                  <span className="diary-review-label">按曲目</span>
                  <select
                    aria-label="按曲目回看日记"
                    value={reviewFilter.kind === 'track' ? reviewFilter.path : ''}
                    onChange={(e) => handleTrackSelect(e.target.value)}
                  >
                    <option value="">全部曲目</option>
                    {trackStats.map((t) => (
                      <option key={t.path} value={t.path}>
                        {t.title} · {t.artist}（日记 {t.diaryCount} · 听过 {t.listenDays} 天）
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            {reviewActive && (
              <div className="diary-review-summary" role="status">
                <span className="diary-review-summary-text">
                  {reviewFilter.kind === 'mood'
                    ? `正在回顾心情「${reviewFilter.mood}」 · ${reviewPosts.length} 篇日记`
                    : reviewFilter.kind === 'track'
                      ? `正在回顾曲目「${reviewFilter.title} · ${reviewFilter.artist}」 · 日记 ${reviewPosts.length} 篇 · 听过 ${reviewDays.length} 天`
                      : ''}
                </span>
                <button type="button" className="diary-review-clear" onClick={clearReview}>
                  <Icon name="X" size="xs" /> 清除筛选
                </button>
              </div>
            )}
          </section>
        )}

        {/* 瀑布流：CSS 多列 masonry */}
        {cards.length === 0 ? (
          reviewActive ? (
            <div style={{ padding: '40px 16px', textAlign: 'center', color: 'var(--text-muted)' }}>
              <Icon name="Music" size="xl" style={{ opacity: 0.4 }} />
              <p style={{ marginTop: 12 }}>没有符合条件的日记</p>
              <p style={{ fontSize: 'var(--fs-sm)', marginTop: 4 }}>换个心情或曲目看看，或清除当前筛选</p>
              <button onClick={clearReview} className="glass-btn glass-btn--sm" style={{ marginTop: 14 }}>
                清除筛选
              </button>
            </div>
          ) : (
            <div style={{ padding: '40px 16px', textAlign: 'center', color: 'var(--text-muted)' }}>
              <Icon name="Music" size="xl" style={{ opacity: 0.4 }} />
              <p style={{ marginTop: 12 }}>今天还没有听歌记录</p>
              <p style={{ fontSize: 'var(--fs-sm)', marginTop: 4 }}>播放音乐后会自动记录，也可以写下一条灵感</p>
              <button
                onClick={() => openEditor(null)}
                className="glass-btn glass-btn--sm"
                style={{ marginTop: 14 }}
              >
                <Icon name="Plus" size="xs" /> 写第一篇听歌日记
              </button>
            </div>
          )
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
        <DiaryStatsPanel onOpenPost={(post) => setDetailPost(post)} />
      </div>

      {/* 新建 / 编辑模态 */}
      {editorInitial !== undefined && (
        <DiaryEntryEditor
          initial={editorInitial}
          draft={editorDraft}
          onClose={() => { setEditorInitial(undefined); setEditorDraft(undefined) }}
          onSaved={(post) => {
            setEditorDraft(undefined)
            setSavedNotice(post.updatedAt ? '日记已更新' : '日记已保存到列表')
          }}
        />
      )}

      {/* 详情模态 */}
      {detailPost && (
        <DiaryDetailModal
          post={detailPost}
          onClose={() => setDetailPost(null)}
          onEdit={(p) => openEditor(p)}
          onDelete={deletePost}
        />
      )}
    </div>
  )
}

export default DiaryView
