/**
 * SongDetailPanel - 歌曲元数据编辑面板
 *
 * 入口收敛在「歌曲详情」视图内；原流派自动分析已升级为全量标签分析，
 * 支持回填识别出的元数据字段，全部标签明细在歌曲详情页展示。
 *
 * 功能：
 * - 封面图片上传/预览/更换（JPG/PNG）
 * - 元数据编辑（标题、艺术家、专辑、年份、流派）
 * - 全量文件标签自动分析 + 一键回填可识别字段
 * - 表单验证 + 保存反馈
 * - 键盘快捷键（Ctrl+Enter 保存，Escape 取消）
 */

import { useState, useCallback, useRef, useEffect } from 'react'
import { createPortal } from 'react-dom'
import type { Song, ReleasePlatform, CoverFileInfo, CopyrightRecord, LicensingContract, InfringementReport } from '@/types'
import { useLibraryStore } from '@/stores/libraryStore'
import { Icon, type IconName } from '@/components/Icon'
import { Modal } from '@/components/Modal'
import { useEscapeClose } from '@/hooks/useEscapeClose'
import { resolveCoverUrl } from '@/utils/coverUrl'
import { analyzeSongAudio, type SongAudioAnalysis } from '@/utils/audioAnalysis'
import { invalidateLyricText } from '@/services/LyricCache'
import { PluginManager } from '@/plugins/PluginManager'
import { StatsPlugin } from '@/plugins/StatsPlugin'
import { applyPlatformUrl, parseReleaseDateTag } from '../../../shared/releasePlatform'
import type { ReleaseMetadataSuggestion } from '@/types/api'

// ─── 附件 / 日期小工具 ────────────────────────────────────────

/** 取路径扩展名（小写，含点）；无扩展名返回 ''。用于按源文件真实类型命名附件，避免图片被存成 .pdf */
function extOf(filePath: string): string {
  const m = /\.[A-Za-z0-9]+$/.exec(filePath)
  return m ? m[0].toLowerCase() : ''
}

/** epoch ms → `<input type="date">` 的本地 YYYY-MM-DD（勿用 toISOString：那是 UTC 日期，UTC+8 下会少一天） */
function toDateInputValue(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** `<input type="date">` 的值 → 本地时区当日零点 epoch ms；空串 / 非法返回 undefined */
function parseDateInputValue(value: string): number | undefined {
  if (!value) return undefined
  const ms = Date.parse(value + 'T00:00:00')
  return Number.isFinite(ms) ? ms : undefined
}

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
  /** 当前封面（受控）：主封面在「封面（多）」里被更换时，顶部预览需同步刷新 */
  cover: string | null
  onChange: (coverPath: string | null) => void
  /** 保存失败时向面板 Toast 上报原因（此前静默失败，用户无从得知被拒原因） */
  onError?: (message: string) => void
}

function CoverSection({ song, cover, onChange, onError }: CoverSectionProps) {
  const [uploading, setUploading] = useState(false)
  /** 封面 hover 状态由父级承载：遮罩自身 pointerEvents: none，无法接管 mouseenter */
  const [coverHover, setCoverHover] = useState(false)
  /** 加载失败的封面路径（换图后自动恢复显示，避免一次失败后永久占位） */
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const coverSrc = cover ?? null
  const showImage = coverSrc !== null && failedSrc !== coverSrc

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
    <div style={{ position: 'relative', width: 180, height: 180, flexShrink: 0 }}>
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
          setCoverHover(true)
          ;(e.currentTarget as HTMLDivElement).style.borderColor = 'var(--border-highlight)'
          ;(e.currentTarget as HTMLDivElement).style.transform = 'scale(1.02)'
        }}
        onMouseLeave={(e) => {
          setCoverHover(false)
          ;(e.currentTarget as HTMLDivElement).style.borderColor = 'var(--border-glass)'
          ;(e.currentTarget as HTMLDivElement).style.transform = 'scale(1)'
        }}
      >
        {showImage ? (
          <img
            src={resolveCoverUrl(coverSrc) ?? undefined}
            alt="封面"
            style={{ width: '100%', height: '100%', objectFit: 'cover', pointerEvents: 'none' }}
            onError={() => setFailedSrc(coverSrc)}
            onLoad={() => setFailedSrc(null)}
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
            opacity: coverHover ? 1 : 0,
            transition: 'opacity var(--transition-fast)',
            borderRadius: 12,
            pointerEvents: 'none',
          }}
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

/** 表单字段标签统一样式（Field 与日期字段共用，保持「标签在上、输入在下」一致） */
const fieldLabelS: React.CSSProperties = {
  fontSize: 'var(--fs-xs)',
  fontWeight: 600,
  color: 'var(--text-muted)',
  textTransform: 'uppercase',
  letterSpacing: '0.06em',
}

