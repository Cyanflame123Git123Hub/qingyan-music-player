/**
 * SmartRuleEditor - 智能歌单全 8 维规则编辑器（弹窗）
 *
 * 复用 libraryFilter 的筛选维度（格式/时长/年份/歌词/发行公司/发行时间/发行平台/流派/艺术家）
 * + 排序维度（最近播放/标题/时长/艺术家）+ 可选上限，构建 SmartRule。
 * 下拉选项经 deriveFilterOptions 从当前曲库派生；实时预览命中数（deriveSmartSongs 长度）。
 *
 * 手动歌单入口不变；本组件只服务"新建智能歌单"。
 */
import React, { useMemo, useState } from 'react'
import type { Song } from '@/types'
import type { SmartRule, SmartSortKey } from '@/types/playlist'
import type { LibraryFilter } from '@/utils/libraryFilter'
import { deriveFilterOptions, activeFilterCount } from '@/utils/libraryFilter'
import { deriveSmartSongs } from '@/services/smartPlaylist'
import { Icon } from '@/components/Icon'

interface SmartRuleEditorProps {
  /** 当前曲库全量（用于派生下拉选项 + 预览命中数） */
  allSongs: Song[]
  /** 最近播放序（songId→时间戳）；预览 recent 排序用 */
  recentOrder?: Map<string, number>
  onClose: () => void
  onCreate: (name: string, rule: SmartRule) => void
}

/** 各维度下拉的选项来源（从曲库派生，去重排序） */
type FilterOptions = ReturnType<typeof deriveFilterOptions>

const SORT_OPTIONS: Array<{ key: SmartSortKey; label: string }> = [
  { key: 'recent', label: '最近播放' },
  { key: 'title', label: '标题' },
  { key: 'duration', label: '时长' },
  { key: 'artist', label: '艺术家' },
]

/** 8 维编辑器的本地草稿态（全字段可选，未填 = 不过滤） */
interface RuleDraft {
  name: string
  formats: string[]
  artist: string
  genre: string
  releaseCompany: string
  releasePlatform: string
  minYear: string
  maxYear: string
  minDurationSec: string
  maxDurationSec: string
  hasLyric: boolean
  noLyric: boolean
  sort: SmartSortKey
  limit: string
}

function emptyDraft(): RuleDraft {
  return {
    name: '', formats: [], artist: '', genre: '', releaseCompany: '', releasePlatform: '',
    minYear: '', maxYear: '', minDurationSec: '', maxDurationSec: '',
    hasLyric: false, noLyric: false, sort: 'recent', limit: '',
  }
}

/** 数字字段解析：空串 → undefined；非法 → undefined */
function numOrNull(v: string): number | undefined {
  const t = v.trim()
  if (t === '') return undefined
  const n = Number(t)
  return Number.isFinite(n) ? n : undefined
}

