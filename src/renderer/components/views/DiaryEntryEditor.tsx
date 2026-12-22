/**
 * DiaryEntryEditor - 听歌日记编辑器（新建 / 编辑共用）
 *
 * 功能：
 * - 必填项：标题、听歌感想（提交时字段级校验 + 就地错误提示）
 * - 可选心情标签、插入多张图片（压缩为 dataURL + 缩略图预览 + 删除）
 * - 从已有曲库搜索并嵌入歌曲（展示歌曲信息 + 播放入口 + 移除）
 * - 保存后由 diaryStore 写入列表，编辑模式刷新 updatedAt
 */

import { useMemo, useRef, useState } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import { Icon } from '@/components/Icon'
import { useEscapeClose } from '@/hooks/useEscapeClose'
import { useDiaryStore } from '@/stores/diaryStore'
import { useLibraryStore } from '@/stores/libraryStore'
import type { DiaryPost, DiarySongRef } from '@/types'
import { resolveCoverUrl } from '@/utils/coverUrl'
import { formatDuration } from '@/utils/helpers'
import {
  compressDiaryImage,
  dataUrlBytes,
  DIARY_LIMITS,
  DIARY_MOODS,
  searchLibrarySongs,
  toDiarySongRef,
  validateDiaryEntry,
  type DiaryFieldErrors,
} from '@/utils/diaryEntry'
import { playDiarySong } from '@/utils/diaryPlay'

interface DiaryEntryEditorProps {
  /** 传入即进入编辑模式；空/null 为新建 */
  initial?: DiaryPost | null
  /** 新建模式的预填草稿（快速发布框「插图 / 嵌入歌曲」入口带入的内容与心情） */
  draft?: { title?: string; content?: string; mood?: string }
  onClose: () => void
  onSaved?: (post: DiaryPost) => void
}

const inputStyle: React.CSSProperties = {
  width: '100%',
  background: 'var(--bg-input, var(--glass-subtle))',
  border: '1px solid var(--border-subtle)',
  borderRadius: 8,
  padding: '8px 10px',
  color: 'var(--text-primary)',
  fontSize: 'var(--fs-sm)',
  outline: 'none',
  boxSizing: 'border-box',
}

const labelStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 4,
  fontSize: 'var(--fs-xs)',
  color: 'var(--text-secondary)',
  marginBottom: 5,
  fontWeight: 600,
}

const rowBtnStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  fontSize: 'var(--fs-xs)',
  padding: '4px 10px',
  borderRadius: 6,
  border: '1px solid var(--border-subtle)',
  background: 'var(--glass-base)',
  color: 'var(--text-secondary)',
  cursor: 'pointer',
}

