/**
 * SongDetailPanel - 歌曲元数据编辑面板
 *
 * 功能：
 * - 封面图片上传/预览/更换（JPG/PNG）
 * - 元数据编辑（标题、艺术家、专辑、年份、流派）
 * - 表单验证 + 保存反馈
 * - 键盘快捷键（Enter 保存，Escape 取消）
 */

import { useState, useCallback, useRef, useEffect } from 'react'
import type { Song } from '@/types'
import { useLibraryStore } from '@/stores/libraryStore'
import { Icon, type IconName } from '@/components/Icon'
import { resolveCoverUrl } from '@/utils/coverUrl'

// ─── 验证规则 ────────────────────────────────────────────────

interface ValidationErrors {
  title?: string
  artist?: string
  album?: string
  year?: string
  genre?: string
}

const MAX_FIELD_LEN = { title: 200, artist: 100, album: 100, genre: 50 }

function validateForm(data: Partial<Song>): ValidationErrors {
  const errs: ValidationErrors = {}
  if (!data.title?.trim()) errs.title = '标题不能为空'
  else if (data.title.length > MAX_FIELD_LEN.title) errs.title = `标题最多 ${MAX_FIELD_LEN.title} 字`
  if (data.artist !== undefined && data.artist.trim() === '') errs.artist = '艺术家不能为空字符串'
  if (data.album !== undefined && data.album.trim() === '') errs.album = '专辑不能为空字符串'
  if (data.year !== undefined && data.year !== null) {
    if (typeof data.year !== 'number' || !Number.isInteger(data.year)) errs.year = '年份须为整数'
    else if (data.year < 1000 || data.year > 9999) errs.year = '年份范围 1000–9999'
  }
  if (data.genre !== undefined && data.genre && data.genre.length > MAX_FIELD_LEN.genre)
    errs.genre = `流派最多 ${MAX_FIELD_LEN.genre} 字`
  return errs
}

// ─── 子组件 ──────────────────────────────────────────────────

interface CoverSectionProps {
  song: Song
  onChange: (coverPath: string | null) => void
  /** 保存失败时向面板 Toast 上报原因（此前静默失败，用户无从得知被拒原因） */
  onError?: (message: string) => void
}

function CoverSection({ song, onChange, onError }: CoverSectionProps) {
  // 封面路径直接由 props 初始化（面板每次打开都会重新挂载）
  const [coverSrc, setCoverSrc] = useState<string | null>(song.cover ?? null)
  const [uploading, setUploading] = useState(false)

  const handleUpload = async () => {
    // 扩展名「不带点」：主进程 fs:open-files 已做归一化兜底，但此处按 Electron
    // 对话框规范直接写不带点形式（*.jpg），与主进程 COVER_IMAGE_EXTS 白名单同一集合。
    // 历史缺陷：曾写 '.jpg'（带点），Windows 下拼成畸形过滤串 *..jpg，
    // 「图片」过滤器匹配不到任何文件 → 点上传选不到图，即「封面存在但不能上传」。
    const paths = await window.electronAPI.openFiles(undefined, {
      '图片': ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif'],
    })
    if (paths.length === 0) return
    setUploading(true)
    try {
      const savedPath = await window.electronAPI.saveSongCover(song.id, paths[0])
      if (savedPath) {
        setCoverSrc(savedPath)
        onChange(savedPath)
      } else {
        // 主进程拒绝（越权目录 / 非白名单格式 / 超过 20MB / 写盘失败）此前静默返回 null
        onError?.('封面保存失败：请确认图片为支持格式且小于 20MB')
      }
    } finally {
      setUploading(false)
    }
  }

  return (
    <div className="song-detail-cover" style={{ position: 'relative', width: 180, height: 180, flexShrink: 0 }}>
      <div
        role="button"
        tabIndex={0}
        aria-label="上传或更换封面"
        style={{
          width: 180,
          height: 180,
          borderRadius: 12,
          background: 'var(--bg-tertiary)',
          border: '1px solid var(--border-glass)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
          boxShadow: 'var(--shadow-glass-md)',
          cursor: 'pointer',
          transition: 'border-color var(--transition-fast), transform var(--transition-fast)',
          position: 'relative',
        }}
        onClick={handleUpload}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            void handleUpload()
          }
        }}
        onMouseEnter={(e) => {
          (e.currentTarget as HTMLDivElement).style.borderColor = 'var(--border-highlight)'
          ;(e.currentTarget as HTMLDivElement).style.transform = 'scale(1.02)'
        }}
        onMouseLeave={(e) => {
          (e.currentTarget as HTMLDivElement).style.borderColor = 'var(--border-glass)'
          ;(e.currentTarget as HTMLDivElement).style.transform = 'scale(1)'
        }}
      >
        {coverSrc ? (
          <img
            src={resolveCoverUrl(coverSrc) ?? undefined}
            alt="封面"
            style={{ width: '100%', height: '100%', objectFit: 'cover', pointerEvents: 'none' }}
            onError={(e) => {
              // 封面文件失效 / 路径无法加载时回落占位，避免破图图标
              ;(e.currentTarget as HTMLImageElement).style.display = 'none'
            }}
          />
        ) : (
          <div style={{ textAlign: 'center', color: 'var(--text-muted)' }}>
            <div style={{ lineHeight: 1, marginBottom: 8 }}><Icon name="Music" size="lg" style={{ opacity: 0.5 }} /></div>
            <div style={{ fontSize: 'var(--fs-xs)' }}>点击上传封面</div>
          </div>
        )}
        {/* hover 遮罩 */}
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background: 'var(--scrim)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            opacity: 0,
            transition: 'opacity var(--transition-fast)',
            borderRadius: 12,
            pointerEvents: 'none',
          }}
          onMouseEnter={(e) => { (e.currentTarget as HTMLDivElement).style.opacity = '1' }}
          onMouseLeave={(e) => { (e.currentTarget as HTMLDivElement).style.opacity = '0' }}
        >
          <span style={{ color: 'var(--text-on-accent)', fontSize: 'var(--fs-sm)', fontWeight: 500 }}>
            {uploading ? '处理中…' : '更换封面'}
          </span>
        </div>
      </div>
    </div>
  )
}

