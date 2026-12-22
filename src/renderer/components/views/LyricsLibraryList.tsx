/**
 * LyricsLibraryList - 全库歌词管理列表
 *
 * 在未播放（无当前歌曲）时于歌词页展示，让歌词页不再是空态：
 * - 列出全部歌曲的歌词状态（已关联 / 缺失 / 未检测），支持按名称搜索与「仅看缺失」筛选
 * - 自动关联：按「同名 .lrc」推断歌词路径（inferLyricPath）并批量探测存在性
 * - 手动关联：从磁盘挑选一个 .lrc 文件绑定到歌曲（写入 song.lyricPath）
 * - 编辑保存：模态编辑器内修改歌词，保存走 lyric:write 落盘 + updateSong
 *   记录 lyricPath，并 invalidateLyricText 让正在显示的歌词视图即时刷新
 *
 * 行高与样式复用 LibraryView 的 CSS 变量口径，视觉与其他列表一致。
 */

import { useEffect, useMemo, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import type { Song } from '@/types'
import { useLibraryStore, compareSongsByTitle } from '@/stores/libraryStore'
import { useQueueStore } from '@/stores/queueStore'
import { useAudioStore } from '@/stores/audioStore'
import { useUIStore } from '@/stores/uiStore'
import { lyricCandidatesFor } from '@/utils/inferLyricPath'
import { matchSongQuery } from '@/utils/libraryFilter'
import { formatDuration, err } from '@/utils/helpers'
import { invalidateLyricText, loadLyricText } from '@/services/LyricCache'
import { LyricSyncEngine } from '@/services/LyricSyncEngine'
import { analyzeQuoteLines } from '@/utils/lyricQuoteAnalysis'
import { LyricCardModal } from '@/components/views/LyricCardModal'
import type { LyricLine } from '@/parsers/LyricParser'
import { Icon } from '@/components/Icon'

/** 歌词状态：探测后每首歌归属其一 */
type LyricStatus = 'has' | 'missing' | 'unknown'

/**
 * T24：计算歌曲的有效歌词路径（展示 / 编辑目标）。
 * 手动关联优先；否则取「已存在」的首个推断候选（.lrc 优先于 .txt）；
 * 都没有存在时回落首选候选（同名 .lrc，供编辑器新建 / 手动关联使用）。
 * foundPath 为该歌探测命中的歌词路径（可能为 .lrc/.txt），null = 未探测到。
 */
function effectiveLyricPath(song: Song, foundPath?: string | null): string | null {
  if (song.lyricPath) return song.lyricPath
  if (foundPath) return foundPath
  const cands = lyricCandidatesFor(undefined, song.path)
  return cands.length > 0 ? cands[0] : null
}

/**
 * LyricsLibraryList - 主列表。
 * 不接 props：数据全部从 store 读取，作为歌词页无歌曲时的默认视图挂载。
 * 可选 onPlayAfter：点击某行播放后回调（父级据此切回歌词 tab，实现管理→播放闭环）。
 */
export function LyricsLibraryList({ onPlayAfter }: { onPlayAfter?: () => void } = {}) {
  const songs = useLibraryStore((s) => s.songs)
  const updateSong = useLibraryStore((s) => s.updateSong)

  const [query, setQuery] = useState('')
  const [onlyMissing, setOnlyMissing] = useState(false)
  // T24：有效歌词路径 → 是否存在（批量 stat 探测全部候选后填充；未探测完为 unknown）
  const [statusMap, setStatusMap] = useState<Map<string, LyricStatus>>(new Map())
  /** song.id → 该歌首个「存在」的歌词候选路径（编辑目标 / 徽标 tooltip） */
  const [foundPathMap, setFoundPathMap] = useState<Map<string, string>>(new Map())
  // 正在编辑歌词的歌曲（含探测命中的歌词路径，供编辑器定位实际文件）
  const [editingSong, setEditingSong] = useState<{ song: Song; foundPath: string | null } | null>(null)
  /** 歌词库行内「金句卡片」入口：加载该歌歌词后打开卡片生成器 */
  const [cardTarget, setCardTarget] = useState<{ song: Song; lines: LyricLine[] } | null>(null)

  // T24：批量探测全部歌曲的歌词候选（.lrc/.txt 多格式、多变体）存在性。
  // 任一候选存在 → has，并记录首个命中路径；全部缺失 → missing。
  useEffect(() => {
    let cancelled = false
    // 每首歌的全部候选路径（手动关联置顶），全局去重后一次批量 stat
    const perSong: Array<[string, string[]]> = Array.from(songs.values()).map((s) => [
      s.id,
      lyricCandidatesFor(s.lyricPath, s.path),
    ])
    const uniquePaths = Array.from(new Set(perSong.flatMap(([, cands]) => cands)))
    // 统一走异步 statFiles：空数组时主进程返回空 Map，结果即空 statusMap；
    // 避免在 effect 体内同步 setStatusMap（react-hooks/set-state-in-effect 判级联渲染）
    // 浏览器模式（无 Electron 桥）降级：statFiles 不可用时跳过探测，状态徽标显示「未检测」
    void window.electronAPI?.statFiles(uniquePaths)?.then((stats) => {
      if (cancelled) return
      const status = new Map<string, LyricStatus>()
      const found = new Map<string, string>()
      for (const [songId, cands] of perSong) {
        const hit = cands.find((p) => stats.get(p)?.exists === true)
        if (hit) {
          status.set(songId, 'has')
          found.set(songId, hit)
        } else if (cands.length > 0) {
          status.set(songId, 'missing')
        } else {
          status.set(songId, 'unknown') // 非受支持音频格式：无法推断候选
        }
      }
      setStatusMap(status)
      setFoundPathMap(found)
    }).catch(() => {
      // stat 通道不可用：全部标记 unknown，UI 仍可用，仅状态徽标降级为「未检测」
      if (cancelled) return
      const next = new Map<string, LyricStatus>()
      for (const [songId] of perSong) next.set(songId, 'unknown')
      setStatusMap(next)
      setFoundPathMap(new Map())
    })
    return () => { cancelled = true }
  }, [songs])

  // 排序 + 搜索 + 筛选（搜索统一走 matchSongQuery：与播放页/音乐库同一匹配口径，
  // 空词不过滤；旧数据无 searchKey 时内部 fallback 临时拼接，与入库口径一致）
  const songList = useMemo(() => {
    const all = Array.from(songs.values()).sort(compareSongsByTitle)
    let list = query.trim()
      ? all.filter((s) => matchSongQuery(s, query))
      : all
    if (onlyMissing) {
      list = list.filter((s) => statusMap.get(s.id) !== 'has')
    }
    return list
  }, [songs, query, onlyMissing, statusMap])

  const missingCount = useMemo(
    () => songList.filter((s) => statusMap.get(s.id) !== 'has').length,
    [songList, statusMap],
  )

  // 播放列表中第 index 首（与 LibraryView.playFromLibrary 同口径：队列与当前歌曲同时设置）
  const handlePlay = (index: number) => {
    if (songList.length === 0) return
    const idx = Math.min(Math.max(0, index), songList.length - 1)
    useQueueStore.getState().setQueue(songList, idx)
    useAudioStore.getState().setSong(songList[idx])
    void useAudioStore.getState().play()
    onPlayAfter?.()
  }

  // 手动关联：挑一个 .lrc / .txt 文件绑定到歌曲（持久化 lyricPath）
  const handleAssociate = async (song: Song) => {
    try {
      const picked = await window.electronAPI.openFiles(undefined, { '歌词文件': ['lrc', 'txt'] })
      const chosen = picked[0]
      if (!chosen) return
      await updateSong(song.id, { lyricPath: chosen })
      invalidateLyricText(chosen)
      // 探测新路径存在性，刷新状态徽标
      try {
        const st = await window.electronAPI.statFiles([chosen])
        setStatusMap((prev) => {
          const next = new Map(prev)
          next.set(song.id, st.get(chosen)?.exists === true ? 'has' : 'missing')
          return next
        })
      } catch { /* 状态降级，不阻断关联本身 */ }
      useUIStore.getState().pushAudioError?.(`已为《${song.title}》关联歌词`)
    } catch (e) {
      err('[LyricsLibrary] associate failed:', e)
    }
  }

  /** 歌词库直达金句卡片：按有效歌词路径加载并解析，无有效金句时给出提示 */
  const handleOpenCard = async (song: Song) => {
    const path = effectiveLyricPath(song, foundPathMap.get(song.id))
    if (!path || statusMap.get(song.id) !== 'has') {
      useUIStore.getState().pushAudioError?.(`《${song.title}》暂无可用歌词，无法生成金句卡片`)
      return
    }
    try {
      const text = await loadLyricText(path)
      const engine = new LyricSyncEngine()
      if (text) engine.loadFromLRC(text)
      const lines = engine.getLines()
      if (analyzeQuoteLines(lines, 4).indexes.length === 0) {
        useUIStore.getState().pushAudioError?.(`《${song.title}》未分析出可用金句`)
        return
      }
      setCardTarget({ song, lines })
    } catch (e) {
      err('[LyricsLibrary] open card failed:', e)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* 工具栏：搜索 + 筛选 + 计数 */}
      <div style={{
        padding: '12px 20px',
        borderBottom: '1px solid var(--border)',
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        flexWrap: 'wrap',
      }}>
        <div style={{ position: 'relative', flex: 1, minWidth: 200 }}>
          <Icon name="Search" size="xs" style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', opacity: 0.5, pointerEvents: 'none', color: 'var(--text-muted)' }} />
          <input
            data-search-input
            className="search-input has-icon"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索歌曲 / 歌手 / 专辑…"
            aria-label="搜索歌词"
            style={{ width: '100%' }}
          />
        </div>
        <button
          onClick={() => setOnlyMissing((v) => !v)}
          aria-pressed={onlyMissing}
          title="仅显示缺失歌词的歌曲"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '6px 12px',
            borderRadius: 8,
            border: onlyMissing ? '1px solid var(--accent)' : '1px solid var(--border-subtle)',
            background: onlyMissing ? 'var(--accent-light)' : 'transparent',
            color: onlyMissing ? 'var(--accent)' : 'var(--text-secondary)',
            cursor: 'pointer',
            fontSize: 'var(--fs-sm)',
          }}
        >
          <Icon name="FileQuestion" size="xs" /> 仅看缺失
        </button>
        <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
          共 {songList.length} 首 · 缺 {missingCount}
        </span>
      </div>

      {/* 歌曲列表 */}
      <div style={{ flex: 1, overflow: 'auto' }}>
        {songList.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '60px 20px', color: 'var(--text-muted)' }}>
            <Icon name="Music" size="xl" style={{ opacity: 0.4 }} />
            <p style={{ marginTop: 12 }}>{query ? '没有匹配的歌曲' : '曲库为空'}</p>
          </div>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ position: 'sticky', top: 0, background: 'var(--glass-panel)' }}>
                <Th>歌曲</Th>
                <Th>歌词</Th>
                <Th style={{ width: 250, textAlign: 'right' }}>操作</Th>
              </tr>
            </thead>
            <tbody>
              {songList.map((song, idx) => {
                const status = statusMap.get(song.id) ?? 'unknown'
                return (
                  <tr key={song.id} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                    <td style={cellStyle}>
                      <button
                        onClick={() => handlePlay(idx)}
                        title="播放此歌"
                        aria-label={`播放 ${song.title}`}
                        style={{ ...iconBtn, color: 'var(--accent)' }}
                      ><Icon name="Play" size="xs" /></button>
                      <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
                        <div style={{ fontSize: 'var(--fs-md)', fontWeight: 500 }}>{song.title}</div>
                        <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
                          {song.artist} · {song.album} · {formatDuration(song.duration)}
                        </div>
                      </div>
                    </td>
                    <td style={cellStyle}>
                      <StatusBadge status={status} path={effectiveLyricPath(song, foundPathMap.get(song.id))} />
                    </td>
                    <td style={{ ...cellStyle, textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <button onClick={() => void handleAssociate(song)} style={rowBtn} title="关联歌词文件">
                        <Icon name="Link" size="xs" /> 关联
                      </button>
                      <button
                        onClick={() => setEditingSong({ song, foundPath: foundPathMap.get(song.id) ?? null })}
                        style={{ ...rowBtn, color: 'var(--accent)' }}
                        title="编辑歌词"
                      >
                        <Icon name="Pencil" size="xs" /> 编辑
                      </button>
                      <button
                        onClick={() => void handleOpenCard(song)}
                        disabled={status !== 'has'}
                        style={{ ...rowBtn, opacity: status === 'has' ? 1 : 0.45 }}
                        title={status === 'has' ? '用此歌歌词生成金句卡片（支持尺寸与动图卡）' : '先关联歌词后即可生成金句卡片'}
                      >
                        <Icon name="Share2" size="xs" /> 金句卡片
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* 歌词编辑器（模态） */}
      {editingSong && (
        <LyricEditor
          song={editingSong.song}
          foundPath={editingSong.foundPath}
          onClose={() => setEditingSong(null)}
          onSaved={(ok) => { if (ok) setEditingSong(null) }}
        />
      )}

      {/* 歌词库直达金句卡片（与播放页生成的卡片共用同一模态与记录库） */}
      {cardTarget && (
        <LyricCardModal
          song={cardTarget.song}
          lines={cardTarget.lines}
          onClose={() => setCardTarget(null)}
        />
      )}
    </div>
  )
}

/* ===== 状态徽标 ===== */

function StatusBadge({ status, path }: { status: LyricStatus; path: string | null }) {
  const map: Record<LyricStatus, { label: string; color: string; icon: 'CheckCircle2' | 'XCircle' | 'CircleDashed' }> = {
    has: { label: '已关联', color: 'var(--success, var(--accent))', icon: 'CheckCircle2' },
    missing: { label: '缺失', color: 'var(--danger)', icon: 'XCircle' },
    unknown: { label: '未检测', color: 'var(--text-muted)', icon: 'CircleDashed' },
  }
  const m = map[status]
  return (
    <span
      title={path ?? undefined}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        fontSize: 'var(--fs-xs)',
        color: m.color,
        maxWidth: 150,
      }}
    >
      <Icon name={m.icon} size="xs" />
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.label}</span>
    </span>
  )
}

