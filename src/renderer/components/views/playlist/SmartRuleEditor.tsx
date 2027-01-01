/**
 * SmartRuleEditor - 智能歌单规则编辑器（新建 / 编辑双模式，弹窗）
 *
 * 复用 libraryFilter 的全量筛选维度（格式 / 时长 / 年份 / 歌词 / 发行公司 / 发行时间 /
 * 发行平台 / 流派 / 艺术家 / 文件夹）+ 排序维度（最近播放 / 标题 / 时长 / 艺术家）+ 可选上限。
 * 下拉与文件夹选项从当前曲库派生；实时预览命中数与前 3 首；
 * 提交前经 validateSmartRule 校验（区间倒置 / 非法上限等直接提示，不落库）。
 *
 * 浮层统一走 Modal 原语（Portal 到 body + Esc 关闭 + 统一 zIndex）。
 */
import React, { useMemo, useState } from 'react'
import type { Song } from '@/types'
import type { SmartRule, SmartSortKey } from '@/types/playlist'
import type { LibraryFilter, FolderFilterOption } from '@/utils/libraryFilter'
import { OTHER_FOLDER, deriveFilterOptions, deriveFolderOptions, activeFilterCount } from '@/utils/libraryFilter'
import {
  SMART_SORT_KEYS,
  SMART_SORT_LABELS,
  formatRuleDate,
  validateSmartRule,
} from '@/utils/smartRule'
import { deriveSmartSongs, lyricStatusFromExistence } from '@/services/smartPlaylist'
import { useLibraryStore } from '@/stores/libraryStore'
import { Icon } from '@/components/Icon'
import { Modal } from '@/components/Modal'

interface SmartRuleEditorProps {
  /** 当前曲库全量（用于派生下拉选项 + 预览命中） */
  allSongs: Song[]
  /** 最近播放序（songId→时间戳）；预览 recent 排序用 */
  recentOrder?: Map<string, number>
  /** 已配置的音乐文件夹（文件夹维度选项 + OTHER_FOLDER 判断） */
  folderRoots?: string[]
  /** 编辑模式回填：歌单名称（仅展示） */
  initialName?: string
  /** 编辑模式回填：已有规则；缺省 = 新建模式 */
  initialRule?: SmartRule
  /** 提交（可能是异步落库）；抛错时在弹窗内展示原因并保持打开 */
  onSubmit: (name: string, rule: SmartRule) => Promise<void> | void
  onClose: () => void
}

/** 各维度下拉的选项来源（从曲库派生，去重排序） */
type FilterOptions = ReturnType<typeof deriveFilterOptions>

/** 无损格式集合（预设用，仅启用曲库中实际存在的） */
const LOSSLESS_FORMATS = new Set([
  'flac', 'wav', 'ape', 'aiff', 'aif', 'aifc', 'dsf', 'dff', 'alac', 'mka',
  'wv', 'tak', 'tta',
])

/** 10 维编辑器的本地草稿态（全字段可选，未填 = 不过滤） */
interface RuleDraft {
  name: string
  folder: string
  formats: string[]
  artist: string
  genre: string
  releaseCompany: string
  releasePlatform: string
  minYear: string
  maxYear: string
  minDurationSec: string
  maxDurationSec: string
  minReleaseDate: string
  maxReleaseDate: string
  hasLyric: boolean
  noLyric: boolean
  sort: SmartSortKey
  limit: string
}

function emptyDraft(name = ''): RuleDraft {
  return {
    name,
    folder: '',
    formats: [],
    artist: '',
    genre: '',
    releaseCompany: '',
    releasePlatform: '',
    minYear: '',
    maxYear: '',
    minDurationSec: '',
    maxDurationSec: '',
    minReleaseDate: '',
    maxReleaseDate: '',
    hasLyric: false,
    noLyric: false,
    sort: 'recent',
    limit: '',
  }
}