export function DiaryEntryEditor({ initial = null, draft, onClose, onSaved }: DiaryEntryEditorProps) {
  const saveDiaryEntry = useDiaryStore((s) => s.saveDiaryEntry)
  const updateDiaryPost = useDiaryStore((s) => s.updateDiaryPost)
  const libraryMap = useLibraryStore((s) => s.songs)
  const librarySongs = useMemo(() => Array.from(libraryMap.values()), [libraryMap])

  const [title, setTitle] = useState(initial?.title ?? draft?.title ?? '')
  const [content, setContent] = useState(initial?.content ?? draft?.content ?? '')
  const [mood, setMood] = useState<string | null>(initial?.mood ?? draft?.mood ?? null)
  const [images, setImages] = useState<string[]>(initial?.images ?? [])
  const [songs, setSongs] = useState<DiarySongRef[]>(initial?.songs ?? [])
  const [query, setQuery] = useState('')
  const [errors, setErrors] = useState<DiaryFieldErrors>({})
  const [notice, setNotice] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  useEscapeClose(() => { if (!saving) onClose() })

  const results = useMemo(() => searchLibrarySongs(librarySongs, query).slice(0, 50), [librarySongs, query])
  const selectedPaths = useMemo(() => new Set(songs.map((s) => s.path)), [songs])

  const clearFieldError = (field: keyof DiaryFieldErrors) => {
    setErrors((prev) => (prev[field] ? { ...prev, [field]: undefined } : prev))
  }

  /** 插入图片：逐张压缩、校验数量与总大小 */
  const handleImagesSelected = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    e.target.value = ''
    if (files.length === 0) return
    setNotice(null)
    const added: string[] = []
    const messages: string[] = []
    for (const file of files) {
      if (images.length + added.length >= DIARY_LIMITS.imagesMax) {
        messages.push(`最多插入 ${DIARY_LIMITS.imagesMax} 张图片`)
        break
      }
      const { dataUrl, error } = await compressDiaryImage(file)
      if (error || !dataUrl) {
        messages.push(`${file.name}：${error ?? '处理失败'}`)
        continue
      }
      const total = images.concat(added).reduce((sum, src) => sum + dataUrlBytes(src), 0) + dataUrlBytes(dataUrl)
      if (total > DIARY_LIMITS.totalImageBytes) {
        messages.push('图片总大小超出限制，请减少图片')
        break
      }
      added.push(dataUrl)
    }
    if (added.length > 0) {
      setImages((prev) => [...prev, ...added])
      clearFieldError('images')
    }
    if (messages.length > 0) setNotice(messages.join('；'))
  }

  const toggleSong = (song: DiarySongRef) => {
    setNotice(null)
    if (selectedPaths.has(song.path)) {
      setSongs((prev) => prev.filter((s) => s.path !== song.path))
      clearFieldError('songs')
      return
    }
    if (songs.length >= DIARY_LIMITS.songsMax) {
      setNotice(`最多嵌入 ${DIARY_LIMITS.songsMax} 首歌曲`)
      return
    }
    setSongs((prev) => [...prev, song])
    clearFieldError('songs')
  }

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (saving) return
    const input = { title, content, mood: mood ?? undefined, images, songs }
    const errs = validateDiaryEntry(input)
    if (Object.keys(errs).length > 0) {
      setErrors(errs)
      setNotice('请完善必填项后再保存')
      return
    }
    setSaving(true)
    setErrors({})
    setNotice(null)
    const saved = initial
      ? updateDiaryPost(initial.id, input)
      : saveDiaryEntry(input)
    setSaving(false)
    if (!saved) {
      setNotice('保存失败，请检查输入内容')
      return
    }
    onSaved?.(saved)
    onClose()
  }

  return (
    <>
      <div
        onClick={() => { if (!saving) onClose() }}
        style={{
          position: 'fixed', inset: 0, zIndex: 1600,
          background: 'var(--modal-scrim)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(4px)',
        }}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={initial ? '编辑听歌日记' : '写听歌日记'}
        style={{
          position: 'fixed', top: '50%', left: '50%', zIndex: 1601,
          width: 'min(680px, 94vw)', maxHeight: '88vh', overflowY: 'auto',
          transform: 'translate(-50%, -50%)',
          background: 'var(--modal-surface)', backdropFilter: 'blur(var(--blur-lg))', WebkitBackdropFilter: 'blur(var(--blur-lg))',
          border: '1px solid var(--border-glass)', borderRadius: 14,
          boxShadow: 'var(--shadow-glass-lg)', padding: 20,
          boxSizing: 'border-box',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14 }}>
          <Icon name="NotebookPen" size="md" style={{ color: 'var(--accent)' }} />
          <span style={{ fontSize: 'var(--fs-lg)', fontWeight: 600, color: 'var(--text-primary)' }}>
            {initial ? '编辑听歌日记' : '写听歌日记'}
          </span>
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

        <form onSubmit={handleSubmit} noValidate style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {(notice || Object.values(errors).some(Boolean)) && (
            <div
              role="alert"
              style={{
                padding: '7px 10px', borderRadius: 8, fontSize: 'var(--fs-xs)',
                color: 'var(--danger, var(--text-primary))',
                background: 'var(--danger-bg, var(--glass-base))',
                border: '1px solid var(--danger-border, var(--border-subtle))',
              }}
            >
              {notice || Object.values(errors).find(Boolean)}
            </div>
          )}

          {/* 标题（必填） */}
          <div>
            <label htmlFor="diary-title" style={labelStyle}>
              日记标题 <span style={{ color: 'var(--danger)' }}>*</span>
              <span style={{ marginLeft: 'auto', color: 'var(--text-muted)', fontWeight: 400 }}>
                {title.length}/{DIARY_LIMITS.titleMax}
              </span>
            </label>
            <input
              id="diary-title"
              value={title}
              maxLength={DIARY_LIMITS.titleMax}
              onChange={(e) => { setTitle(e.target.value); clearFieldError('title') }}
              placeholder="给这篇听歌日记起个标题…"
              aria-invalid={Boolean(errors.title)}
              style={{ ...inputStyle, borderColor: errors.title ? 'var(--danger)' : undefined }}
            />
            {errors.title && <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--danger)', marginTop: 4 }}>{errors.title}</div>}
          </div>

          {/* 感想（必填） */}
          <div>
            <label htmlFor="diary-content" style={labelStyle}>
              听歌感想 <span style={{ color: 'var(--danger)' }}>*</span>
              <span style={{ marginLeft: 'auto', color: 'var(--text-muted)', fontWeight: 400 }}>
                {content.length}/{DIARY_LIMITS.contentMax}
              </span>
            </label>
            <textarea
              id="diary-content"
              value={content}
              rows={4}
              maxLength={DIARY_LIMITS.contentMax}
              onChange={(e) => { setContent(e.target.value); clearFieldError('content') }}
              placeholder="这首歌让你想到了什么？写下此刻的心情与故事…"
              aria-invalid={Boolean(errors.content)}
              style={{ ...inputStyle, resize: 'vertical', minHeight: 92, lineHeight: 1.6, borderColor: errors.content ? 'var(--danger)' : undefined }}
            />
            {errors.content && <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--danger)', marginTop: 4 }}>{errors.content}</div>}
          </div>

          {/* 心情（可选） */}
          <div>
            <div style={labelStyle}>心情标签（可选）</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {DIARY_MOODS.map((m) => {
                const active = mood === m
                return (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMood(active ? null : m)}
                    aria-pressed={active}
                    style={{
                      fontSize: 'var(--fs-xs)', padding: '3px 10px', borderRadius: 12, cursor: 'pointer',
                      border: active ? '1px solid var(--accent)' : '1px solid var(--border-subtle)',
                      background: active ? 'var(--accent-light)' : 'transparent',
                      color: active ? 'var(--accent)' : 'var(--text-secondary)',
                    }}
                  >
                    {m}
                  </button>
                )
              })}
            </div>
          </div>

          {/* 插入图片（可选） */}
          <div>
            <div style={labelStyle}>
              插入图片（可选）
              <span style={{ marginLeft: 'auto', color: 'var(--text-muted)', fontWeight: 400 }}>
                {images.length}/{DIARY_LIMITS.imagesMax}
              </span>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              aria-label="选择日记图片"
              onChange={(e) => void handleImagesSelected(e)}
              style={{ display: 'none' }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={images.length >= DIARY_LIMITS.imagesMax}
              style={{ ...rowBtnStyle, opacity: images.length >= DIARY_LIMITS.imagesMax ? 0.5 : 1, cursor: images.length >= DIARY_LIMITS.imagesMax ? 'not-allowed' : 'pointer' }}
            >
              <Icon name="ImagePlus" size="xs" /> 插入图片
            </button>
            {images.length > 0 ? (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
                {images.map((src, idx) => (
                  <div
                    key={`${idx}-${src.slice(-16)}`}
                    style={{ position: 'relative', width: 88, height: 88, borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border-subtle)' }}
                  >
                    <img src={src} alt={`日记图片 ${idx + 1}`} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    <button
                      type="button"
                      onClick={() => setImages((prev) => prev.filter((_, i) => i !== idx))}
                      aria-label={`移除图片 ${idx + 1}`}
                      style={{
                        position: 'absolute', top: 2, right: 2, width: 20, height: 20, borderRadius: '50%',
                        border: 'none', background: 'var(--scrim)', color: 'var(--text-primary)',
                        cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0,
                      }}
                    >
                      <Icon name="X" size="xs" />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 6 }}>
                支持 png / jpg / webp，自动压缩后随日记保存在本地
              </div>
            )}
            {errors.images && <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--danger)', marginTop: 4 }}>{errors.images}</div>}
          </div>

          {/* 曲库选歌（可选） */}
          <div>
            <div style={labelStyle}>
              嵌入曲库歌曲（可选）
              <span style={{ marginLeft: 'auto', color: 'var(--text-muted)', fontWeight: 400 }}>
                {songs.length}/{DIARY_LIMITS.songsMax}
              </span>
            </div>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索歌曲名、歌手或专辑…"
              aria-label="搜索曲库歌曲"
              style={inputStyle}
            />

            {/* 已选歌曲：展示歌曲信息 + 播放入口 */}
            {songs.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
                {songs.map((s) => {
                  const cover = resolveCoverUrl(s.cover)
                  return (
                    <div
                      key={s.path}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 8,
                        background: 'var(--accent-light)', border: '1px solid var(--border-accent)',
                      }}
                    >
                      {cover ? (
                        <img src={cover} alt="" style={{ width: 32, height: 32, borderRadius: 4, objectFit: 'cover' }} />
                      ) : (
                        <div style={{ width: 32, height: 32, borderRadius: 4, background: 'var(--glass-base)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                          <Icon name="Music" size="xs" style={{ color: 'var(--accent)' }} />
                        </div>
                      )}
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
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
                        title="播放"
                        style={{ ...rowBtnStyle, color: 'var(--accent)', borderColor: 'var(--accent)' }}
                      >
                        <Icon name="Play" size="xs" /> 播放
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleSong(s)}
                        aria-label={`移除 ${s.title}`}
                        title="移除"
                        style={{ ...rowBtnStyle, padding: '4px 6px' }}
                      >
                        <Icon name="X" size="xs" />
                      </button>
                    </div>
                  )
                })}
              </div>
            )}

            {/* 曲库搜索结果 */}
            <div
              style={{
                marginTop: 8, maxHeight: 170, overflowY: 'auto', borderRadius: 8,
                border: '1px solid var(--border-subtle)', background: 'var(--glass-base)',
              }}
            >
              {librarySongs.length === 0 ? (
                <div style={{ padding: '18px 12px', textAlign: 'center', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
                  曲库暂无歌曲，请先扫描添加音乐文件夹
                </div>
              ) : results.length === 0 ? (
                <div style={{ padding: '18px 12px', textAlign: 'center', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
                  没有匹配的歌曲
                </div>
              ) : (
                results.map((s) => {
                  const active = selectedPaths.has(s.path)
                  return (
                    <div
                      key={s.path}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px',
                        borderBottom: '1px solid var(--border-subtle)',
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {s.title}
                        </div>
                        <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {s.artist || '未知歌手'}{s.album ? ` · ${s.album}` : ''} · {formatDuration(s.duration)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleSong(toDiarySongRef(s))}
                        disabled={!active && songs.length >= DIARY_LIMITS.songsMax}
                        aria-label={`${active ? '取消选择' : '选择'} ${s.title}`}
                        style={{
                          ...rowBtnStyle,
                          color: active ? 'var(--text-on-accent)' : 'var(--accent)',
                          background: active ? 'var(--accent)' : 'transparent',
                          borderColor: 'var(--accent)',
                          cursor: !active && songs.length >= DIARY_LIMITS.songsMax ? 'not-allowed' : 'pointer',
                          opacity: !active && songs.length >= DIARY_LIMITS.songsMax ? 0.5 : 1,
                        }}
                      >
                        <Icon name={active ? 'Check' : 'Plus'} size="xs" /> {active ? '已选' : '添加'}
                      </button>
                    </div>
                  )
                })
              )}
            </div>
            {errors.songs && <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--danger)', marginTop: 4 }}>{errors.songs}</div>}
          </div>

          {/* 操作区 */}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 4 }}>
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="glass-btn glass-btn--sm"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving}
              style={{
                display: 'flex', alignItems: 'center', gap: 6,
                padding: '7px 18px', borderRadius: 8, border: 'none',
                background: 'var(--accent)', color: 'var(--text-on-accent)',
                fontSize: 'var(--fs-sm)', fontWeight: 600, cursor: saving ? 'not-allowed' : 'pointer',
                opacity: saving ? 0.7 : 1,
              }}
            >
              <Icon name="Save" size="xs" /> {saving ? '保存中…' : initial ? '保存修改' : '保存日记'}
            </button>
          </div>
        </form>
      </div>
    </>
  )
}

export default DiaryEntryEditor
