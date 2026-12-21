/**
 * LyricCardModal - 歌词金句分享卡片（T25）
 *
 * 基于当前歌曲的歌词挑选金句，渲染 1080×1080 PNG 卡片并支持保存。
 * 配色跟随 settingsStore（accent / 主题明暗），与 App 外观一致。
 *
 * 保存走主进程 card:save（保存对话框落盘）；预览直接 <img src=dataURL>。
 * 浏览器模式（无 Electron 桥）降级：只预览，保存按钮提示不可用。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Song } from '@/types'
import type { LyricLine } from '@/parsers/LyricParser'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUIStore } from '@/stores/uiStore'
import { pickQuoteLines, renderLyricCard } from '@/utils/lyricCard'
import { FX_MODES, FX_LABELS, type FxMode } from '@/components/views/visualizerFx'
import { Icon } from '@/components/Icon'

interface LyricCardModalProps {
  song: Song
  lines: LyricLine[]
  onClose: () => void
}

/** 按主题明暗给出的卡片背景与文本色（与深色/浅色外观口径一致） */
function cardColors(theme: string): { bgFrom: string; bgTo: string; textPrimary: string; textSecondary: string } {
  if (theme === 'light') {
    return { bgFrom: '#f5f5fb', bgTo: '#e7e5f7', textPrimary: '#1c1830', textSecondary: '#6a6680' }
  }
  return { bgFrom: '#0f0e1a', bgTo: '#1b1830', textPrimary: '#f3f1ff', textSecondary: '#9a95b8' }
}