function draftFromRule(name: string, rule?: SmartRule): RuleDraft {
  const d = emptyDraft(name)
  if (!rule) return d
  const f = rule.filter ?? {}
  d.folder = f.folder ?? ''
  d.formats = f.formats ? [...f.formats] : []
  d.artist = f.artist ?? ''
  d.genre = f.genre ?? ''
  d.releaseCompany = f.releaseCompany ?? ''
  d.releasePlatform = f.releasePlatform ?? ''
  d.minYear = f.minYear !== undefined ? String(f.minYear) : ''
  d.maxYear = f.maxYear !== undefined ? String(f.maxYear) : ''
  d.minDurationSec = f.minDurationSec !== undefined ? String(f.minDurationSec) : ''
  d.maxDurationSec = f.maxDurationSec !== undefined ? String(f.maxDurationSec) : ''
  d.minReleaseDate = f.minReleaseDate !== undefined ? formatRuleDate(f.minReleaseDate) : ''
  d.maxReleaseDate = f.maxReleaseDate !== undefined ? formatRuleDate(f.maxReleaseDate) : ''
  d.hasLyric = !!f.hasLyric
  d.noLyric = !!f.noLyric
  d.sort = rule.sort ?? 'recent'
  d.limit = rule.limit !== undefined ? String(rule.limit) : ''
  return d
}

/** 数字字段：空串 → undefined；非法文本 → NaN（交给 validateSmartRule 报错） */
function rawNumber(v: string): number | undefined {
  const t = v.trim()
  if (t === '') return undefined
  const n = Number(t)
  return Number.isFinite(n) ? n : NaN
}

/** 日期输入（YYYY-MM-DD，本地时区）→ epoch ms；结束日期取当天 23:59:59.999 以包含当日 */
function parseDateInput(v: string, endOfDay = false): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v.trim())
  if (!m) return undefined
  const d = endOfDay
    ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999)
    : new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return Number.isNaN(d.getTime()) ? undefined : d.getTime()
}

/** 草稿 → LibraryFilter；safe 模式把非法数字丢弃（仅供预览） */
function filterFromDraft(draft: RuleDraft, safe: boolean): LibraryFilter {
  const num = (v: string): number | undefined => {
    const n = rawNumber(v)
    if (n === undefined) return undefined
    return safe && Number.isNaN(n) ? undefined : n
  }
  const filter: LibraryFilter = {
    folder: draft.folder || undefined,
    formats: draft.formats.length > 0 ? draft.formats : undefined,
    artist: draft.artist || undefined,
    genre: draft.genre || undefined,
    releaseCompany: draft.releaseCompany || undefined,
    releasePlatform: draft.releasePlatform || undefined,
    minYear: num(draft.minYear),
    maxYear: num(draft.maxYear),
    minDurationSec: num(draft.minDurationSec),
    maxDurationSec: num(draft.maxDurationSec),
    minReleaseDate: parseDateInput(draft.minReleaseDate),
    maxReleaseDate: parseDateInput(draft.maxReleaseDate, true),
    hasLyric: draft.hasLyric || undefined,
    noLyric: draft.noLyric || undefined,
  }
  return filter
}

