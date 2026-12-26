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
import type { Song, ReleasePlatform, CoverFileInfo } from '@/types'
import { useLibraryStore } from '@/stores/libraryStore'
import { Icon, type IconName } from '@/components/Icon'
import { useEscapeClose } from '@/hooks/useEscapeClose'
import { resolveCoverUrl } from '@/utils/coverUrl'
import { analyzeSongAudio, type SongAudioAnalysis } from '@/utils/audioAnalysis'
import { PluginManager } from '@/plugins/PluginManager'
import { StatsPlugin } from '@/plugins/StatsPlugin'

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

      {/* 从图库选择：多选已有封面 → 只登记共享引用，不复制文件 */}
      {pickerOpen && (
        <div
          role="dialog"
          aria-label="从图库选择封面"
          onClick={(e) => { if (e.target === e.currentTarget) setPickerOpen(false) }}
          style={{
            position: 'fixed', inset: 0, zIndex: 320,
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
        </div>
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
        releaseDate: releaseDate ?? undefined,
        releaseCompany: releaseCompany?.trim() || undefined,
        copyright: copyright?.trim() || undefined,
        releasePlatforms: platforms
          .filter((p) => p.name.trim())
          .map((p) => ({ name: p.name.trim(), url: p.url?.trim() ? p.url.trim() : undefined })),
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

  // Escape 关闭（复用全局 useEscapeClose；handleSave 经 ref 始终取最新闭包）
  useEscapeClose(onClose)

  // Ctrl/Cmd + Enter 保存（保留在独立监听，依赖表单各字段）
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) handleSave()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
    // 显式订阅表单字段：字段变化时重挂监听以绑定最新 handleSave 闭包
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title, artist, album, year, genre, cover])

  const handleChangeCover = useCallback((path: string | null) => {
    setCover(path ?? undefined)
  }, [])

  // ===== 多平台编辑（发行平台 + 链接跳转） =====
  const handleAddPlatform = () => setPlatforms((prev) => [...prev, { name: '', url: '' }])
  const handlePlatformChange = (idx: number, field: keyof ReleasePlatform, value: string) => {
    setPlatforms((prev) => prev.map((p, i) => (i === idx ? { ...p, [field]: value } : p)))
  }
  const handleRemovePlatform = (idx: number) => setPlatforms((prev) => prev.filter((_, i) => i !== idx))

  // ===== 本机播放数据（StatsPlugin 已启用时取该歌曲统计；未启用不显示） =====
  const stats = useSongStats(song.path)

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
          background: 'var(--modal-scrim)',
          backdropFilter: 'blur(8px)',
          WebkitBackdropFilter: 'blur(8px)',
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
          // 响应式：窄窗（<540px 视口）收窄为 94vw，避免面板溢出屏幕两侧；
          // 540px 让封面 + 字段两列更舒展（旧 480px 把字段列挤到 ~244px，平台双输入行/年份流派双列触发内部横向滚动）
          width: 'min(540px, 94vw)',
          maxHeight: '85vh',
          background: 'var(--modal-surface)',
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
            内容超高时在面板内部滚动而非把底部操作栏推出 85vh 可视区；
            flexWrap + 字段列 minWidth:0：两列放不下时自动上下堆叠，且字段内部不再撑出横向滚动条 */}
        <div
          className="song-detail-content"
          style={{ display: 'flex', gap: 20, padding: '18px', overflowY: 'auto', overflowX: 'hidden', flex: 1, minHeight: 0, flexWrap: 'wrap' }}
        >
          {/* 封面 */}
          <CoverSection song={song} cover={cover ?? null} onChange={handleChangeCover} onError={(msg) => setToast({ type: 'error', message: msg })} />

          {/* 字段 */}
          <div style={{ flex: '1 1 240px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <Field label="标题" value={title} onChange={setTitle} error={errors.title} maxLength={MAX_FIELD_LEN.title} placeholder="歌曲标题" />
            <Field label="艺术家" value={artist} onChange={setArtist} error={errors.artist} maxLength={MAX_FIELD_LEN.artist} placeholder="艺术家名称" />
            <Field label="专辑" value={album} onChange={setAlbum} error={errors.album} maxLength={MAX_FIELD_LEN.album} placeholder="专辑名称" />
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 120px', minWidth: 0 }}>
                <Field label="发行年份" value={year} onChange={(v) => setYear(v ? Number(v) : undefined)} error={errors.year} type="number" placeholder="如：2024" maxLength={4} />
              </div>
              <div style={{ flex: '1 1 160px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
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
            </div>

            {/* 发行信息：发行日期 / 发行公司 / 多平台（支持链接跳转） */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>发行信息</div>
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                <div style={{ flex: '1 1 140px', minWidth: 0 }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 'var(--fs-xs)', fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>发行日期</span>
                    <input
                      type="date"
                      value={releaseDate ? new Date(releaseDate).toISOString().slice(0, 10) : ''}
                      onChange={(e) => setReleaseDate(e.target.value ? Date.parse(e.target.value + 'T00:00:00') : undefined)}
                      style={{ ...inputS, width: '100%' }}
                    />
                  </div>
                </div>
                <div style={{ flex: '1 1 140px', minWidth: 0 }}>
                  <Field label="发行公司" value={releaseCompany ?? ''} onChange={(v) => setReleaseCompany(v || undefined)} placeholder="如：环球唱片" />
                </div>
              </div>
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
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>暂无发行平台，点击「添加平台」填写（如 网易云 / QQ 音乐 / Spotify，可附链接）。</div>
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
    </>
  )
}