export function SmartRuleEditor({ allSongs, recentOrder, onClose, onCreate }: SmartRuleEditorProps) {
  const options: FilterOptions = useMemo(() => deriveFilterOptions(allSongs), [allSongs])
  const [draft, setDraft] = useState<RuleDraft>(emptyDraft)

  const patch = (p: Partial<RuleDraft>) => setDraft((d) => ({ ...d, ...p }))

  /** 实时预览：当前草稿规则命中的歌曲数 */
  const preview: { filter: LibraryFilter; count: number } = useMemo(() => {
    const filter: LibraryFilter = {
      formats: draft.formats.length ? draft.formats : undefined,
      artist: draft.artist || undefined,
      genre: draft.genre || undefined,
      releaseCompany: draft.releaseCompany || undefined,
      releasePlatform: draft.releasePlatform || undefined,
      minYear: numOrNull(draft.minYear),
      maxYear: numOrNull(draft.maxYear),
      minDurationSec: numOrNull(draft.minDurationSec),
      maxDurationSec: numOrNull(draft.maxDurationSec),
      hasLyric: draft.hasLyric || undefined,
      noLyric: draft.noLyric || undefined,
    }
    const rule: SmartRule = { filter, sort: draft.sort, limit: numOrNull(draft.limit) }
    return { filter, count: deriveSmartSongs(allSongs, rule, recentOrder).length }
  }, [draft, allSongs, recentOrder])

  const activeDims = activeFilterCount(preview.filter)
  const canCreate = draft.name.trim().length > 0

  const handleCreate = () => {
    if (!canCreate) return
    onCreate(draft.name.trim(), { filter: preview.filter, sort: draft.sort, limit: numOrNull(draft.limit) })
    onClose()
  }

  const inputStyle: React.CSSProperties = {
    width: '100%', padding: '5px 8px', borderRadius: 6,
    border: '1px solid var(--border-subtle)', background: 'var(--glass-subtle)',
    // 不屏蔽 outline：下拉框/输入框沿用 index.css 的 :focus-visible 焦点环
    color: 'var(--text-primary)', fontSize: 'var(--fs-xs)',
  }
  const labelStyle: React.CSSProperties = {
    fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', fontWeight: 600,
  }
  const cellStyle: React.CSSProperties = { minWidth: 0 }

  const toggleFormat = (fmt: string) => {
    const cur = draft.formats
    patch({ formats: cur.includes(fmt) ? cur.filter((x) => x !== fmt) : [...cur, fmt] })
  }

  return (
    <div
      role="dialog"
      aria-label="新建智能歌单"
      style={{ position: 'fixed', inset: 0, zIndex: 2000, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--scrim)', padding: 20 }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div style={{ width: 'min(420px, 94vw)', maxHeight: '86vh', overflowY: 'auto', background: 'var(--glass-panel)', border: '1px solid var(--border-glass)', borderRadius: 14, boxShadow: 'var(--shadow-glass-lg)' }}>
        {/* 头部 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '14px 18px', borderBottom: '1px solid var(--border-subtle)' }}>
          <Icon name="Sparkles" size="sm" style={{ color: 'var(--accent)' }} />
          <span style={{ flex: 1, fontSize: 'var(--fs-md)', fontWeight: 600, color: 'var(--text-primary)' }}>新建智能歌单</span>
          <button onClick={onClose} aria-label="关闭" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', display: 'flex', padding: 4, borderRadius: 6 }}>
            <Icon name="X" size="sm" />
          </button>
        </div>

        <div style={{ padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* 名称 */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <label style={labelStyle}>名称</label>
            <input value={draft.name} onChange={(e) => patch({ name: e.target.value })} placeholder="智能歌单名称（必填）" style={inputStyle} autoFocus />
          </div>

          {/* 格式（多选 chip） */}
          {options.formats.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={labelStyle}>格式（多选）</span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {options.formats.map((fmt) => {
                  const on = draft.formats.includes(fmt)
                  return (
                    <button key={fmt} onClick={() => toggleFormat(fmt)} style={{
                      padding: '2px 8px', borderRadius: 10, fontSize: 'var(--fs-xs)', textTransform: 'uppercase',
                      border: `1px solid ${on ? 'var(--border-accent)' : 'var(--border-subtle)'}`,
                      background: on ? 'var(--accent-light)' : 'transparent',
                      color: on ? 'var(--accent)' : 'var(--text-secondary)', cursor: 'pointer',
                    }}>{fmt}</button>
                  )
                })}
              </div>
            </div>
          )}

          {/* 下拉维度 */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            {options.artists.length > 0 && (
              <div style={cellStyle}>
                <label style={labelStyle}>艺术家</label>
                <select value={draft.artist} onChange={(e) => patch({ artist: e.target.value })} style={inputStyle} aria-label="筛选艺术家">
                  <option value="">全部</option>
                  {options.artists.map((a) => <option key={a} value={a}>{a}</option>)}
                </select>
              </div>
            )}
            {options.genres.length > 0 && (
              <div style={cellStyle}>
                <label style={labelStyle}>流派</label>
                <select value={draft.genre} onChange={(e) => patch({ genre: e.target.value })} style={inputStyle} aria-label="筛选流派">
                  <option value="">全部</option>
                  {options.genres.map((g) => <option key={g} value={g}>{g}</option>)}
                </select>
              </div>
            )}
            {options.releaseCompanies.length > 0 && (
              <div style={cellStyle}>
                <label style={labelStyle}>发行公司</label>
                <select value={draft.releaseCompany} onChange={(e) => patch({ releaseCompany: e.target.value })} style={inputStyle} aria-label="筛选发行公司">
                  <option value="">全部</option>
                  {options.releaseCompanies.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
            )}
            {options.releasePlatforms.length > 0 && (
              <div style={cellStyle}>
                <label style={labelStyle}>发行平台</label>
                <select value={draft.releasePlatform} onChange={(e) => patch({ releasePlatform: e.target.value })} style={inputStyle} aria-label="筛选发行平台">
                  <option value="">全部</option>
                  {options.releasePlatforms.map((p) => <option key={p} value={p}>{p}</option>)}
                </select>
              </div>
            )}
          </div>

          {/* 年份范围 */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={labelStyle}>年份</span>
            <input value={draft.minYear} onChange={(e) => patch({ minYear: e.target.value })} placeholder="起" inputMode="numeric" style={{ ...inputStyle, flex: 1 }} aria-label="年份起" />
            <span style={{ color: 'var(--text-muted)' }}>–</span>
            <input value={draft.maxYear} onChange={(e) => patch({ maxYear: e.target.value })} placeholder="止" inputMode="numeric" style={{ ...inputStyle, flex: 1 }} aria-label="年份止" />
          </div>

          {/* 时长范围 */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={labelStyle}>时长(s)</span>
            <input value={draft.minDurationSec} onChange={(e) => patch({ minDurationSec: e.target.value })} placeholder="最短" inputMode="numeric" style={{ ...inputStyle, flex: 1 }} aria-label="最短时长" />
            <span style={{ color: 'var(--text-muted)' }}>–</span>
            <input value={draft.maxDurationSec} onChange={(e) => patch({ maxDurationSec: e.target.value })} placeholder="最长" inputMode="numeric" style={{ ...inputStyle, flex: 1 }} aria-label="最长时长" />
          </div>

          {/* 歌词 */}
          <div style={{ display: 'flex', gap: 12 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
              <input type="checkbox" checked={draft.hasLyric} onChange={(e) => patch({ hasLyric: e.target.checked, noLyric: e.target.checked ? false : draft.noLyric })} style={{ width: 13, height: 13, accentColor: 'var(--accent)' }} />
              有歌词
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
              <input type="checkbox" checked={draft.noLyric} onChange={(e) => patch({ noLyric: e.target.checked, hasLyric: e.target.checked ? false : draft.hasLyric })} style={{ width: 13, height: 13, accentColor: 'var(--accent)' }} />
              无歌词
            </label>
          </div>

          {/* 排序 + 上限 */}
          <div style={{ display: 'flex', gap: 8 }}>
            <div style={{ flex: 1 }}>
              <label style={labelStyle}>排序</label>
              <select value={draft.sort} onChange={(e) => patch({ sort: e.target.value as SmartSortKey })} style={inputStyle} aria-label="派生排序">
                {SORT_OPTIONS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
              </select>
            </div>
            <div style={{ flex: 1 }}>
              <label style={labelStyle}>上限（首，可空）</label>
              <input value={draft.limit} onChange={(e) => patch({ limit: e.target.value })} placeholder="不限" inputMode="numeric" style={inputStyle} aria-label="歌曲上限" />
            </div>
          </div>

          {/* 预览 */}
          <div style={{ fontSize: 'var(--fs-xs)', color: activeDims > 0 ? 'var(--accent)' : 'var(--text-muted)', background: 'var(--glass-subtle)', borderRadius: 8, padding: '8px 10px', border: `1px solid ${activeDims > 0 ? 'var(--border-accent)' : 'var(--border-subtle)'}` }}>
            命中 <strong style={{ color: 'var(--accent)' }}>{preview.count}</strong> 首
            {activeDims > 0 ? ` · 已启用 ${activeDims} 维筛选` : ' · 全曲库（未启用筛选）'}
            {draft.sort === 'recent' ? ' · 按最近播放排序' : ''}
          </div>
        </div>

        {/* 底部操作 */}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '12px 18px', borderTop: '1px solid var(--border-subtle)' }}>
          <button onClick={onClose} style={{ padding: '7px 16px', borderRadius: 8, border: '1px solid var(--border-subtle)', background: 'var(--glass-subtle)', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 'var(--fs-sm)' }}>取消</button>
          <button
            onClick={handleCreate}
            disabled={!canCreate}
            style={{
              padding: '7px 18px', borderRadius: 8, border: 'none',
              background: canCreate ? 'var(--accent)' : 'var(--text-muted)',
              color: 'var(--text-on-accent, #fff)', cursor: canCreate ? 'pointer' : 'not-allowed',
              fontWeight: 600, fontSize: 'var(--fs-sm)', opacity: canCreate ? 1 : 0.5,
            }}
          >创建智能歌单</button>
        </div>
      </div>
    </div>
  )
}

export default SmartRuleEditor