export function SmartRuleEditor({
  allSongs,
  recentOrder,
  folderRoots = [],
  initialName = '',
  initialRule,
  onSubmit,
  onClose,
}: SmartRuleEditorProps) {
  const isEdit = initialRule !== undefined
  const lyricExistence = useLibraryStore((s) => s.lyricExistence)
  const options: FilterOptions = useMemo(() => deriveFilterOptions(allSongs), [allSongs])
  const folderOptions: FolderFilterOption[] = useMemo(
    () => deriveFolderOptions(allSongs, folderRoots),
    [allSongs, folderRoots],
  )
  const [draft, setDraft] = useState<RuleDraft>(() => draftFromRule(initialName, initialRule))
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const patch = (p: Partial<RuleDraft>) => {
    setError(null)
    setDraft((d) => ({ ...d, ...p }))
  }

  /** 实时预览：当前草稿规则命中的歌曲（前 3 首标题） */
  const preview = useMemo(() => {
    const rule: SmartRule = {
      filter: filterFromDraft(draft, true),
      sort: draft.sort,
      limit: undefined,
    }
    const hits = deriveSmartSongs(allSongs, rule, recentOrder, folderRoots, lyricStatusFromExistence(lyricExistence))
    return { count: hits.length, top: hits.slice(0, 3).map((s) => s.title) }
  }, [draft, allSongs, recentOrder, folderRoots, lyricExistence])

  const activeDims = activeFilterCount(filterFromDraft(draft, true))
  const canSubmit = draft.name.trim().length > 0 && !submitting

  /** 预设模板：保留名称，覆盖筛选/排序条件 */
  const presets: Array<{ label: string; apply: () => Partial<RuleDraft> }> = [
    {
      label: '最近播放 TOP 50',
      apply: () => ({ ...emptyDraft(), sort: 'recent', limit: '50' }),
    },
    {
      label: '有歌词',
      apply: () => ({ ...emptyDraft(), hasLyric: true, sort: 'title' }),
    },
    {
      label: '高时长（≥5 分钟）',
      apply: () => ({ ...emptyDraft(), minDurationSec: '300', sort: 'duration' }),
    },
    {
      label: '无损格式',
      apply: () => ({
        ...emptyDraft(),
        formats: options.formats.filter((f) => LOSSLESS_FORMATS.has(f)),
        sort: 'title',
      }),
    },
  ]

  const applyPreset = (p: { apply: () => Partial<RuleDraft> }) => {
    setError(null)
    setDraft((d) => {
      const next = { ...emptyDraft(d.name), ...p.apply() }
      return { ...next, name: d.name }
    })
  }

  const handleSubmit = async () => {
    if (submitting) return
    const name = draft.name.trim()
    if (!name) {
      setError('歌单名称不能为空')
      return
    }
    const rawRule: SmartRule = {
      filter: filterFromDraft(draft, false),
      sort: draft.sort,
      limit: rawNumber(draft.limit),
    }
    const check = validateSmartRule(rawRule)
    if (!check.ok) {
      setError(check.errors.join('；'))
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      await onSubmit(name, check.rule)
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败，请重试')
    } finally {
      setSubmitting(false)
    }
  }

  const inputStyle: React.CSSProperties = {
    width: '100%', padding: '5px 8px', borderRadius: 6,
    border: '1px solid var(--border-subtle)', background: 'var(--glass-subtle)',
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
    <Modal
      onClose={onClose}
      ariaLabel={isEdit ? '编辑智能歌单规则' : '新建智能歌单'}
      zIndex={1500}
      panelStyle={{
        width: 'min(460px, 94vw)',
        maxHeight: '88vh',
        overflowY: 'auto',
        background: 'var(--glass-panel)',
        border: '1px solid var(--border-glass)',
        borderRadius: 14,
        boxShadow: 'var(--shadow-glass-lg)',
      }}
    >
      {/* 头部 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '14px 18px', borderBottom: '1px solid var(--border-subtle)' }}>
        <Icon name="Sparkles" size="sm" style={{ color: 'var(--accent)' }} />
        <span style={{ flex: 1, fontSize: 'var(--fs-md)', fontWeight: 600, color: 'var(--text-primary)' }}>
          {isEdit ? '编辑智能歌单规则' : '新建智能歌单'}
        </span>
        <button onClick={onClose} aria-label="关闭" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', display: 'flex', padding: 4, borderRadius: 6 }}>
          <Icon name="X" size="sm" />
        </button>
      </div>

      <div style={{ padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: 14 }}>
        {/* 名称 */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <label style={labelStyle}>名称</label>
          <input
            value={draft.name}
            onChange={(e) => patch({ name: e.target.value })}
            placeholder="智能歌单名称（必填）"
            style={{ ...inputStyle, opacity: isEdit ? 0.7 : 1 }}
            disabled={isEdit}
            title={isEdit ? '重命名请双击左侧歌单名' : undefined}
            autoFocus={!isEdit}
          />
        </div>

        {/* 预设模板（新建时提供） */}
        {!isEdit && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
            <span style={labelStyle}>预设</span>
            {presets.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => applyPreset(p)}
                style={{
                  padding: '2px 8px', borderRadius: 10, fontSize: 'var(--fs-xs)',
                  border: '1px solid var(--border-subtle)', background: 'transparent',
                  color: 'var(--text-secondary)', cursor: 'pointer',
                }}
              >{p.label}</button>
            ))}
            <button
              type="button"
              onClick={() => patch(emptyDraft(draft.name))}
              style={{
                padding: '2px 8px', borderRadius: 10, fontSize: 'var(--fs-xs)',
                border: '1px dashed var(--border-subtle)', background: 'transparent',
                color: 'var(--text-muted)', cursor: 'pointer',
              }}
            >清空条件</button>
          </div>
        )}

        {/* 文件夹（与音乐库筛选同口径：含 OTHER_FOLDER「其他导入」） */}
        {folderOptions.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <label style={labelStyle}>文件夹</label>
            <select
              value={draft.folder}
              onChange={(e) => patch({ folder: e.target.value })}
              style={inputStyle}
              aria-label="筛选文件夹"
            >
              <option value="">全部</option>
              {folderOptions.map((opt) => (
                <option key={opt.folder} value={opt.folder === OTHER_FOLDER ? OTHER_FOLDER : opt.folder}>
                  {opt.label}（{opt.count}）
                </option>
              ))}
            </select>
          </div>
        )}

        {/* 格式（多选 chip） */}
        {options.formats.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={labelStyle}>格式（多选）</span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {options.formats.map((fmt) => {
                const on = draft.formats.includes(fmt)
                return (
                  <button key={fmt} type="button" onClick={() => toggleFormat(fmt)} style={{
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

        {/* 发行时间范围（与音乐库 LibraryFilter min/maxReleaseDate 同口径） */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ ...labelStyle, whiteSpace: 'nowrap' }}>发行时间</span>
          <input type="date" value={draft.minReleaseDate} onChange={(e) => patch({ minReleaseDate: e.target.value })} style={{ ...inputStyle, flex: 1 }} aria-label="发行时间起" />
          <span style={{ color: 'var(--text-muted)' }}>–</span>
          <input type="date" value={draft.maxReleaseDate} onChange={(e) => patch({ maxReleaseDate: e.target.value })} style={{ ...inputStyle, flex: 1 }} aria-label="发行时间止" />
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
              {SMART_SORT_KEYS.map((key) => <option key={key} value={key}>{SMART_SORT_LABELS[key]}</option>)}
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
          {preview.top.length > 0 && (
            <div style={{ marginTop: 4, color: 'var(--text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              前 {preview.top.length} 首：{preview.top.join(' / ')}
            </div>
          )}
        </div>

        {/* 校验 / 提交错误 */}
        {error && (
          <div role="alert" style={{ fontSize: 'var(--fs-xs)', color: 'var(--danger)', background: 'var(--glass-subtle)', borderRadius: 8, padding: '7px 10px', border: '1px solid var(--danger)' }}>
            {error}
          </div>
        )}
      </div>

      {/* 底部操作 */}
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '12px 18px', borderTop: '1px solid var(--border-subtle)' }}>
        <button type="button" onClick={onClose} style={{ padding: '7px 16px', borderRadius: 8, border: '1px solid var(--border-subtle)', background: 'var(--glass-subtle)', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 'var(--fs-sm)' }}>取消</button>
        <button
          type="button"
          onClick={() => void handleSubmit()}
          disabled={!canSubmit}
          style={{
            padding: '7px 18px', borderRadius: 8, border: 'none',
            background: canSubmit ? 'var(--accent)' : 'var(--text-muted)',
            color: 'var(--text-on-accent, #fff)', cursor: canSubmit ? 'pointer' : 'not-allowed',
            fontWeight: 600, fontSize: 'var(--fs-sm)', opacity: canSubmit ? 1 : 0.5,
          }}
        >{submitting ? '保存中…' : isEdit ? '保存规则' : '创建智能歌单'}</button>
      </div>
    </Modal>
  )
}

export default SmartRuleEditor