/* ===== 行内样式 ===== */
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

/* ===== 歌词编辑器模态 ===== */

interface LyricEditorProps {
  song: Song
  /** T24：探测命中的歌词路径（可能 .lrc/.txt），编辑目标优先用它 */
  foundPath?: string | null
  onClose: () => void
  onSaved: (ok: boolean) => void
}

function LyricEditor({ song, foundPath, onClose, onSaved }: LyricEditorProps) {
  const updateSong = useLibraryStore((s) => s.updateSong)
  const [text, setText] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [dirty, setDirty] = useState(false)
  const target = effectiveLyricPath(song, foundPath ?? undefined)

  useEffect(() => {
    let cancelled = false
    const run = async () => {
      if (!target) { setText(''); setLoading(false); return }
      const content = await loadLyricText(target)
      if (cancelled) return
      setText(content ?? '')
      setLoading(false)
    }
    void run()
    return () => { cancelled = true }
  }, [target])

  const handleSave = async () => {
    if (saving || !target) return
    setSaving(true)
    try {
      const ok = await window.electronAPI.writeLyricFile(target, text)
      if (ok) {
        // 记录 lyricPath（若此前是同名推断、非手动关联，落盘后固化为显式关联）
        if (song.lyricPath !== target) {
          await updateSong(song.id, { lyricPath: target }).catch(() => {})
        }
        invalidateLyricText(target)
        onSaved(true)
      } else {
        useUIStore.getState().pushAudioError?.('歌词保存失败（路径越权或写入被拒）')
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      role="dialog"
      aria-label={`编辑 ${song.title} 歌词`}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'var(--modal-scrim)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1000,
        padding: 20,
      }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(720px, 94vw)',
          height: 'min(560px, 82vh)',
          background: 'var(--modal-surface)',
          border: '1px solid var(--border-glass)',
          borderRadius: 14,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          boxShadow: '0 24px 64px var(--shadow-deep)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '14px 18px', borderBottom: '1px solid var(--border)' }}>
          <Icon name="Music" size="sm" style={{ color: 'var(--accent)' }} />
          <div style={{ flex: 1, overflow: 'hidden' }}>
            <div style={{ fontSize: 'var(--fs-lg)', fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{song.title}</div>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {song.artist} · {target ?? '无歌词路径'}
            </div>
          </div>
          <button onClick={onClose} title="关闭" aria-label="关闭编辑器" style={{ ...iconBtn, color: 'var(--text-muted)' }}><Icon name="X" size="sm" /></button>
        </div>

        <div style={{ flex: 1, padding: '14px 18px', overflow: 'auto' }}>
          {loading ? (
            <div style={{ textAlign: 'center', padding: 40, color: 'var(--text-muted)' }}>加载中…</div>
          ) : (
            <textarea
              value={text}
              onChange={(e) => { setText(e.target.value); setDirty(true) }}
              placeholder="在此编辑 LRC 歌词（每行 [mm:ss.xx] 歌词）"
              aria-label="歌词内容"
              spellCheck={false}
              style={{
                width: '100%',
                height: '100%',
                boxSizing: 'border-box',
                resize: 'none',
                background: 'var(--bg-input, var(--glass))',
                border: '1px solid var(--border-subtle)',
                borderRadius: 8,
                color: 'var(--text-primary)',
                fontFamily: 'Consolas, "Courier New", monospace',
                fontSize: 'var(--fs-md)',
                lineHeight: 1.6,
                padding: 12,
                outline: 'none',
              }}
            />
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 18px', borderTop: '1px solid var(--border)' }}>
          <span style={{ flex: 1, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
            {dirty ? '有未保存的修改' : '与文件一致'}
          </span>
          <button onClick={onClose} style={rowBtn}>取消</button>
          <button
            onClick={() => void handleSave()}
            disabled={saving || loading || !target}
            style={{ ...rowBtn, color: target ? 'var(--accent)' : 'var(--text-muted)', opacity: saving || loading || !target ? 0.6 : 1 }}
            title={target ? '保存歌词' : '该歌曲没有可写入的歌词路径'}
          >
            <Icon name={saving ? 'Loader' : 'Save'} size="xs" /> {saving ? '保存中…' : '保存'}
          </button>
        </div>
      </div>
    </div>
  )
}