interface FieldProps {
  label: string
  value: string | number | undefined
  onChange: (v: string) => void
  error?: string
  type?: 'text' | 'number'
  maxLength?: number
  placeholder?: string
}

function Field({ label, value, onChange, error, type = 'text', maxLength, placeholder }: FieldProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <label style={{ fontSize: 'var(--fs-xs)', fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
        {label}
      </label>
      <input
        type={type}
        value={value ?? ''}
        maxLength={maxLength}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        style={{
          background: 'var(--glass-subtle)',
          border: `1px solid ${error ? 'var(--danger-border)' : 'var(--border-subtle)'}`,
          borderRadius: 8,
          padding: '7px 10px',
          color: 'var(--text-primary)',
          fontSize: 'var(--fs-md)',
          outline: 'none',
          transition: 'border-color var(--transition-fast)',
          fontFamily: 'inherit',
        }}
        onFocus={(e) => { (e.currentTarget as HTMLInputElement).style.borderColor = 'var(--border-highlight)' }}
        onBlur={(e) => { (e.currentTarget as HTMLInputElement).style.borderColor = error ? 'var(--danger-border)' : 'var(--border-subtle)' }}
      />
      {error && <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--danger)' }}>{error}</span>}
    </div>
  )
}

// ─── Toast ───────────────────────────────────────────────────

type ToastType = 'success' | 'error'

interface ToastProps {
  type: ToastType
  message: string
  onDismiss: () => void
}

function Toast({ type, message, onDismiss }: ToastProps) {
  useEffect(() => {
    const t = setTimeout(onDismiss, 2500)
    return () => clearTimeout(t)
  }, [onDismiss])

  const bg = type === 'success' ? 'var(--success-bg)' : 'var(--danger-bg)'
  const border = type === 'success' ? 'var(--success-border)' : 'var(--danger-border)'
  const color = type === 'success' ? 'var(--text-primary)' : 'var(--danger)'
  const icon = type === 'success' ? 'CheckCircle' : 'XCircle'

  return (
    <div
      style={{
        position: 'absolute',
        bottom: 20,
        left: '50%',
        transform: 'translateX(-50%)',
        background: bg,
        border: `1px solid ${border}`,
        borderRadius: 10,
        padding: '8px 16px',
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        color,
        fontSize: 'var(--fs-md)',
        fontWeight: 500,
        backdropFilter: 'blur(12px)',
        WebkitBackdropFilter: 'blur(12px)',
        boxShadow: 'var(--shadow-glass-md)',
        zIndex: 10,
        animation: 'slideDown 0.2s ease',
      }}
    >
      <Icon name={icon as IconName} size="sm" style={{ flexShrink: 0 }} />
      {message}
    </div>
  )
}

// ─── 主组件 ──────────────────────────────────────────────────

interface SongDetailPanelProps {
  song: Song
  onClose: () => void
}

export function SongDetailPanel({ song, onClose }: SongDetailPanelProps) {
  const updateSong = useLibraryStore((s) => s.updateSong)

  const [title, setTitle] = useState(song.title)
  const [artist, setArtist] = useState(song.artist)
  const [album, setAlbum] = useState(song.album)
  const [year, setYear] = useState<number | undefined>(song.year)
  const [genre, setGenre] = useState<string | undefined>(song.genre)
  const [cover, setCover] = useState<string | undefined>(song.cover)
  const [errors, setErrors] = useState<ValidationErrors>({})
  const [toast, setToast] = useState<{ type: ToastType; message: string } | null>(null)
  const [saving, setSaving] = useState(false)
  const titleRef = useRef<HTMLInputElement>(null)

  // 打开时聚焦标题
  useEffect(() => {
    titleRef.current?.focus()
    titleRef.current?.select()
  }, [])

  // 保存处理（需先于下方的键盘监听 effect 声明，供其引用）
  const handleSave = async () => {
    const errs = validateForm({ title, artist, album, year, genre })
    setErrors(errs)
    if (Object.keys(errs).length > 0) {
      setToast({ type: 'error', message: '请修正表单错误' })
      return
    }

    setSaving(true)
    try {
      await updateSong(song.id, {
        title: title.trim(),
        artist: artist.trim(),
        album: album.trim(),
        year: year ?? undefined,
        genre: genre?.trim() || undefined,
        cover: cover ?? undefined,
        updatedAt: Date.now(),
      })
      setToast({ type: 'success', message: '保存成功' })
      setTimeout(onClose, 600)
    } catch {
      setToast({ type: 'error', message: '保存失败，请重试' })
    } finally {
      setSaving(false)
    }
  }

  // Escape 关闭
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) handleSave()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [title, artist, album, year, genre, cover, onClose])

  const handleChangeCover = useCallback((path: string | null) => {
    setCover(path ?? undefined)
  }, [])

  return (
    <>
      {/* CSS 动画 */}
      <style>{`
        @keyframes slideDown {
          from { opacity: 0; transform: translateX(-50%) translateY(8px); }
          to   { opacity: 1; transform: translateX(-50%) translateY(0); }
        }
        @keyframes fadeOverlay {
          from { opacity: 0; }
          to   { opacity: 1; }
        }
      `}</style>

      {/* 遮罩层 */}
      <div
        style={{
          position: 'fixed',
          inset: 0,
          background: 'var(--scrim)',
          backdropFilter: 'blur(4px)',
          WebkitBackdropFilter: 'blur(4px)',
          zIndex: 200,
          animation: 'fadeOverlay 0.18s ease',
        }}
        onClick={onClose}
      />

      {/* 面板 */}
      <div
        style={{
          position: 'fixed',
          top: '50%',
          left: '50%',
          transform: 'translate(-50%, -50%)',
          // 响应式：窄窗（<520px 视口）收窄为 94vw，避免面板溢出屏幕两侧
          width: 'min(480px, 94vw)',
          maxHeight: '85vh',
          background: 'var(--glass-panel)',
          backdropFilter: 'blur(var(--blur-lg))',
          WebkitBackdropFilter: 'blur(var(--blur-lg))',
          border: '1px solid var(--border-glass)',
          borderRadius: 16,
          boxShadow: 'var(--shadow-glass-lg)',
          zIndex: 201,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          animation: 'fadeOverlay 0.2s ease',
        }}
      >
        {/* 标题栏 */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '14px 18px 12px',
            borderBottom: '1px solid var(--border-subtle)',
            flexShrink: 0,
          }}
        >
          <span style={{ fontSize: 'var(--fs-body)', fontWeight: 600, color: 'var(--text-primary)' }}>歌曲详情</span>
          <button
            onClick={onClose}
            title="关闭"
            style={{
              background: 'none',
              border: 'none',
              cursor: 'pointer',
              color: 'var(--text-muted)',
              fontSize: 'var(--fs-xl)',
              lineHeight: 1,
              padding: '2px 6px',
              borderRadius: 6,
              transition: 'color var(--transition-fast), background var(--transition-fast)',
            }}
            onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-primary)' }}
            onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-muted)' }}
          >
            <Icon name="X" size="sm" />
          </button>
        </div>

        {/* 内容区：flex:1 + minHeight:0 使 maxHeight 约束下 overflowY 真正生效，
            内容超高时在面板内部滚动而非把底部操作栏推出 85vh 可视区 */}
        <div
          className="song-detail-content"
          style={{ display: 'flex', gap: 20, padding: '18px', overflowY: 'auto', flex: 1, minHeight: 0 }}
        >
          {/* 封面 */}
          <CoverSection song={song} onChange={handleChangeCover} onError={(msg) => setToast({ type: 'error', message: msg })} />

          {/* 字段 */}
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <Field label="标题" value={title} onChange={setTitle} error={errors.title} maxLength={MAX_FIELD_LEN.title} placeholder="歌曲标题" />
            <Field label="艺术家" value={artist} onChange={setArtist} error={errors.artist} maxLength={MAX_FIELD_LEN.artist} placeholder="艺术家名称" />
            <Field label="专辑" value={album} onChange={setAlbum} error={errors.album} maxLength={MAX_FIELD_LEN.album} placeholder="专辑名称" />
            <div style={{ display: 'flex', gap: 12 }}>
              <div style={{ flex: 1 }}>
                <Field label="发行年份" value={year} onChange={(v) => setYear(v ? Number(v) : undefined)} error={errors.year} type="number" placeholder="如：2024" maxLength={4} />
              </div>
              <div style={{ flex: 1 }}>
                <Field label="流派" value={genre} onChange={setGenre} error={errors.genre} maxLength={MAX_FIELD_LEN.genre} placeholder="如：流行" />
              </div>
            </div>

            {/* 原文件路径（只读提示） */}
            <div style={{ marginTop: 4, padding: '8px 10px', background: 'var(--glass-subtle)', borderRadius: 8, border: '1px solid var(--border-subtle)' }}>
              <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 4 }}>文件路径</div>
              <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', wordBreak: 'break-all', lineHeight: 1.4 }}>{song.path}</div>
            </div>
          </div>
        </div>

        {/* 底部操作栏 */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            gap: 10,
            padding: '12px 18px',
            borderTop: '1px solid var(--border-subtle)',
            flexShrink: 0,
          }}
        >
          <button
            onClick={onClose}
            style={{
              background: 'var(--glass-subtle)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-secondary)',
              borderRadius: 8,
              padding: '7px 16px',
              fontSize: 'var(--fs-md)',
              cursor: 'pointer',
              transition: 'all var(--transition-fast)',
            }}
            onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'var(--glass-hover)' }}
            onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'var(--glass-subtle)' }}
          >
            取消
          </button>
          <button
            onClick={handleSave}
            disabled={saving}
            style={{
              background: saving ? 'var(--text-muted)' : 'var(--accent)',
              border: 'none',
              color: 'var(--text-on-accent)',
              borderRadius: 8,
              padding: '7px 20px',
              fontSize: 'var(--fs-md)',
              fontWeight: 600,
              cursor: saving ? 'not-allowed' : 'pointer',
              opacity: saving ? 0.7 : 1,
              transition: 'all var(--transition-fast)',
              boxShadow: 'var(--shadow-accent)',
            }}
            onMouseEnter={(e) => { if (!saving) (e.currentTarget as HTMLButtonElement).style.background = 'var(--accent-hover)' }}
            onMouseLeave={(e) => { if (!saving) (e.currentTarget as HTMLButtonElement).style.background = 'var(--accent)' }}
          >
            {saving ? '保存中…' : '保存'}
          </button>
        </div>

        {/* Toast */}
        {toast && <Toast type={toast.type} message={toast.message} onDismiss={() => setToast(null)} />}
      </div>
    </>
  )
}