export function LyricCardModal({ song, lines, onClose }: LyricCardModalProps) {
  const accentColor = useSettingsStore((s) => s.accentColor)
  const theme = useSettingsStore((s) => s.theme)
  const spectrumMode = useUIStore((s) => s.spectrumMode)
  const [saving, setSaving] = useState(false)
  const [savedMsg, setSavedMsg] = useState<string | null>(null)
  /** T12：卡片背景是否用可视化效果渲染（默认跟随当前播放模式） */
  const [fxEnabled, setFxEnabled] = useState(true)
  const [fxMode, setFxMode] = useState<FxMode>(spectrumMode)

  // 金句行（按启发式挑选）
  const quoteIdx = useMemo(() => pickQuoteLines(lines, 4), [lines])
  const quoteLines = useMemo(
    () => quoteIdx.map((i) => lines[i]?.text ?? '').filter((t) => t.trim() !== ''),
    [quoteIdx, lines],
  )

  // canvas 渲染卡片（歌词/歌曲信息/背景效果变化时重算）
  const dataUrl = useMemo(() => {
    if (quoteLines.length === 0) return ''
    const c = cardColors(theme)
    return renderLyricCard({
      quoteLines,
      title: song.title,
      artist: song.artist,
      album: song.album,
      accent: accentColor,
      bgFrom: c.bgFrom,
      bgTo: c.bgTo,
      textPrimary: c.textPrimary,
      textSecondary: c.textSecondary,
      backgroundFx: fxEnabled ? fxMode : undefined,
    })
  }, [quoteLines, song.title, song.artist, song.album, accentColor, theme, fxEnabled, fxMode])

  // 生成失败 / 空卡片 → 不渲染模态主体（让调用方隐藏按钮逻辑判断）
  const handleSave = useCallback(async () => {
    if (!dataUrl || saving) return
    setSaving(true)
    setSavedMsg(null)
    try {
      if (typeof window === 'undefined' || !window.electronAPI?.saveLyricCard) {
        setSavedMsg('保存不可用（非桌面环境）')
        return
      }
      const path = await window.electronAPI.saveLyricCard(dataUrl)
      setSavedMsg(path ? `已保存：${path}` : '已取消保存')
    } finally {
      setSaving(false)
    }
  }, [dataUrl, saving])

  // Escape 关闭
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onClose])

  if (quoteLines.length === 0 || !dataUrl) {
    // 没有可用歌词时不显示卡片（调用方应据此隐藏入口）
    return null
  }

  const closeBtn = {
    position: 'absolute', top: 12, right: 12,
    background: 'none', border: 'none', cursor: 'pointer',
    color: 'var(--text-muted)', display: 'flex', padding: 4, borderRadius: 6,
  } as const

  // 经 Portal 挂到 document.body：模态 position:fixed 若在 Shell 的 .view-enter
  //（will-change:transform）祖先内，该祖先会成为 fixed 定位基准，歌词页滚动后模态被推出视野。
  // 挂 body 后以视口为基准，任何滚动/视图切换下都可见。
  const modal = (
    <div
      role="dialog"
      aria-label="歌词金句分享卡片"
      style={{
        position: 'fixed', inset: 0, zIndex: 2000,
        background: 'var(--scrim, rgba(0,0,0,0.6))',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        padding: 20,
      }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div
        style={{
          width: 'min(480px, 92vw)',
          background: 'var(--bg-panel, var(--glass))',
          border: '1px solid var(--border)',
          borderRadius: 14,
          boxShadow: '0 24px 64px rgba(0,0,0,0.5)',
          overflow: 'hidden',
          position: 'relative',
          display: 'flex', flexDirection: 'column',
        }}
      >
        {/* 头部 */}
        <div style={{
          display: 'flex', alignItems: 'center', gap: 8,
          padding: '14px 16px', borderBottom: '1px solid var(--border)',
        }}>
          <Icon name="Share2" size="sm" style={{ color: 'var(--accent)' }} />
          <span style={{ flex: 1, fontSize: 'var(--fs-md)', fontWeight: 600 }}>生成歌词金句卡片</span>
          <button onClick={onClose} aria-label="关闭卡片预览" style={closeBtn}>
            <Icon name="X" size="sm" />
          </button>
        </div>

        {/* 卡片预览（等比缩放展示 1080 方图） */}
        <div style={{ padding: 16, display: 'flex', justifyContent: 'center' }}>
          <img
            src={dataUrl}
            alt={`${song.title} 歌词卡片`}
            style={{
              width: '100%', maxWidth: 380, aspectRatio: '1 / 1',
              objectFit: 'cover', borderRadius: 10,
              border: '1px solid var(--border-subtle)',
              boxShadow: '0 8px 24px rgba(0,0,0,0.35)',
            }}
          />
        </div>

        {/* T12：卡片背景可选「可视化效果」渲染 */}
        <div style={{
          display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
          padding: '10px 16px', border: '1px solid var(--border-subtle)',
          borderTop: 'none',
        }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={fxEnabled}
              onChange={(e) => setFxEnabled(e.target.checked)}
              style={{ width: 14, height: 14, accentColor: 'var(--accent)' }}
            />
            用可视化效果做背景
          </label>
          <select
            value={fxMode}
            disabled={!fxEnabled}
            onChange={(e) => setFxMode(e.target.value as FxMode)}
            aria-label="背景可视化效果"
            style={{
              flex: 1, minWidth: 120, padding: '5px 8px', borderRadius: 8, fontSize: 'var(--fs-xs)',
              background: 'var(--glass-base)', color: fxEnabled ? 'var(--text-primary)' : 'var(--text-muted)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            {FX_MODES.map((m) => (
              <option key={m} value={m}>{FX_LABELS[m].label}</option>
            ))}
          </select>
        </div>

        {/* 底部操作 */}
        <div style={{
          display: 'flex', alignItems: 'center', gap: 10,
          padding: '12px 16px', borderTop: '1px solid var(--border)',
        }}>
          <span style={{ flex: 1, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
            {savedMsg ?? `已挑选 ${quoteLines.length} 句金句`}
          </span>
          <button onClick={() => void handleSave()} disabled={saving} style={{
            display: 'flex', alignItems: 'center', gap: 6,
            padding: '8px 14px', borderRadius: 8,
            border: '1px solid var(--accent)',
            background: 'var(--accent)', color: 'var(--text-on-accent, #fff)',
            cursor: saving ? 'not-allowed' : 'pointer',
            opacity: saving ? 0.6 : 1, fontSize: 'var(--fs-sm)', fontWeight: 500,
          }}>
            <Icon name={saving ? 'Loader' : 'Download'} size="xs" style={saving ? { animation: 'spin 1s linear infinite' } : undefined} />
            {saving ? '保存中…' : '保存为图片'}
          </button>
        </div>
      </div>
      <style>{`@keyframes spin { to { transform: rotate(360deg) } }`}</style>
    </div>
  )
  return createPortal(modal, document.body)
}

export default LyricCardModal
