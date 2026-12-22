/**
 * DiaryDetailModal - 听歌日记详情展示
 *
 * 展示完整标题、日期/更新时间、心情、感想全文、插入图片（点击可放大）、
 * 嵌入歌曲信息（封面 + 播放入口），并提供编辑 / 删除入口。
 */

import { useState } from 'react'
import { Icon } from '@/components/Icon'
import { useEscapeClose } from '@/hooks/useEscapeClose'
import type { DiaryPost } from '@/types'
import { resolveCoverUrl } from '@/utils/coverUrl'
import { formatDuration } from '@/utils/helpers'
import { playDiarySong } from '@/utils/diaryPlay'

interface DiaryDetailModalProps {
  post: DiaryPost
  onClose: () => void
  onEdit: (post: DiaryPost) => void
  onDelete: (id: string) => void
}

const actionBtn: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 4,
  fontSize: 'var(--fs-xs)', padding: '5px 10px', borderRadius: 6,
  border: '1px solid var(--border-subtle)', background: 'var(--glass-base)',
  color: 'var(--text-secondary)', cursor: 'pointer',
}

export function DiaryDetailModal({ post, onClose, onEdit, onDelete }: DiaryDetailModalProps) {
  const [lightbox, setLightbox] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  useEscapeClose(() => {
    if (lightbox) setLightbox(null)
    else onClose()
  })

  const title = post.title || '灵感'
  const images = post.images ?? []
  const songs = post.songs ?? []

  return (
    <>
      <div
        onClick={onClose}
        style={{
          position: 'fixed', inset: 0, zIndex: 1600,
          background: 'var(--modal-scrim)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(4px)',
        }}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`日记详情：${title}`}
        style={{
          position: 'fixed', top: '50%', left: '50%', zIndex: 1601,
          width: 'min(620px, 94vw)', maxHeight: '86vh', overflowY: 'auto',
          transform: 'translate(-50%, -50%)',
          background: 'var(--modal-surface)', backdropFilter: 'blur(var(--blur-lg))', WebkitBackdropFilter: 'blur(var(--blur-lg))',
          border: '1px solid var(--border-glass)', borderRadius: 14,
          boxShadow: 'var(--shadow-glass-lg)', padding: 20, boxSizing: 'border-box',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14 }}>
          <Icon name="NotebookPen" size="sm" style={{ color: 'var(--accent)' }} />
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>听歌日记 · {post.date}</span>
          {post.mood && (
            <span style={{
              fontSize: 'var(--fs-xs)', padding: '2px 8px', borderRadius: 12,
              border: '1px solid var(--accent)', background: 'var(--accent-light)', color: 'var(--accent)',
            }}>
              {post.mood}
            </span>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            title="关闭（Esc）"
            style={{
              marginLeft: 'auto', background: 'none', border: 'none', cursor: 'pointer',
              color: 'var(--text-muted)', padding: 4, borderRadius: 6, lineHeight: 1, display: 'flex',
            }}
          >
            <Icon name="X" size="sm" />
          </button>
        </div>

        <h3 style={{ fontSize: 'var(--fs-xl)', fontWeight: 700, color: 'var(--text-primary)', margin: '0 0 10px', wordBreak: 'break-word' }}>
          {title}
        </h3>
        <p style={{
          fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', lineHeight: 1.8,
          whiteSpace: 'pre-wrap', wordBreak: 'break-word', margin: '0 0 14px',
        }}>
          {post.content}
        </p>

        {/* 图片预览（点击放大） */}
        {images.length > 0 && (
          <div style={{ marginBottom: 14 }}>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginBottom: 6 }}>图片（{images.length}）</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {images.map((src, idx) => (
                <button
                  key={`${idx}-${src.slice(-16)}`}
                  type="button"
                  onClick={() => setLightbox(src)}
                  aria-label={`放大图片 ${idx + 1}`}
                  style={{ padding: 0, border: '1px solid var(--border-subtle)', borderRadius: 8, overflow: 'hidden', cursor: 'zoom-in', background: 'none', width: 116, height: 116 }}
                >
                  <img src={src} alt={`日记图片 ${idx + 1}`} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                </button>
              ))}
            </div>
          </div>
        )}

        {/* 嵌入歌曲 + 播放入口 */}
        {songs.length > 0 && (
          <div style={{ marginBottom: 14 }}>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginBottom: 6 }}>嵌入歌曲（{songs.length}）</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {songs.map((s) => {
                const cover = resolveCoverUrl(s.cover)
                return (
                  <div
                    key={s.path}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', borderRadius: 8,
                      background: 'var(--glass-base)', border: '1px solid var(--border-subtle)',
                    }}
                  >
                    {cover ? (
                      <img src={cover} alt="" style={{ width: 38, height: 38, borderRadius: 5, objectFit: 'cover' }} />
                    ) : (
                      <div style={{ width: 38, height: 38, borderRadius: 5, background: 'var(--glass-subtle)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        <Icon name="Music" size="sm" style={{ color: 'var(--accent)' }} />
                      </div>
                    )}
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {s.title}
                      </div>
                      <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {s.artist || '未知歌手'}{s.album ? ` · ${s.album}` : ''} · {formatDuration(s.duration)}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => playDiarySong(s)}
                      aria-label={`播放 ${s.title}`}
                      style={{ ...actionBtn, color: 'var(--accent)', borderColor: 'var(--accent)' }}
                    >
                      <Icon name="Play" size="xs" /> 播放
                    </button>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, borderTop: '1px solid var(--border-subtle)', paddingTop: 12 }}>
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
            {post.updatedAt ? `编辑于 ${new Date(post.updatedAt).toLocaleString()}` : `创建于 ${new Date(post.createdAt).toLocaleString()}`}
          </span>
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
            {confirming ? (
              <>
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--danger)' }}>确认删除？</span>
                <button type="button" onClick={() => { onDelete(post.id); onClose() }} style={{ ...actionBtn, color: 'var(--danger)', borderColor: 'var(--danger)' }}>
                  删除
                </button>
                <button type="button" onClick={() => setConfirming(false)} style={actionBtn}>取消</button>
              </>
            ) : (
              <>
                <button type="button" onClick={() => setConfirming(true)} style={actionBtn} aria-label="删除这篇日记">
                  <Icon name="Trash2" size="xs" /> 删除
                </button>
                <button type="button" onClick={() => onEdit(post)} style={{ ...actionBtn, color: 'var(--accent)', borderColor: 'var(--accent)' }}>
                  <Icon name="Pencil" size="xs" /> 编辑
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* 图片放大预览 */}
      {lightbox && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="图片预览"
          onClick={() => setLightbox(null)}
          style={{
            position: 'fixed', inset: 0, zIndex: 1700,
            background: 'var(--scrim)', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'zoom-out',
          }}
        >
          <img src={lightbox} alt="日记图片放大预览" style={{ maxWidth: '90vw', maxHeight: '90vh', objectFit: 'contain', borderRadius: 8 }} />
        </div>
      )}
    </>
  )
}

export default DiaryDetailModal