function Field({ label, value, onChange, error, type = 'text', maxLength, placeholder }: FieldProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
      <label style={fieldLabelS}>{label}</label>
      <input
        type={type}
        value={value ?? ''}
        maxLength={maxLength}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        style={{
          width: '100%',
          minWidth: 0,
          boxSizing: 'border-box',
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

// ─── 多封面管理 ─────────────────────────────────────────────

/**
 * MultiCoverSection - 一首歌曲的多封面管理（多图编辑 + 主图设置）。
 * 复用主进程「封面多图关联」接口：listCoversBySong / getCoverAssociations /
 * setPrimaryCover / removeCoverFromSong / addCoversToSong / openFiles，
 * 主封面变更时同步 song.cover（动态背景即刻换肤）。
 */
function MultiCoverSection({ song, onPrimaryChange }: {
  song: Song
  onPrimaryChange: (coverPath: string | null) => void
}) {
  const [covers, setCovers] = useState<CoverFileInfo[]>([])
  const [primary, setPrimary] = useState<string>('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  /** 图库选择器：可选封面（全部图库文件，已关联的已剔除） */
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerLoading, setPickerLoading] = useState(false)
  const [pickerAll, setPickerAll] = useState<CoverFileInfo[]>([])
  const [pickerSelected, setPickerSelected] = useState<string[]>([])
  const [pickerQuery, setPickerQuery] = useState('')

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const [list, assoc] = await Promise.all([
        window.electronAPI.listCoversBySong(song.id),
        window.electronAPI.getCoverAssociations(),
      ])
      setCovers(list)
      setPrimary(assoc[song.id]?.primary ?? '')
    } catch { /* 拉取失败保留现状 */ }
    finally { setLoading(false) }
  }, [song.id])

  useEffect(() => {
    // setTimeout 宏任务延迟：避免在 effect 体内同步调用 refresh()（其入口 setLoading(true) 为同步 setState）
    const id = setTimeout(() => void refresh(), 0)
    return () => clearTimeout(id)
  }, [refresh])

  const handleSetPrimary = async (file: string) => {
    if (busy || file === primary) return
    setBusy(true)
    try {
      const ok = await window.electronAPI.setPrimaryCover(song.id, file)
      if (ok) {
        setPrimary(file)
        const item = covers.find((c) => c.name === file)
        if (item) onPrimaryChange(item.path)
      }
    } finally { setBusy(false) }
  }

  const handleRemove = async (file: string) => {
    if (busy) return
    setBusy(true)
    try {
      const ok = await window.electronAPI.removeCoverFromSong(song.id, file)
      if (ok) {
        const remaining = await window.electronAPI.listCoversBySong(song.id)
        const assoc = await window.electronAPI.getCoverAssociations()
        const p = assoc[song.id]?.primary ?? ''
        const primaryItem = remaining.find((c) => c.name === p)
        onPrimaryChange(primaryItem ? primaryItem.path : null)
        await refresh()
      }
    } finally { setBusy(false) }
  }

  const handleAdd = async () => {
    if (busy) return
    setBusy(true)
    setNotice(null)
    try {
      const paths = await window.electronAPI.openFiles(undefined, {
        '图片': ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif'],
      })
      if (paths.length === 0) { setBusy(false); return }
      const res = await window.electronAPI.addCoversToSong(song.id, paths)
      if (res?.sharedWith && res.sharedWith.length > 0) {
        setNotice(`其中 ${res.sharedWith.reduce((n, e) => n + e.songIds.length, 0)} 张与其他歌曲共享，已允许关联`)
      }
      await refresh()
      // addCoversToSong 首张默认设为主封面：同步 song.cover
      const assoc = await window.electronAPI.getCoverAssociations()
      const p = assoc[song.id]?.primary ?? ''
      const list = await window.electronAPI.listCoversBySong(song.id)
      const primaryItem = list.find((c) => c.name === p)
      if (primaryItem) onPrimaryChange(primaryItem.path)
    } finally { setBusy(false) }
  }

  /** 打开「从图库选择」：拉取全部封面并剔除本歌曲已关联项（避免重复登记） */
  const openPicker = async () => {
    if (busy) return
    setBusy(true)
    setNotice(null)
    setPickerOpen(true)
    setPickerLoading(true)
    setPickerSelected([])
    setPickerQuery('')
    try {
      const all = await window.electronAPI.listCovers()
      const own = new Set(covers.map((c) => c.name))
      setPickerAll(all.filter((c) => !own.has(c.name)))
    } catch {
      setPickerAll([])
    } finally {
      setPickerLoading(false)
      setBusy(false)
    }
  }

  const togglePick = (name: string) => {
    setPickerSelected((prev) => prev.includes(name) ? prev.filter((n) => n !== name) : [...prev, name])
  }

  /** 关联图库已有封面（主进程只登记共享引用，不复制文件） */
  const handleLink = async () => {
    if (busy || pickerSelected.length === 0) return
    setBusy(true)
    try {
      const res = await window.electronAPI.linkCoversToSong(song.id, pickerSelected)
      const shared = res.sharedWith.reduce((n, e) => n + e.songIds.length, 0)
      if (res.added.length > 0) {
        setNotice(shared > 0
          ? `已关联 ${res.added.length} 张图库封面（其中 ${shared} 处为其他歌曲共享引用）`
          : `已从图库关联 ${res.added.length} 张封面`)
      } else if (res.duplicates.length > 0) {
        setNotice('所选封面均已关联到本歌曲')
      } else {
        setNotice('所选封面在磁盘上已不存在，请刷新图库后重试')
      }
      setPickerOpen(false)
      await refresh()
      if (res.primaryPath) onPrimaryChange(res.primaryPath)
    } finally { setBusy(false) }
  }

  // 选择器可见列表：按文件名过滤，最多渲染 120 张（避免大图库一次性建大量 DOM）
  const pickerKeyword = pickerQuery.trim().toLowerCase()
  const pickerVisible = (pickerKeyword
    ? pickerAll.filter((c) => c.name.toLowerCase().includes(pickerKeyword))
    : pickerAll
  ).slice(0, 120)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '10px', background: 'var(--glass-subtle)', borderRadius: 8, border: '1px solid var(--border-subtle)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{ fontSize: 'var(--fs-xs)', fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>封面（多）</span>
        <button onClick={handleAdd} disabled={busy} style={{ ...btnS, border: 'none', background: 'var(--accent-light)', color: 'var(--accent)', opacity: busy ? 0.7 : 1 }} title="为本歌曲添加多张封面">
          <Icon name="Images" size="xs" /> 添加
        </button>
        <button onClick={() => void openPicker()} disabled={busy} style={{ ...btnS, opacity: busy ? 0.7 : 1 }} title="从图库选择已有封面关联到本歌曲（不复制文件）">
          <Icon name="ImagePlus" size="xs" /> 从图库选择
        </button>
        {notice && <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)', marginLeft: 'auto' }}>{notice}</span>}
      </div>
      {loading && covers.length === 0 ? (
        <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>加载中…</div>
      ) : covers.length === 0 ? (
        <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>本歌曲暂无关联封面，点击「添加」关联多张（第一张默认为主封面）。</div>
      ) : (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {covers.map((c) => {
            const isPrimary = c.name === primary
            return (
              <div key={c.name} style={{ position: 'relative', width: 72, height: 72, borderRadius: 8, overflow: 'hidden', background: 'var(--glass-base)', border: `2px solid ${isPrimary ? 'var(--border-accent)' : 'var(--border-subtle)'}` }}>
                {resolveCoverUrl(c.path) ? (
                  <img src={resolveCoverUrl(c.path) ?? undefined} alt={c.name} loading="lazy"
                    style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
                ) : (
                  <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}><Icon name="Image" size="sm" /></div>
                )}
                {isPrimary ? (
                  <span style={{ position: 'absolute', top: 2, left: 2, width: 18, height: 18, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--scrim)', borderRadius: 4, color: 'var(--accent)' }} title="主封面"><Icon name="Star" size={12} /></span>
                ) : (
                  <button onClick={() => void handleSetPrimary(c.name)} disabled={busy} style={{ position: 'absolute', top: 2, left: 2, width: 18, height: 18, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--scrim)', borderRadius: 4, color: 'var(--text-secondary)', border: 'none', cursor: 'pointer' }} title="设为主封面">
                    <Icon name="Star" size={12} />
                  </button>
                )}
                <button onClick={() => void handleRemove(c.name)} disabled={busy} style={{ position: 'absolute', bottom: 2, right: 2, width: 18, height: 18, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--scrim)', borderRadius: 4, color: 'var(--danger)', border: 'none', cursor: 'pointer' }} title="移除">
                  <Icon name="X" size={12} />
                </button>
              </div>
            )
          })}
        </div>
      )}

      {/* 从图库选择：多选已有封面 → 只登记共享引用，不复制文件；portal 到 body 避免被编辑面板容器查询包含 */}
      {pickerOpen && typeof document !== 'undefined' && createPortal(
        <div
          role="dialog"
          aria-label="从图库选择封面"
          onClick={(e) => { if (e.target === e.currentTarget) setPickerOpen(false) }}
          style={{
            position: 'fixed', inset: 0, zIndex: 1700,
            background: 'color-mix(in srgb, var(--bg-primary) 55%, transparent)',
            backdropFilter: 'blur(4px)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}
        >
          <div style={{
            width: 'min(620px, 92vw)', maxHeight: '76vh', display: 'flex', flexDirection: 'column', gap: 10,
            background: 'var(--modal-surface)', border: '1px solid var(--border-glass)', borderRadius: 14,
            boxShadow: 'var(--shadow-glass-lg)', padding: 16,
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 'var(--fs-md)', fontWeight: 600, color: 'var(--text-primary)' }}>从图库选择封面</span>
              <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>已关联到本歌曲的封面不会重复出现</span>
              <button
                onClick={() => setPickerOpen(false)}
                aria-label="关闭图库选择"
                style={{ marginLeft: 'auto', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', display: 'flex', padding: 4, borderRadius: 6 }}
              >
                <Icon name="X" size="sm" />
              </button>
            </div>
            <input
              value={pickerQuery}
              onChange={(e) => setPickerQuery(e.target.value)}
              placeholder="按文件名过滤…"
              aria-label="过滤图库封面"
              style={{
                background: 'var(--glass-subtle)', border: '1px solid var(--border-subtle)', borderRadius: 8,
                padding: '6px 10px', color: 'var(--text-primary)', fontSize: 'var(--fs-sm)', outline: 'none',
              }}
            />
            <div style={{ flex: 1, minHeight: 120, overflowY: 'auto' }}>
              {pickerLoading ? (
                <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', padding: '12px 2px' }}>加载中…</div>
              ) : pickerVisible.length === 0 ? (
                <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', padding: '12px 2px' }}>
                  {pickerAll.length === 0 ? '图库中暂无可关联的封面，请先在「封面图库」上传' : '没有匹配的封面'}
                </div>
              ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(84px, 1fr))', gap: 8 }}>
                  {pickerVisible.map((c) => {
                    const selected = pickerSelected.includes(c.name)
                    const url = resolveCoverUrl(c.path)
                    return (
                      <button
                        key={c.name}
                        onClick={() => togglePick(c.name)}
                        aria-pressed={selected}
                        title={c.name}
                        style={{
                          position: 'relative', aspectRatio: '1 / 1', padding: 0, borderRadius: 8, overflow: 'hidden',
                          border: `2px solid ${selected ? 'var(--accent)' : 'var(--border-subtle)'}`,
                          background: 'var(--glass-base)', cursor: 'pointer',
                        }}
                      >
                        {url ? (
                          <img src={url} alt={c.name} loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
                        ) : (
                          <span style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
                            <Icon name="Image" size="sm" />
                          </span>
                        )}
                        {selected && (
                          <span style={{ position: 'absolute', top: 3, right: 3, width: 18, height: 18, borderRadius: 4, background: 'var(--accent)', color: 'var(--text-on-accent)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            <Icon name="Check" size={12} />
                          </span>
                        )}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>已选 {pickerSelected.length} 张</span>
              <button onClick={() => setPickerOpen(false)} style={{ ...btnS, marginLeft: 'auto' }}>取消</button>
              <button
                onClick={() => void handleLink()}
                disabled={pickerSelected.length === 0 || busy}
                style={{
                  ...btnS, border: 'none', background: 'var(--accent)', color: 'var(--text-on-accent)',
                  opacity: pickerSelected.length === 0 || busy ? 0.5 : 1,
                }}
              >
                关联
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}

// ─── 主组件 ──────────────────────────────────────────────────

/** 发行平台输入框通用样式（与 Field 输入框一致） */
const inputS: React.CSSProperties = {
  background: 'var(--glass-subtle)',
  border: '1px solid var(--border-subtle)',
  borderRadius: 8,
  padding: '6px 10px',
  color: 'var(--text-primary)',
  fontSize: 'var(--fs-sm)',
  outline: 'none',
  fontFamily: 'inherit',
  transition: 'border-color var(--transition-fast)',
}

/** 小工具按钮通用样式 */
const btnS: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 4,
  border: '1px solid var(--border-subtle)',
  background: 'var(--glass-subtle)',
  color: 'var(--text-secondary)',
  borderRadius: 8, padding: '6px 10px',
  cursor: 'pointer', fontSize: 'var(--fs-xs)',
  transition: 'all var(--transition-fast)',
}

/**
 * 本机播放数据钩子：从 StatsPlugin（已启用时）按 path 读取该歌曲的播放次数 / 最近播放时间。
 * 插件未启用或无记录时返回 null，调用方据此隐藏区块。
 */
function useSongStats(songPath: string): { count: number; lastPlayed: number } | null {
  const [stats, setStats] = useState<{ count: number; lastPlayed: number } | null>(null)
  useEffect(() => {
    const pm = PluginManager.getInstance()
    const plugin = pm.getPlugin<StatsPlugin>('stats')
    if (!plugin || !pm.isEnabled('stats')) return
    try {
      const all = plugin.getStats()
      const hit = all.songs.find((s) => s.path === songPath)
      // 宏任务延迟避免 effect 体内同步 setState（react-hooks/set-state-in-effect）
      const id = setTimeout(() => {
        if (hit) setStats({ count: hit.count, lastPlayed: hit.lastPlayed })
      }, 0)
      return () => clearTimeout(id)
    } catch { /* 插件未加载时忽略 */ }
    return () => setStats(null)
  }, [songPath])
  return stats
}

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
  // 全量标签自动分析（原「流派自动分析」升级）：读取头 2MB + 尾 128KB 全部标签
  const [genreAnalyzing, setGenreAnalyzing] = useState(false)
  const [genreMsg, setGenreMsg] = useState<string | null>(null)
  const [analysis, setAnalysis] = useState<SongAudioAnalysis | null>(null)
  const handleAnalyzeGenre = useCallback(async () => {
    setGenreAnalyzing(true)
    setGenreMsg(null)
    try {
      const result = await analyzeSongAudio(song)
      setAnalysis(result)
      if (result.error) {
        setGenreMsg(result.error)
        return
      }
      // L8：自动分析同步补缺真实码率/采样率（仅补缺，扫描链路不增加 I/O）
      const patch: Partial<Song> = {}
      if (song.bitrate === undefined && result.technicalParams.bitrate !== undefined) {
        patch.bitrate = result.technicalParams.bitrate
      }
      if (song.sampleRate === undefined && result.technicalParams.sampleRate !== undefined) {
        patch.sampleRate = result.technicalParams.sampleRate
      }
      if (Object.keys(patch).length > 0) await updateSong(song.id, patch)
      const g = typeof result.fields.genre === 'string' ? result.fields.genre.trim() : ''
      if (g) setGenre(g)
      setGenreMsg(
        result.tags.length > 0
          ? `已分析 ${result.tags.length} 项标签${g ? `（流派：${g}）` : ''}`
          : '文件中未发现可用标签（详情可看技术信息）',
      )
    } catch {
      setGenreMsg('文件标签分析失败')
    } finally {
      setGenreAnalyzing(false)
    }
  }, [song, updateSong])

  /** 把分析出的可识别字段回填到编辑表单（不自动保存，用户确认后点保存） */
  const handleApplyAnalysis = () => {
    if (!analysis) return
    const f = analysis.fields
    if (typeof f.title === 'string' && f.title.trim()) setTitle(f.title.trim())
    if (typeof f.artist === 'string' && f.artist.trim()) setArtist(f.artist.trim())
    if (typeof f.album === 'string' && f.album.trim()) setAlbum(f.album.trim())
    if (typeof f.year === 'number') setYear(f.year)
    if (typeof f.genre === 'string' && f.genre.trim()) setGenre(f.genre.trim())
    if (typeof f.copyright === 'string' && f.copyright.trim()) setCopyright(f.copyright.trim())
    // 仅补空字段，不覆盖用户手填的发行日期 / 发行公司
    if (releaseDate === undefined) {
      const tagDate = parseReleaseDateTag(f.releaseDate ?? f['user:release_date'])
      if (tagDate !== undefined) setReleaseDate(tagDate)
    }
    if (!releaseCompany && typeof f.publisher === 'string' && f.publisher.trim()) {
      setReleaseCompany(f.publisher.trim())
    }
    setGenreMsg('已回填识别出的字段，确认后点击保存')
  }
  const [cover, setCover] = useState<string | undefined>(song.cover)
  // 发行信息（多平台 + 链接 + 发行公司）
  const [releaseDate, setReleaseDate] = useState<number | undefined>(song.releaseDate)
  const [releaseCompany, setReleaseCompany] = useState<string | undefined>(song.releaseCompany)
  const [copyright, setCopyright] = useState<string | undefined>(song.copyright)
  const [platforms, setPlatforms] = useState<ReleasePlatform[]>(
    (song.releasePlatforms ?? []).map((p) => ({ ...p })),
  )
  // 版权记录 + 签约合同（歌曲维度内嵌，1 证书 = 1 歌；附件文件走 saveSongAttachment 复制到 userData/attachments/{songId}/）
  const [copyrightRecords, setCopyrightRecords] = useState<CopyrightRecord[]>(
    (song.copyrightRecords ?? []).map((r) => ({ ...r })),
  )
  const [licensingContracts, setLicensingContracts] = useState<LicensingContract[]>(
    (song.licensingContracts ?? []).map((c) => ({ ...c })),
  )
  const [errors, setErrors] = useState<ValidationErrors>({})
  const [toast, setToast] = useState<{ type: ToastType; message: string } | null>(null)
  const [saving, setSaving] = useState(false)
  /** 本次面板会话内被替换 / 移除的附件路径：保存成功后才回收文件，取消则保留（避免误删仍被旧记录引用的附件） */
  const pendingRemovalRef = useRef<string[]>([])
  const titleRef = useRef<HTMLInputElement>(null)

  // 打开时聚焦标题
  useEffect(() => {
    titleRef.current?.focus()
    titleRef.current?.select()
  }, [])

  /** 记录待回收的附件路径（保存成功后统一删除） */
  const scheduleRemoval = (path: string | undefined) => {
    if (path) pendingRemovalRef.current.push(path)
  }
  /** 保存成功后回收被替换 / 移除的附件文件（fire-and-forget） */
  const flushRemoval = () => {
    const paths = pendingRemovalRef.current
    pendingRemovalRef.current = []
    for (const path of paths) void window.electronAPI.removeAttachmentFile?.(path)?.catch(() => {})
  }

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
        releaseDate: releaseDate ?? undefined,
        releaseCompany: releaseCompany?.trim() || undefined,
        copyright: copyright?.trim() || undefined,
        releasePlatforms: platforms
          .filter((p) => p.name.trim())
          .map((p) => ({ name: p.name.trim(), url: p.url?.trim() ? p.url.trim() : undefined })),
        copyrightRecords: copyrightRecords
          .filter((r) => r.organization.trim())
          .map((r) => ({ ...r, organization: r.organization.trim() })),
        licensingContracts: licensingContracts
          .filter((c) => c.platform.trim())
          .map((c) => ({ ...c, platform: c.platform.trim(), updatedAt: Date.now() })),
        updatedAt: Date.now(),
      })
      flushRemoval()
      setToast({ type: 'success', message: '保存成功' })
      setTimeout(onClose, 600)
    } catch {
      setToast({ type: 'error', message: '保存失败，请重试' })
    } finally {
      setSaving(false)
    }
  }

  // 联网授权窗口：未确认前绝不发起任何网络请求；Escape 优先关闭授权窗口而非编辑面板
  const [releaseAuthOpen, setReleaseAuthOpen] = useState(false)

  // Escape 关闭（复用全局 useEscapeClose；handleSave 经 ref 始终取最新闭包）
  useEscapeClose(releaseAuthOpen ? null : onClose)

  // Ctrl/Cmd + Enter 保存（保留在独立监听，依赖表单各字段）
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !releaseAuthOpen) handleSave()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
    // 显式订阅表单字段：字段变化时重挂监听以绑定最新 handleSave 闭包
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title, artist, album, year, genre, cover, platforms, copyrightRecords, licensingContracts, releaseDate, releaseCompany, copyright, releaseAuthOpen])

  const handleChangeCover = useCallback((path: string | null) => {
    setCover(path ?? undefined)
  }, [])

  // ===== 多平台编辑（发行平台 + 链接跳转） =====
  const handleAddPlatform = () => setPlatforms((prev) => [...prev, { name: '', url: '' }])
  const handlePlatformChange = (idx: number, field: keyof ReleasePlatform, value: string) => {
    setPlatforms((prev) => prev.map((p, i) =>
      i === idx
        ? (field === 'url' ? applyPlatformUrl(p, value) : { ...p, [field]: value })
        : p,
    ))
  }
  const handleRemovePlatform = (idx: number) => setPlatforms((prev) => prev.filter((_, i) => i !== idx))

  // ===== 手动获取发行信息（链接识别平台 + 公开元数据查询 + 主进程落盘 + 用户确认） =====
  const [releaseFetching, setReleaseFetching] = useState(false)
  const [releaseSuggestion, setReleaseSuggestion] = useState<ReleaseMetadataSuggestion | null>(null)
  const [releaseInfoApplied, setReleaseInfoApplied] = useState(false)
  const [coverApplying, setCoverApplying] = useState(false)
  const [coverApplied, setCoverApplied] = useState(false)
  const [lyricApplying, setLyricApplying] = useState(false)
  const [lyricApplied, setLyricApplied] = useState(false)
  const [releaseActionMsg, setReleaseActionMsg] = useState<string | null>(null)

  /** 仅在用户于授权窗口点「确定授权」后调用；点击「获取发行信息」本身不联网 */
  const handleFetchReleaseMetadata = async () => {
    if (!window.electronAPI?.fetchReleaseMetadata) return
    const firstUrl = platforms.find((p) => p.url?.trim())?.url?.trim()
    setReleaseFetching(true)
    setReleaseSuggestion(null)
    setReleaseInfoApplied(false)
    setCoverApplied(false)
    setLyricApplied(false)
    setReleaseActionMsg(null)
    try {
      const suggestion = await window.electronAPI.fetchReleaseMetadata({
        url: firstUrl,
        title,
        artist,
        album: album.trim() || undefined,
        duration: typeof song.duration === 'number' && song.duration > 0 ? song.duration : undefined,
      })
      setReleaseSuggestion(suggestion)
    } catch {
      setReleaseSuggestion({ source: 'none', message: '获取失败，请检查网络后重试' })
    } finally {
      setReleaseFetching(false)
    }
  }
  const handleApplyReleaseSuggestion = () => {
    const s = releaseSuggestion
    if (!s) return
    if (s.releaseDate !== undefined) setReleaseDate(s.releaseDate)
    if (s.releaseCompany) setReleaseCompany(s.releaseCompany)
    if (s.platformName) {
      setPlatforms((prev) => prev.map((p) =>
        p.url?.trim() && !p.name.trim() ? { ...p, name: s.platformName! } : p,
      ))
    }
    setReleaseInfoApplied(true)
  }
  /** 封面：仅下载 Cover Art Archive 白名单 URL，落盘后复用现有封面关联流程 */
  const handleApplySuggestedCover = async () => {
    const url = releaseSuggestion?.coverUrl
    if (!url || !window.electronAPI?.downloadCoverArt || !window.electronAPI?.addCoversToSong) return
    setCoverApplying(true)
    setReleaseActionMsg(null)
    try {
      const downloaded = await window.electronAPI.downloadCoverArt(url, song.id)
      if (!downloaded) {
        setReleaseActionMsg('封面下载失败或来源校验未通过')
        return
      }
      const res = await window.electronAPI.addCoversToSong(song.id, [downloaded])
      if (!res?.added?.length) {
        setReleaseActionMsg('封面关联失败')
        return
      }
      const assoc = await window.electronAPI.getCoverAssociations()
      const primary = assoc[song.id]?.primary ?? ''
      const list = await window.electronAPI.listCoversBySong(song.id)
      const primaryItem = list.find((c) => c.name === primary)
      if (primaryItem) {
        setCover(primaryItem.path)
        await updateSong(song.id, { cover: primaryItem.path })
        // 清理下载临时文件（已复制为歌曲专有副本并登记关联）
        await window.electronAPI.deleteCover(downloaded).catch(() => false)
        setCoverApplied(true)
        setReleaseActionMsg('封面已下载并关联')
      }
    } catch {
      setReleaseActionMsg('封面应用失败，请重试')
    } finally {
      setCoverApplying(false)
    }
  }
  /** 歌词：主进程写入歌曲同目录 .lrc（已有则跳过），再关联到曲库并刷新缓存 */
  const handleApplySuggestedLyric = async () => {
    const lyrics = releaseSuggestion?.lyrics
    const text = lyrics?.synced ?? lyrics?.plain
    if (!text || !window.electronAPI?.saveFetchedLyric) return
    setLyricApplying(true)
    setReleaseActionMsg(null)
    try {
      const res = await window.electronAPI.saveFetchedLyric(song.path, text)
      if (!res) {
        setReleaseActionMsg('歌词写入失败，请检查曲库目录权限')
        return
      }
      if (res.skipped) {
        setReleaseActionMsg('歌曲目录已有 .lrc 歌词，未覆盖')
        return
      }
      await updateSong(song.id, { lyricPath: res.path })
      invalidateLyricText(res.path)
      setLyricApplied(true)
      setReleaseActionMsg('歌词已保存到歌曲目录并关联')
    } catch {
      setReleaseActionMsg('歌词应用失败，请重试')
    } finally {
      setLyricApplying(false)
    }
  }

  // ===== 版权记录 / 签约合同 CRUD（歌曲维度内嵌） =====
  const genId = () => `cert_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

  const handleAddCopyright = () => {
    setCopyrightRecords((prev) => [...prev, { id: genId(), organization: '', evidenceType: 'text', createdAt: Date.now() }])
  }
  const handleCopyrightChange = (idx: number, field: keyof CopyrightRecord, value: string | number | undefined) => {
    setCopyrightRecords((prev) => prev.map((r, i) => (i === idx ? { ...r, [field]: value } : r)))
  }
  const handleRemoveCopyright = (idx: number) => {
    scheduleRemoval(copyrightRecords[idx]?.evidencePath)
    setCopyrightRecords((prev) => prev.filter((_, i) => i !== idx))
  }
  /** 证书文件：复用歌曲附件保存机制（图片 + PDF，存 userData/attachments/{songId}/） */
  const handleUploadCertificate = async (idx: number) => {
    const paths = await window.electronAPI.openFiles(undefined, { '证书文件': ['jpg', 'jpeg', 'png', 'webp', 'pdf'] })
    if (paths.length === 0) return
    // 保留源扩展名（图片不被错存为 .pdf）；文件名带记录 id：删记录后其余记录不因下标顺移而互相覆盖
    const recId = copyrightRecords[idx]?.id ?? genId()
    const saved = await window.electronAPI.saveSongAttachment(song.id, paths[0], `版权证书_${recId}${extOf(paths[0])}`)
    if (saved) {
      const prev = copyrightRecords[idx]?.evidencePath
      if (prev && prev !== saved) scheduleRemoval(prev)
      handleCopyrightChange(idx, 'evidencePath', saved)
    }
  }

  const handleAddContract = () => {
    setLicensingContracts((prev) => [...prev, {
      id: genId(), platform: '', startDate: Date.now(), autoRenew: false, createdAt: Date.now(),
    }])
  }
  const handleContractChange = (idx: number, field: keyof LicensingContract, value: string | number | boolean | undefined) => {
    setLicensingContracts((prev) => prev.map((c, i) => (i === idx ? { ...c, [field]: value } : c)))
  }
  const handleRemoveContract = (idx: number) => {
    scheduleRemoval(licensingContracts[idx]?.fileRef)
    setLicensingContracts((prev) => prev.filter((_, i) => i !== idx))
  }
  const handleUploadContractFile = async (idx: number) => {
    const paths = await window.electronAPI.openFiles(undefined, { '合同文件': ['pdf', 'jpg', 'jpeg', 'png', 'webp'] })
    if (paths.length === 0) return
    // 同证书：保留源扩展名 + 用合同记录 id 命名，避免下标顺移/类型不符
    const recId = licensingContracts[idx]?.id ?? genId()
    const saved = await window.electronAPI.saveSongAttachment(song.id, paths[0], `签约合同_${recId}${extOf(paths[0])}`)
    if (saved) {
      const prev = licensingContracts[idx]?.fileRef
      if (prev && prev !== saved) scheduleRemoval(prev)
      handleContractChange(idx, 'fileRef', saved)
    }
  }

  // C-1：侵权取证记录（库外侵权证据；用户手动登记，软件不做自动判定）
  const [infringementReports, setInfringementReports] = useState<InfringementReport[]>([])
  const [infringementForm, setInfringementForm] = useState({ platform: '', sourceUrl: '', note: '' })
  /** 已选附件源路径：仅记录选择，复制落盘延后到「登记」时（取消 / 关闭面板不产生孤儿文件） */
  const [infringementSourcePath, setInfringementSourcePath] = useState<string | undefined>()

  // 加载该歌曲已有的取证记录（挂载时读取一次；登记 / 状态变更 / 删除后直接 setInfringementReports，
  // 避免 effect 内同步 setState 造成级联渲染）
  useEffect(() => {
    let cancelled = false
    useLibraryStore
      .getState()
      .getInfringementReportsBySong(song.id)
      .then((reports) => {
        if (!cancelled) setInfringementReports(reports)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [song.id])

  /** C-1：登记取证记录（附件此刻才复制到 attachments/{songId}/infringement/，再把返回路径写入记录） */
  const handleAddInfringementReport = async () => {
    const platform = infringementForm.platform.trim()
    if (!platform) return
    const { addInfringementReport, getInfringementReportsBySong } = useLibraryStore.getState()
    try {
      let attachmentPath: string | undefined
      if (infringementSourcePath) {
        const saved = await window.electronAPI.saveInfringementAttachment(song.id, infringementSourcePath)
        if (!saved) {
          setToast({ type: 'error', message: '证据附件保存失败（仅支持图片 / PDF，且不超过 20MB）' })
          return
        }
        attachmentPath = saved
      }
      await addInfringementReport(song.id, {
        platform,
        sourceUrl: infringementForm.sourceUrl.trim(),
        note: infringementForm.note.trim(),
        attachmentPath,
        status: 'pending',
      })
      setInfringementForm({ platform: '', sourceUrl: '', note: '' })
      setInfringementSourcePath(undefined)
      const updated = await getInfringementReportsBySong(song.id)
      setInfringementReports(updated)
    } catch {
      setToast({ type: 'error', message: '登记失败，请重试' })
    }
  }

  /** C-1：修改取证记录状态 */
  const handleInfringementStatusChange = async (report: InfringementReport, status: InfringementReport['status']) => {
    const { updateInfringementReport, getInfringementReportsBySong } = useLibraryStore.getState()
    try {
      await updateInfringementReport(report.id, { status }, report.version)
      const updated = await getInfringementReportsBySong(song.id)
      setInfringementReports(updated)
    } catch {
      setToast({ type: 'error', message: '更新失败，请重试' })
    }
  }

  /** C-1：删除取证记录 */
  const handleRemoveInfringementReport = async (report: InfringementReport) => {
    const { removeInfringementReport, getInfringementReportsBySong } = useLibraryStore.getState()
    try {
      await removeInfringementReport(report.id)
      const updated = await getInfringementReportsBySong(song.id)
      setInfringementReports(updated)
    } catch {
      setToast({ type: 'error', message: '删除失败，请重试' })
    }
  }

  /** C-1：选择取证附件（只记源路径，登记时才由主进程复制到 attachments/{songId}/infringement/） */
  const handleUploadInfringementAttachment = async () => {
    const paths = await window.electronAPI.openFiles(undefined, { '取证附件': ['jpg', 'jpeg', 'png', 'webp', 'pdf'] })
    if (paths.length === 0) return
    setInfringementSourcePath(paths[0])
  }

  // ===== 本机播放数据（StatsPlugin 已启用时取该歌曲统计；未启用不显示） =====
  const stats = useSongStats(song.path)

  // portal 到 body 并置于详情弹窗（1500）之上，避免嵌套入口被详情遮罩盖住
  const panel = (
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
          background: 'var(--modal-scrim)',
          backdropFilter: 'blur(8px)',
          WebkitBackdropFilter: 'blur(8px)',
          zIndex: 1600,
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
          // 响应式：窄窗收窄为 94vw，避免面板溢出屏幕两侧；
          // 720px：720 - 36 内边距 - 180 封面 - 20 间距 = 484px 字段列（两列字段每列约 236px），
          // 既容纳版权/取证/合同表单，又不像 820px 那样在 900px 最小主窗下几乎贴边
          width: 'min(720px, 94vw)',
          maxHeight: '86vh',
          background: 'var(--modal-surface)',
          backdropFilter: 'blur(var(--blur-lg))',
          WebkitBackdropFilter: 'blur(var(--blur-lg))',
          border: '1px solid var(--border-glass)',
          borderRadius: 16,
          boxShadow: 'var(--shadow-glass-lg)',
          zIndex: 1601,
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
          <span style={{ fontSize: 'var(--fs-body)', fontWeight: 600, color: 'var(--text-primary)' }}>编辑歌曲信息</span>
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
            内容超高时在面板内部滚动而非把底部操作栏推出 86vh 可视区；
            flexWrap + 字段列 minWidth:0：两列放不下时自动上下堆叠，且字段内部不再撑出横向滚动条 */}
        <div
          style={{ display: 'flex', gap: 20, padding: '18px', overflowY: 'auto', overflowX: 'hidden', flex: 1, minHeight: 0, flexWrap: 'wrap' }}
        >
          {/* 封面 */}
          <CoverSection song={song} cover={cover ?? null} onChange={handleChangeCover} onError={(msg) => setToast({ type: 'error', message: msg })} />

          {/* 字段 */}
          <div style={{ flex: '1 1 240px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>
            {/* 基础字段两列：标题 + 艺术家、专辑 + 发行年份，显著减少首屏滚动高度 */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
              <Field label="标题" value={title} onChange={setTitle} error={errors.title} maxLength={MAX_FIELD_LEN.title} placeholder="歌曲标题" />
              <Field label="艺术家" value={artist} onChange={setArtist} error={errors.artist} maxLength={MAX_FIELD_LEN.artist} placeholder="艺术家名称" />
              <Field label="专辑" value={album} onChange={setAlbum} error={errors.album} maxLength={MAX_FIELD_LEN.album} placeholder="专辑名称" />
              <Field label="发行年份" value={year} onChange={(v) => setYear(v ? Number(v) : undefined)} error={errors.year} type="number" placeholder="如：2024" maxLength={4} />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <Field label="流派" value={genre} onChange={setGenre} error={errors.genre} maxLength={MAX_FIELD_LEN.genre} placeholder="如：流行" />
              {/* 全量文件标签自动分析（原流派分析升级）：头 2MB + 尾 128KB */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <button
                  onClick={() => void handleAnalyzeGenre()}
                  disabled={genreAnalyzing}
                  aria-label="自动分析全部歌曲数据"
                  title="分析文件内全部标签（ID3v2 / ID3v1 / Vorbis / MP4 / APEv2）"
                  style={{
                    display: 'inline-flex', alignItems: 'center', gap: 4,
                    padding: '3px 10px', borderRadius: 6,
                    border: '1px solid var(--border-subtle)',
                    background: 'var(--glass-subtle)',
                    color: genreAnalyzing ? 'var(--text-muted)' : 'var(--text-secondary)',
                    cursor: genreAnalyzing ? 'wait' : 'pointer',
                    fontSize: 'var(--fs-xs)',
                    transition: 'color var(--transition-fast), background var(--transition-fast)',
                  }}
                  onMouseEnter={(e) => { if (!genreAnalyzing) { e.currentTarget.style.color = 'var(--accent)'; e.currentTarget.style.background = 'var(--glass-hover)' } }}
                  onMouseLeave={(e) => { if (!genreAnalyzing) { e.currentTarget.style.color = 'var(--text-secondary)'; e.currentTarget.style.background = 'var(--glass-subtle)' } }}
                >
                  <Icon name={genreAnalyzing ? 'Loader' : 'Wand2'} size="xs" />
                  {genreAnalyzing ? '分析中…' : '自动分析全部数据'}
                </button>
                {analysis && analysis.tags.length > 0 && (
                  <button onClick={handleApplyAnalysis} style={{ ...btnS, border: 'none', background: 'var(--accent-light)', color: 'var(--accent)', padding: '3px 8px' }}
                    title="将文件标签中的标题/艺术家/专辑/年份/流派/版权回填到表单">
                    回填字段
                  </button>
                )}
                {genreMsg && (
                  <span style={{
                    fontSize: 'var(--fs-xs)',
                    color: genreMsg.startsWith('已') ? 'var(--accent)' : 'var(--text-muted)',
                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                  }} title={genreMsg}>
                    {genreMsg}
                  </span>
                )}
              </div>
              {analysis && analysis.tags.length > 0 && (
                <div style={{
                  padding: '7px 9px', borderRadius: 8, background: 'var(--glass-subtle)',
                  border: '1px solid var(--border-subtle)', fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)',
                  lineHeight: 1.6,
                }}>
                  标签来源：{Array.from(new Set(analysis.tags.map((t) => t.source))).join(' + ')} · 共 {analysis.tags.length} 项（完整明细见「歌曲详情」）
                </div>
              )}
            </div>

            {/* 发行信息：发行日期 / 发行公司 / 多平台（支持链接跳转） */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>发行信息</span>
                <button
                  onClick={() => setReleaseAuthOpen(true)}
                  disabled={releaseFetching}
                  style={{ ...btnS, border: 'none', background: 'var(--glass-subtle)', opacity: releaseFetching ? 0.6 : 1 }}
                  title="需先确认联网授权才会发起请求；链接仅本地识别平台，结果需确认后应用"
                >
                  {releaseFetching ? '获取中…' : '获取发行信息'}
                </button>
              </div>
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                <div style={{ flex: '1 1 140px', minWidth: 0 }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 'var(--fs-xs)', fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>发行日期</span>
                    <input
                      type="date"
                      value={releaseDate ? toDateInputValue(releaseDate) : ''}
                      onChange={(e) => setReleaseDate(parseDateInputValue(e.target.value))}
                      style={{ ...inputS, width: '100%' }}
                    />
                  </div>
                </div>
                <div style={{ flex: '1 1 140px', minWidth: 0 }}>
                  <Field label="发行公司" value={releaseCompany ?? ''} onChange={(v) => setReleaseCompany(v || undefined)} placeholder="如：环球唱片" />
                </div>
              </div>
              {releaseSuggestion && (() => {
                const hasInfo = releaseSuggestion.releaseDate !== undefined
                  || Boolean(releaseSuggestion.releaseCompany)
                  || Boolean(releaseSuggestion.platformName)
                const lyricText = releaseSuggestion.lyrics?.synced ?? releaseSuggestion.lyrics?.plain
                const lyricPreview = lyricText
                  ? lyricText.split(/\r?\n/).slice(0, 2).join(' / ').slice(0, 100)
                  : ''
                return (
                  <div role="status" style={{
                    display: 'flex', flexDirection: 'column', gap: 6, padding: 8, borderRadius: 8,
                    background: 'var(--glass-subtle)', border: '1px solid var(--border-subtle)',
                    fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', lineHeight: 1.6,
                  }}>
                    <div>
                      {releaseSuggestion.source !== 'none' && (
                        <strong>建议值（来源：{releaseSuggestion.source === 'musicbrainz' ? 'MusicBrainz' : 'iTunes'}）：</strong>
                      )}
                      {[
                        releaseSuggestion.releaseDate !== undefined
                          ? `发行日期 ${toDateInputValue(releaseSuggestion.releaseDate)}`
                          : '未获取到发行日期',
                        releaseSuggestion.releaseCompany ? `发行公司 ${releaseSuggestion.releaseCompany}` : '',
                        releaseSuggestion.platformName ? `平台 ${releaseSuggestion.platformName}` : '',
                      ].filter(Boolean).join(' · ')}
                      {releaseSuggestion.message ? `（${releaseSuggestion.message}）` : ''}
                    </div>
                    {releaseSuggestion.coverUrl && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        {releaseSuggestion.coverPreview && (
                          <img
                            src={releaseSuggestion.coverPreview}
                            alt="封面建议"
                            style={{ width: 56, height: 56, objectFit: 'cover', borderRadius: 6, border: '1px solid var(--border-subtle)' }}
                          />
                        )}
                        <span style={{ flex: 1, minWidth: 0 }}>封面来源：Cover Art Archive</span>
                        {!coverApplied && (
                          <button
                            onClick={() => void handleApplySuggestedCover()}
                            disabled={coverApplying}
                            style={{ ...btnS, border: 'none', background: 'var(--glass-subtle)' }}
                          >
                            {coverApplying ? '下载中…' : '应用封面'}
                          </button>
                        )}
                      </div>
                    )}
                    {lyricText && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <div style={{ color: 'var(--text-muted)' }}>
                          {releaseSuggestion.lyrics?.synced ? '同步歌词（LRCLIB）' : '纯文本歌词（LRCLIB）'}：{lyricPreview}
                        </div>
                        {!lyricApplied && (
                          <button
                            onClick={() => void handleApplySuggestedLyric()}
                            disabled={lyricApplying}
                            style={{ ...btnS, alignSelf: 'flex-start', border: 'none', background: 'var(--glass-subtle)' }}
                          >
                            {lyricApplying ? '保存中…' : '保存歌词'}
                          </button>
                        )}
                      </div>
                    )}
                    {releaseActionMsg && <div style={{ color: 'var(--accent)' }}>{releaseActionMsg}</div>}
                    <div style={{ display: 'flex', gap: 6 }}>
                      {hasInfo && !releaseInfoApplied && (
                        <button
                          onClick={handleApplyReleaseSuggestion}
                          style={{ ...btnS, border: 'none', background: 'var(--accent-light)', color: 'var(--accent)' }}
                        >
                          应用发行信息
                        </button>
                      )}
                      <button
                        onClick={() => setReleaseSuggestion(null)}
                        style={{ ...btnS, border: 'none', background: 'var(--glass-subtle)' }}
                      >
                        忽略
                      </button>
                    </div>
                  </div>
                )
              })()}
              <Field label="版权来源" value={copyright ?? ''} onChange={(v) => setCopyright(v || undefined)} placeholder="如：© 2024 Universal Music" />

              {/* 发行平台（多平台，名称 + 链接，点击链接经 openExternal 跳转） */}
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                  <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>发行平台</span>
                  <button onClick={handleAddPlatform} style={{ ...btnS, border: 'none', background: 'var(--glass-subtle)' }} title="添加发行平台">
                    <Icon name="Plus" size="xs" /> 添加平台
                  </button>
                </div>
                {platforms.length === 0 ? (
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>暂无发行平台，点击「添加平台」填写（粘贴平台链接会自动识别平台名）。</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {platforms.map((p, idx) => (
                      <div key={idx} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <input value={p.name} onChange={(e) => handlePlatformChange(idx, 'name', e.target.value)} placeholder="平台名" style={{ flex: 1, minWidth: 0, ...inputS }} />
                        <input value={p.url ?? ''} onChange={(e) => handlePlatformChange(idx, 'url', e.target.value)} placeholder="https://...（可选）" style={{ flex: 1.4, minWidth: 0, ...inputS }} />
                        {p.url && /^https?:\/\//i.test(p.url) && (
                          <button onClick={() => void window.electronAPI.openExternal(p.url!)} style={{ ...btnS, border: 'none', background: 'var(--accent-light)', color: 'var(--accent)' }} title="在新浏览器打开">
                            <Icon name="ExternalLink" size="xs" />
                          </button>
                        )}
                        <button onClick={() => handleRemovePlatform(idx)} style={{ ...btnS, border: 'none', background: 'var(--glass-subtle)', color: 'var(--danger)' }} title="移除">
                          <Icon name="Trash2" size="xs" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* 版权记录（管理机构 + 登记号 + 证明类型 + 附件/链接/文本） */}
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                  <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>版权记录</span>
                  <button onClick={handleAddCopyright} style={{ ...btnS, border: 'none', background: 'var(--glass-subtle)' }} title="添加版权记录">
                    <Icon name="Plus" size="xs" /> 添加
                  </button>
                </div>
                {copyrightRecords.length === 0 ? (
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>暂无版权记录，点击「添加」填写（如 音著协登记 + 证书）。</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {copyrightRecords.map((rec, idx) => (
                      <div key={rec.id} style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 8, background: 'var(--glass-base)', borderRadius: 8, border: '1px solid var(--border-subtle)' }}>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <input value={rec.organization} onChange={(e) => handleCopyrightChange(idx, 'organization', e.target.value)} placeholder="管理机构（音著协 / GEMA…）" style={{ flex: '1 1 120px', minWidth: 0, ...inputS }} />
                          <input value={rec.registrationNo ?? ''} onChange={(e) => handleCopyrightChange(idx, 'registrationNo', e.target.value)} placeholder="登记号（可选）" style={{ flex: '1 1 100px', minWidth: 0, ...inputS }} />
                          <select value={rec.evidenceType} onChange={(e) => handleCopyrightChange(idx, 'evidenceType', e.target.value)} style={{ flex: '0 0 100px', minWidth: 0, ...inputS }}>
                            <option value="certificate">证书文件</option>
                            <option value="link">在线链接</option>
                            <option value="text">纯文本</option>
                          </select>
                          <button onClick={() => handleRemoveCopyright(idx)} style={{ ...btnS, border: 'none', background: 'var(--glass-subtle)', color: 'var(--danger)' }} title="移除"><Icon name="Trash2" size="xs" /></button>
                        </div>
                        {rec.evidenceType === 'certificate' && (
                          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                            <button onClick={() => void handleUploadCertificate(idx)} style={{ ...btnS, border: '1px solid var(--border-subtle)', background: 'var(--glass-subtle)' }}>
                              <Icon name="Paperclip" size="xs" /> {rec.evidencePath ? '已存证书（重选覆盖）' : '上传证书文件'}
                            </button>
                            {rec.evidencePath && (
                              <>
                                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{rec.evidencePath.split(/[\\/]/).pop()}</span>
                                <button onClick={() => void window.electronAPI.openAttachment?.(rec.evidencePath!)} style={{ ...btnS, border: 'none', background: 'var(--glass-subtle)', color: 'var(--accent)' }} title="用系统默认程序打开">
                                  <Icon name="ExternalLink" size="xs" />
                                </button>
                              </>
                            )}
                          </div>
                        )}
                        {rec.evidenceType === 'link' && (
                          <input value={rec.evidenceUrl ?? ''} onChange={(e) => handleCopyrightChange(idx, 'evidenceUrl', e.target.value)} placeholder="https://…" style={{ ...inputS }} />
                        )}
                        {rec.evidenceType === 'text' && (
                          <input value={rec.evidenceText ?? ''} onChange={(e) => handleCopyrightChange(idx, 'evidenceText', e.target.value)} placeholder="版权声明（如 © 2024 Universal）" style={{ ...inputS }} />
                        )}
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                          <div style={{ flex: '0 1 170px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
                            <label style={fieldLabelS}>生效日期（可选）</label>
                            <input
                              type="date"
                              value={rec.effectiveDate ? toDateInputValue(rec.effectiveDate) : ''}
                              onChange={(e) => handleCopyrightChange(idx, 'effectiveDate', parseDateInputValue(e.target.value))}
                              style={{ ...inputS, width: '100%' }}
                            />
                          </div>
                          <div style={{ flex: '1 1 120px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
                            <label style={fieldLabelS}>备注（可选）</label>
                            <input value={rec.note ?? ''} onChange={(e) => handleCopyrightChange(idx, 'note', e.target.value)} placeholder="备注（可选）" style={{ ...inputS, width: '100%' }} />
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* C-1：侵权取证记录（库外侵权证据；用户手动登记，软件不做自动判定） */}
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                  <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>侵权取证记录</span>
                  <button onClick={() => void handleAddInfringementReport()} style={{ ...btnS, border: 'none', background: 'var(--glass-subtle)' }} title="登记一条取证记录">
                    <Icon name="Plus" size="xs" /> 登记
                  </button>
                </div>
                {/* 登记表单 */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 8, background: 'var(--glass-base)', borderRadius: 8, border: '1px solid var(--border-subtle)' }}>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <input value={infringementForm.platform} onChange={(e) => setInfringementForm((f) => ({ ...f, platform: e.target.value }))} placeholder="平台（如某短视频平台）" style={{ flex: '1 1 140px', minWidth: 0, ...inputS }} />
                    <input value={infringementForm.sourceUrl} onChange={(e) => setInfringementForm((f) => ({ ...f, sourceUrl: e.target.value }))} placeholder="证据链接 https://…（可选）" style={{ flex: '1 1 160px', minWidth: 0, ...inputS }} />
                    <input value={infringementForm.note} onChange={(e) => setInfringementForm((f) => ({ ...f, note: e.target.value }))} placeholder="备注（侵权情形描述，可选）" style={{ flex: '1 1 140px', minWidth: 0, ...inputS }} />
                  </div>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <button onClick={() => void handleUploadInfringementAttachment()} style={{ ...btnS, border: '1px solid var(--border-subtle)', background: 'var(--glass-subtle)' }}>
                      <Icon name="Paperclip" size="xs" /> {infringementSourcePath ? '已选附件（重选覆盖）' : '选择证据附件'}
                    </button>
                    {infringementSourcePath && <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{infringementSourcePath.split(/[\\/]/).pop()}</span>}
                  </div>
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', opacity: 0.8 }}>
                    取证记录点「登记」即时保存（不受底部保存 / 取消影响）；附件在登记时才复制入库。
                  </div>
                </div>
                {infringementReports.length === 0 ? (
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>暂无取证记录，点击「登记」填写外部平台 / 证据链接 / 备注。</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {infringementReports.map((report) => (
                      <div key={report.id} style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 8, background: 'var(--glass-base)', borderRadius: 8, border: '1px solid var(--border-subtle)' }}>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                          <span style={{ fontSize: 'var(--fs-sm)', fontWeight: 500 }}>{report.platform}</span>
                          {report.sourceUrl && <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{report.sourceUrl}</span>}
                          <select value={report.status} onChange={(e) => void handleInfringementStatusChange(report, e.target.value as InfringementReport['status'])} style={{ ...inputS, flex: '0 0 90px' }}>
                            <option value="pending">待处理</option>
                            <option value="filed">已提交</option>
                            <option value="resolved">已解决</option>
                          </select>
                          <button onClick={() => void handleRemoveInfringementReport(report)} style={{ ...btnS, border: 'none', background: 'var(--glass-subtle)', color: 'var(--danger)' }} title="移除"><Icon name="Trash2" size="xs" /></button>
                        </div>
                        {report.note && <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{report.note}</div>}
                        {report.attachmentPath && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>附件：{report.attachmentPath.split(/[\\/]/).pop()}</span>
                            <button onClick={() => void window.electronAPI.openAttachment?.(report.attachmentPath!)} style={{ ...btnS, border: 'none', background: 'var(--glass-subtle)', color: 'var(--accent)' }} title="用系统默认程序打开">
                              <Icon name="ExternalLink" size="xs" />
                            </button>
                          </div>
                        )}
                        <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', opacity: 0.7 }}>
                          登记于 {new Date(report.createdAt).toLocaleDateString('zh-CN')}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* 签约合同（平台 + 起止 + 自动续约 + 合同号 + 附件） */}
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                  <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>签约合同</span>
                  <button onClick={handleAddContract} style={{ ...btnS, border: 'none', background: 'var(--glass-subtle)' }} title="添加签约合同">
                    <Icon name="Plus" size="xs" /> 添加
                  </button>
                </div>
                {licensingContracts.length === 0 ? (
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>暂无签约合同，点击「添加」填写（平台 + 起止日期）。</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {licensingContracts.map((c, idx) => (
                      <div key={c.id} style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 8, background: 'var(--glass-base)', borderRadius: 8, border: '1px solid var(--border-subtle)' }}>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <input value={c.platform} onChange={(e) => handleContractChange(idx, 'platform', e.target.value)} placeholder="平台名" style={{ flex: '1 1 100px', minWidth: 0, ...inputS }} />
                          <input value={c.contractNo ?? ''} onChange={(e) => handleContractChange(idx, 'contractNo', e.target.value)} placeholder="合同编号（可选）" style={{ flex: '1 1 100px', minWidth: 0, ...inputS }} />
                          <button onClick={() => handleRemoveContract(idx)} style={{ ...btnS, border: 'none', background: 'var(--glass-subtle)', color: 'var(--danger)' }} title="移除"><Icon name="Trash2" size="xs" /></button>
                        </div>
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                          <div style={{ flex: '1 1 150px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
                            <label style={fieldLabelS}>起始日期</label>
                            <input type="date" value={toDateInputValue(c.startDate)} onChange={(e) => { const ms = parseDateInputValue(e.target.value); if (e.target.value && ms !== undefined) handleContractChange(idx, 'startDate', ms) }} style={{ ...inputS, width: '100%' }} />
                          </div>
                          <div style={{ flex: '1 1 150px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
                            <label style={fieldLabelS}>结束日期（空=长期）</label>
                            <input type="date" value={toDateInputValue(c.endDate ?? 0)} onChange={(e) => handleContractChange(idx, 'endDate', parseDateInputValue(e.target.value))} style={{ ...inputS, width: '100%' }} />
                          </div>
                          <label style={{ ...fieldLabelS, display: 'inline-flex', alignItems: 'center', gap: 4, height: 32 }}>
                            <input type="checkbox" checked={c.autoRenew} onChange={(e) => handleContractChange(idx, 'autoRenew', e.target.checked)} /> 自动续约
                          </label>
                          <div style={{ flex: '1 1 120px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
                            <label style={fieldLabelS}>备注（可选）</label>
                            <input value={c.note ?? ''} onChange={(e) => handleContractChange(idx, 'note', e.target.value)} placeholder="备注（可选）" style={{ ...inputS, width: '100%' }} />
                          </div>
                        </div>
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          <button onClick={() => void handleUploadContractFile(idx)} style={{ ...btnS, border: '1px solid var(--border-subtle)', background: 'var(--glass-subtle)' }}>
                            <Icon name="Paperclip" size="xs" /> {c.fileRef ? '已附合同（重选覆盖）' : '上传合同文件'}
                          </button>
                          {c.fileRef && (
                            <>
                              <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.fileRef.split(/[\\/]/).pop()}</span>
                              <button onClick={() => void window.electronAPI.openAttachment?.(c.fileRef!)} style={{ ...btnS, border: 'none', background: 'var(--glass-subtle)', color: 'var(--accent)' }} title="用系统默认程序打开">
                                <Icon name="ExternalLink" size="xs" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* 本机播放数据（StatsPlugin 启用且该歌曲有记录时显示） */}
            {stats && (
              <div style={{ display: 'flex', gap: 12, padding: '8px 10px', background: 'var(--glass-subtle)', borderRadius: 8, border: '1px solid var(--border-subtle)' }}>
                <Icon name="BarChart3" size="sm" style={{ color: 'var(--accent)', flexShrink: 0 }} />
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>本机播放</span>
                  <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>
                    已播放 {stats.count} 次
                    {stats.lastPlayed > 0 && <span> · 最近 {new Date(stats.lastPlayed).toLocaleString('zh-CN')}</span>}
                  </span>
                </div>
              </div>
            )}

            {/* 多封面管理（多图编辑 + 主图设置）：主封面变更时同步 song.cover */}
            <MultiCoverSection
              song={song}
              onPrimaryChange={(path) => {
                setCover(path ?? undefined)
                void updateSong(song.id, { cover: path ?? undefined, updatedAt: Date.now() }).catch(() => { /* 同步失败不阻塞 */ })
              }}
            />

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

      {/* 联网授权窗口：未获用户明确确认前不发起任何请求 */}
      {releaseAuthOpen && (
        <Modal
          ariaLabel="联网获取发行信息授权"
          zIndex={1800}
          onClose={() => setReleaseAuthOpen(false)}
          panelStyle={{ width: 480, padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}
        >
          <div style={{ fontSize: 'var(--fs-md)', fontWeight: 600, color: 'var(--text-primary)' }}>
            联网获取发行信息授权
          </div>
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', lineHeight: 1.7 }}>
            仅在你点击「确定授权并开始获取」后，主进程才会发起本次查询；未授权、取消或关闭本窗口均不会发起任何请求。应用的「不联网」指不外送你的本地目录数据：本次仅发送下方公开检索词，不读取或上传本地目录结构、文件路径、音频内容与账号、曲库、播放记录。
          </div>
          <div style={{
            display: 'flex', flexDirection: 'column', gap: 6, padding: 10, borderRadius: 8,
            background: 'var(--glass-subtle)', border: '1px solid var(--border-subtle)',
            fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', lineHeight: 1.6,
          }}>
            <div><strong>查询服务：</strong>MusicBrainz / iTunes（发行日期与发行公司）、Cover Art Archive（封面建议）、LRCLIB（文本歌词建议）</div>
            <div><strong>发送内容：</strong>仅歌名、艺术家、专辑、时长（及从你填写链接中提取的 MusicBrainz ID）等公开检索词；不外送本地目录、文件路径、音频文件、账号、曲库或播放记录</div>
            <div><strong>结果处理：</strong>仅作为建议展示，需分项点击「应用发行信息」「应用封面」「保存歌词」并保存后才写入曲库</div>
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
            <button onClick={() => setReleaseAuthOpen(false)} style={btnS}>取消</button>
            <button
              onClick={() => {
                setReleaseAuthOpen(false)
                void handleFetchReleaseMetadata()
              }}
              style={{ ...btnS, border: 'none', background: 'var(--accent)', color: 'var(--text-on-accent)' }}
            >
              确定授权并开始获取
            </button>
          </div>
        </Modal>
      )}
    </>
  )

  return typeof document !== 'undefined' ? createPortal(panel, document.body) : panel
}
