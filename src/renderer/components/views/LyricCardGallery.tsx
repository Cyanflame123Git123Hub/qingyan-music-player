/**
 * LyricCardGallery - 歌词卡记录页
 *
 * 「歌词」页第三个 tab：列出历史生成的歌词金句卡片。
 * 记录只存元数据（金句 / 歌曲信息 / 配色 / 背景效果），不存 PNG：
 * 点击某条时按记录参数重新渲染 1080×1080 卡片，可再次保存为图片或删除记录。
 *
 * 数据源：LyricCardService（Dexie），挂载时加载最新记录。
 */

import { useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { LyricCardRecord } from '@/types'
import { getLyricCardDimensions, lyricCardColors, renderLyricCard } from '@/utils/lyricCard'
import { loadCoverImage, resolveCoverUrl } from '@/utils/coverUrl'
import { getLyricCardService } from '@/services/LyricCardService'
import { FX_LABELS, type FxMode } from '@/components/views/visualizerFx'
import { useEscapeClose } from '@/hooks/useEscapeClose'
import { err } from '@/utils/helpers'
import { Icon } from '@/components/Icon'

/** 卡片类型标签：与生成弹窗的类型命名保持一致（旧记录无 kind 时按 animated 推断） */
const KIND_LABELS: Record<'static' | 'animated' | 'live' | 'video', string> = {
  static: '静态卡',
  animated: '动图卡',
  live: '实况图',
  video: '短视频',
}

/** 生成时间展示：本地 年-月-日 时:分（记录量级不大，列表内直接格式化） */
function formatTime(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function LyricCardGallery() {
  const [records, setRecords] = useState<LyricCardRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [preview, setPreview] = useState<LyricCardRecord | null>(null)

  // 挂载时读全部记录（tab 每次切回都会重新挂载，天然拿到最新生成结果）
  useEffect(() => {
    let cancelled = false
    getLyricCardService()
      .getAll()
      .then((list) => {
        if (cancelled) return
        setRecords(list)
        setLoading(false)
      })
      .catch((e) => {
        err('[LyricCardGallery] load failed:', e)
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [])

  // 搜索：歌曲 / 歌手 / 专辑 / 金句正文，同一口径不区分大小写
  const list = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return records
    return records.filter((r) =>
      [r.title, r.artist, r.album ?? '', r.quoteLines.join(' ')]
        .some((t) => t.toLowerCase().includes(q)),
    )
  }, [records, query])

  const handleDelete = useCallback(async (id: string) => {
    try {
      await getLyricCardService().remove(id)
      setRecords((prev) => prev.filter((r) => r.id !== id))
      setPreview((p) => (p && p.id === id ? null : p))
    } catch (e) {
      err('[LyricCardGallery] delete failed:', e)
    }
  }, [])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* 工具栏：搜索 + 计数 */}
      <div style={{
        padding: '12px 20px',
        borderBottom: '1px solid var(--border)',
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        flexWrap: 'wrap',
        flexShrink: 0,
      }}>
        <div style={{ position: 'relative', flex: 1, minWidth: 200 }}>
          <Icon name="Search" size="xs" style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', opacity: 0.5, pointerEvents: 'none', color: 'var(--text-muted)' }} />
          <input
            className="search-input has-icon"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索歌曲 / 歌手 / 金句…"
            aria-label="搜索歌词卡"
            style={{ width: '100%' }}
          />
        </div>
        <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
          共 {list.length} 张
        </span>
      </div>

      {/* 记录列表 */}
      <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
        {loading ? (
          <div style={{ textAlign: 'center', padding: '60px 20px', color: 'var(--text-muted)' }}>
            <Icon name="Loader" size="xl" style={{ opacity: 0.4, animation: 'spin 1s linear infinite' }} />
          </div>
        ) : list.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '60px 20px', color: 'var(--text-muted)' }}>
            <Icon name="Image" size="xl" style={{ opacity: 0.4 }} />
            <p style={{ marginTop: 12 }}>{query ? '没有匹配的歌词卡' : '还没有生成过歌词卡'}</p>
            <p style={{ fontSize: 'var(--fs-sm)', marginTop: 6 }}>
              播放一首歌后，在歌词页点击「金句卡片」生成
            </p>
          </div>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ position: 'sticky', top: 0, background: 'var(--glass-panel)' }}>
                <Th>金句</Th>
                <Th style={{ width: '22%' }}>歌曲</Th>
                <Th style={{ width: '24%' }}>金句分析</Th>
                <Th style={{ width: 150 }}>生成时间</Th>
                <Th style={{ width: 120, textAlign: 'right' }}>操作</Th>
              </tr>
            </thead>
            <tbody>
              {list.map((r) => (
                <tr key={r.id} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                  <td style={{ ...cellStyle, maxWidth: 360 }}>
                    <button
                      onClick={() => setPreview(r)}
                      title="预览歌词卡"
                      aria-label={`预览 ${r.title} 歌词卡`}
                      style={{ ...iconBtn, color: 'var(--accent)' }}
                    ><Icon name="Maximize2" size="xs" /></button>
                    <div style={{ display: 'inline-block', verticalAlign: 'middle', maxWidth: 'calc(100% - 32px)' }}>
                      <div style={{
                        fontSize: 'var(--fs-md)', fontWeight: 500,
                        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                      }}>{r.quoteLines[0] ?? ''}</div>
                      {r.quoteLines.length > 1 && (
                        <div style={{
                          fontSize: 'var(--fs-xs)', color: 'var(--text-muted)',
                          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                        }}>{r.quoteLines.slice(1).join(' / ')}</div>
                      )}
                    </div>
                  </td>
                  <td style={cellStyle}>
                    <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.title}</div>
                    <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {r.artist}{r.album && r.album !== r.title ? ` · ${r.album}` : ''}
                    </div>
                  </td>
                  <td style={cellStyle}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 'var(--fs-xs)', color: r.random ? 'var(--text-muted)' : 'var(--text-secondary)', maxWidth: '100%' }}>
                      <Icon name={r.random ? 'Shuffle' : 'Sparkles'} size="xs" style={{ flexShrink: 0, color: r.random ? 'var(--text-muted)' : 'var(--accent)' }} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.analysis}>{r.analysis}</span>
                    </span>
                  </td>
                  <td style={{ ...cellStyle, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                    {formatTime(r.createdAt)}
                  </td>
                  <td style={{ ...cellStyle, textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <button onClick={() => setPreview(r)} style={{ ...rowBtn, color: 'var(--accent)' }} title="预览 / 保存">
                      <Icon name="Eye" size="xs" /> 预览
                    </button>
                    <button
                      onClick={() => void handleDelete(r.id)}
                      aria-label={`删除 ${r.title} 的歌词卡记录`}
                      style={{ ...rowBtn, color: 'var(--danger)' }}
                      title="删除记录"
                    >
                      <Icon name="Trash2" size="xs" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* 预览模态：按记录参数重新渲染卡片 */}
      {preview && (
        <CardPreview
          record={preview}
          onClose={() => setPreview(null)}
          onDelete={() => void handleDelete(preview.id)}
        />
      )}
      <style>{`@keyframes spin { to { transform: rotate(360deg) } }`}</style>
    </div>
  )
}

/* ===== 预览模态 ===== */

interface CardPreviewProps {
  record: LyricCardRecord
  onClose: () => void
  onDelete: () => void
}

function CardPreview({ record, onClose, onDelete }: CardPreviewProps) {
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [coverState, setCoverState] = useState<{ url: string; img: HTMLImageElement } | null>(null)
  const coverUrl = resolveCoverUrl(record.cover)

  // 重绘封面底图：与生成弹窗一样预加载后同步传入 renderLyricCard；连同 URL 一起记避免串图
  useEffect(() => {
    if (!coverUrl) {
      const id = setTimeout(() => setCoverState(null), 0)
      return () => clearTimeout(id)
    }
    return loadCoverImage(
      coverUrl,
      (img) => setCoverState({ url: coverUrl, img }),
      () => setCoverState(null),
    )
  }, [coverUrl])
  const coverImage = coverState?.url === coverUrl ? coverState.img : null

  // 记录只存参数：预览时按同一配色 / 背景效果重绘，避免持久化数 MB PNG
  const dataUrl = useMemo(() => {
    const c = lyricCardColors(record.theme)
    return renderLyricCard({
      quoteLines: record.quoteLines,
      title: record.title,
      artist: record.artist,
      album: record.album,
      accent: record.accent,
      bgFrom: c.bgFrom,
      bgTo: c.bgTo,
      textPrimary: c.textPrimary,
      textSecondary: c.textSecondary,
      backgroundFx: record.fxMode as FxMode | undefined,
      coverAsBg: record.coverAsBg && coverImage !== null,
      fxBlend: record.fxBlend,
      size: (record.size ?? '1:1') as import('@/utils/lyricCard').LyricCardSizeId,
    }, { coverImage })
  }, [record, coverImage])

  const dims = getLyricCardDimensions(record.size)
  const bgLabel = [
    record.coverAsBg && coverImage ? '封面底图' : null,
    record.fxMode ? FX_LABELS[record.fxMode as FxMode]?.label ?? record.fxMode : null,
  ].filter(Boolean).join(' + ') || '纯渐变'

  const handleSave = useCallback(async () => {
    if (!dataUrl || saving) return
    setSaving(true)
    setMsg(null)
    try {
      if (typeof window === 'undefined' || !window.electronAPI?.saveLyricCard) {
        setMsg('保存不可用（非桌面环境）')
        return
      }
      const path = await window.electronAPI.saveLyricCard(dataUrl)
      setMsg(path ? `已保存：${path}` : '已取消保存')
    } finally {
      setSaving(false)
    }
  }, [dataUrl, saving])

  useEscapeClose(onClose)

  const modal = (
    <div
      role="dialog"
      aria-label="歌词卡记录预览"
      style={{
        position: 'fixed', inset: 0, zIndex: 2000,
        background: 'var(--modal-scrim)',
        backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        padding: 20,
      }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div style={{
        width: 'min(480px, 92vw)',
        background: 'var(--modal-surface)',
        border: '1px solid var(--border-glass)',
        borderRadius: 14,
        boxShadow: 'var(--shadow-glass-lg)',
        overflow: 'hidden',
        display: 'flex', flexDirection: 'column',
      }}>
        {/* 头部 */}
        <div style={{
          display: 'flex', alignItems: 'center', gap: 8,
          padding: '14px 16px', borderBottom: '1px solid var(--border)',
        }}>
          <Icon name="Image" size="sm" style={{ color: 'var(--accent)' }} />
          <span style={{ flex: 1, minWidth: 0, fontSize: 'var(--fs-md)', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {record.title} — {record.artist}
          </span>
          <button onClick={onClose} aria-label="关闭预览" style={{
            background: 'none', border: 'none', cursor: 'pointer',
            color: 'var(--text-muted)', display: 'flex', padding: 4, borderRadius: 6,
          }}>
            <Icon name="X" size="sm" />
          </button>
        </div>

        {/* 卡片 */}
        <div style={{ padding: 16, display: 'flex', justifyContent: 'center' }}>
          {dataUrl ? (
            <img
              src={dataUrl}
              alt={`${record.title} 歌词卡片`}
              style={{
                ...(dims.height >= dims.width
                  ? { height: 330, width: 'auto' }
                  : { width: '100%', maxWidth: 380, height: 'auto' }),
                maxWidth: '100%', objectFit: 'contain', borderRadius: 10,
                border: '1px solid var(--border-subtle)',
                boxShadow: '0 8px 24px var(--shadow-deep)',
              }}
            />
          ) : (
            <div style={{ padding: 40, color: 'var(--text-muted)', fontSize: 'var(--fs-sm)' }}>卡片渲染失败</div>
          )}
        </div>

        {/* 记录信息：金句分析 + 背景效果 */}
        <div style={{
          display: 'flex', alignItems: 'center', gap: 6,
          padding: '0 16px 10px', fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)',
        }}>
          <Icon name={record.random ? 'Shuffle' : 'Sparkles'} size="xs" style={{ flexShrink: 0, color: record.random ? 'var(--text-muted)' : 'var(--accent)' }} />
          <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={record.analysis}>
            {record.analysis}
          </span>
          <span style={{ flexShrink: 0, color: 'var(--text-muted)' }}>
            {KIND_LABELS[record.kind ?? (record.animated ? 'animated' : 'static')]} · {record.size ?? '1:1'} · {bgLabel}
          </span>
        </div>

        {/* 底部操作：再次保存 / 删除记录 */}
        <div style={{
          display: 'flex', alignItems: 'center', gap: 10,
          padding: '12px 16px', borderTop: '1px solid var(--border)',
        }}>
          <span style={{ flex: 1, minWidth: 0, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {msg ?? `${formatTime(record.createdAt)} 生成`}
          </span>
          <button onClick={onDelete} style={{
            display: 'flex', alignItems: 'center', gap: 5,
            padding: '7px 12px', borderRadius: 8,
            border: '1px solid var(--border-subtle)', background: 'transparent',
            color: 'var(--danger)', cursor: 'pointer', fontSize: 'var(--fs-sm)',
          }}>
            <Icon name="Trash2" size="xs" /> 删除
          </button>
          <button onClick={() => void handleSave()} disabled={saving || !dataUrl} style={{
            display: 'flex', alignItems: 'center', gap: 6,
            padding: '8px 14px', borderRadius: 8,
            border: '1px solid var(--accent)',
            background: 'var(--accent)', color: 'var(--text-on-accent, #fff)',
            cursor: saving ? 'not-allowed' : 'pointer',
            opacity: saving || !dataUrl ? 0.6 : 1, fontSize: 'var(--fs-sm)', fontWeight: 500,
          }}>
            <Icon name={saving ? 'Loader' : 'Download'} size="xs" style={saving ? { animation: 'spin 1s linear infinite' } : undefined} />
            {saving ? '保存中…' : '保存为图片'}
          </button>
        </div>
      </div>
    </div>
  )
  return createPortal(modal, document.body)
}

/* ===== 行内样式（与歌词库列表同一口径） ===== */

const cellStyle: CSSProperties = {
  padding: '8px 12px',
  fontSize: 'var(--fs-md)',
  color: 'var(--text-primary)',
}
const iconBtn: CSSProperties = {
  background: 'transparent',
  border: 'none',
  cursor: 'pointer',
  padding: 4,
  borderRadius: 6,
  marginRight: 6,
  display: 'inline-flex',
  verticalAlign: 'middle',
}
const rowBtn: CSSProperties = {
  background: 'transparent',
  border: '1px solid var(--border-subtle)',
  borderRadius: 6,
  color: 'var(--text-secondary)',
  cursor: 'pointer',
  fontSize: 'var(--fs-xs)',
  padding: '4px 8px',
  marginLeft: 6,
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
}

function Th({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  return (
    <th style={{
      padding: '8px 12px',
      fontSize: 'var(--fs-xs)',
      fontWeight: 600,
      color: 'var(--text-muted)',
      textAlign: 'left',
      borderBottom: '1px solid var(--border)',
      ...style,
    }}>{children}</th>
  )
}

export default LyricCardGallery
