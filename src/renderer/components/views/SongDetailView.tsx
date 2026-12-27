/**
 * SongDetailView - 歌曲详情（只读视图 + 全量标签自动分析）
 *
 * 音乐库行入口「详情」打开本视图；歌曲编辑入口收敛到本视图内的「编辑歌曲」按钮。
 * 布局：头部动作栏 + 封面主视觉 + 双栏信息卡 + 全量自动分析 + 多封面/播放统计，
 * 使用不透明 --modal-surface 与加深 --modal-scrim，杜绝底层可视化文字穿透重贴。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { CoverFileInfo, Song, InfringementReport } from '@/types'
import type { ContractStatus } from '@/types/base'
import { deriveContractStatus } from '@/types/base'
import { useLibraryStore } from '@/stores/libraryStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useEscapeClose } from '@/hooks/useEscapeClose'
import { Icon } from '@/components/Icon'
import { resolveCoverUrl } from '@/utils/coverUrl'
import { formatDuration as fmtDur } from '@/utils/helpers'
import {
  analyzeSongAudio,
  formatBitrate,
  formatBytes,
  formatSampleRate,
  type SongAudioAnalysis,
} from '@/utils/audioAnalysis'
import { AUDIO_FIELD_LABELS } from '@/parsers/Id3Parser'
import { PluginManager } from '@/plugins/PluginManager'
import { StatsPlugin } from '@/plugins/StatsPlugin'

interface SongDetailViewProps {
  song: Song
  onClose: () => void
  onEdit: (song: Song) => void
  onPlay: (song: Song) => void
}

/** 可回填到曲库的文件标签字段 */
const APPLICABLE_FIELDS = ['title', 'artist', 'album', 'year', 'genre', 'copyright'] as const

const cardS: React.CSSProperties = {
  background: 'var(--glass-subtle)',
  border: '1px solid var(--border-subtle)',
  borderRadius: 12,
  padding: '14px 16px',
}

const labelS: React.CSSProperties = {
  fontSize: 'var(--fs-xs)',
  color: 'var(--text-muted)',
  letterSpacing: '0.04em',
}

const valueS: React.CSSProperties = {
  fontSize: 'var(--fs-sm)',
  color: 'var(--text-primary)',
  overflowWrap: 'anywhere',
}

function InfoRow({ label, value, mono }: { label: string; value?: React.ReactNode; mono?: boolean }) {
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, minWidth: 0 }}>
      <span style={{ ...labelS, flex: '0 0 96px' }}>{label}</span>
      <span style={{ ...valueS, flex: 1, minWidth: 0, fontFamily: mono ? 'var(--font-mono)' : 'inherit' }}>
        {value === undefined || value === null || value === '' ? '—' : value}
      </span>
    </div>
  )
}

function SectionHeader({
  icon,
  title,
  extra,
}: {
  icon: React.ComponentProps<typeof Icon>['name']
  title: string
  extra?: React.ReactNode
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
      <Icon name={icon} size="sm" style={{ color: 'var(--accent)', flexShrink: 0 }} />
      <span style={{ fontSize: 'var(--fs-md)', fontWeight: 600, color: 'var(--text-primary)' }}>{title}</span>
      {extra && <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8 }}>{extra}</div>}
    </div>
  )
}

const actionBtnS: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  padding: '5px 11px',
  borderRadius: 8,
  border: '1px solid var(--border-subtle)',
  background: 'var(--glass-subtle)',
  color: 'var(--text-secondary)',
  fontSize: 'var(--fs-xs)',
  cursor: 'pointer',
  transition: 'all var(--transition-fast)',
}

const primaryBtnS: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  padding: '6px 14px',
  borderRadius: 8,
  border: 'none',
  background: 'var(--accent)',
  color: 'var(--text-on-accent)',
  fontSize: 'var(--fs-sm)',
  fontWeight: 600,
  cursor: 'pointer',
  boxShadow: 'var(--shadow-accent)',
  transition: 'background var(--transition-fast)',
}

/** 本机播放统计（StatsPlugin 启用时才读取） */
function useSongStats(songPath: string): { count: number; lastPlayed: number } | null {
  const [stats, setStats] = useState<{ count: number; lastPlayed: number } | null>(null)
  useEffect(() => {
    const pm = PluginManager.getInstance()
    const plugin = pm.getPlugin<StatsPlugin>('stats')
    if (!plugin || !pm.isEnabled('stats')) return
    try {
      const hit = plugin.getStats().songs.find((s) => s.path === songPath)
      const id = setTimeout(() => {
        if (hit) setStats({ count: hit.count, lastPlayed: hit.lastPlayed })
      }, 0)
      return () => clearTimeout(id)
    } catch { /* 插件未加载时忽略 */ }
    return () => setStats(null)
  }, [songPath])
  return stats
}

export function SongDetailView({ song: songProp, onClose, onEdit, onPlay }: SongDetailViewProps) {
  // 从 store 实时取该歌曲最新值：编辑面板保存合同/证书/元数据后，
  // 详情仍打开时也能即时回显（songProp 是打开那一刻的快照，编辑后不会自动更新）。
  // 歌曲被删时 store 取不到，回落 songProp（避免白屏）。
  const song = useLibraryStore((s) => s.songs.get(songProp.id) ?? songProp)
  const updateSong = useLibraryStore((s) => s.updateSong)
  const [analysis, setAnalysis] = useState<SongAudioAnalysis | null>(null)
  const [analyzing, setAnalyzing] = useState(false)
  const [covers, setCovers] = useState<CoverFileInfo[]>([])
  const [toast, setToast] = useState<string | null>(null)
  // 签约状态派生用的「当前时间」：挂载取一次 + 每 60s 刷新（跨天 / 临期边界无需重开详情页）
  const [nowTs, setNowTs] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNowTs(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])
  // 临期阈值与到期提醒扫描同口径（设置 → 签约到期提醒提前天数）
  const remindDays = useSettingsStore((s) => s.contractRemindDays ?? 7)
  const stats = useSongStats(song.path)
  const scrollRef = useRef<HTMLDivElement>(null)

  useEscapeClose(onClose)

  // 打开时自动执行一次全量分析（静默），用户也可手动点「重新分析」
  const analyze = useCallback(async () => {
    setAnalyzing(true)
    try {
      const result = await analyzeSongAudio(song)
      // L8：详情打开时惰性回填真实码率/采样率（仅补缺，扫描链路不增加 I/O）
      const patch: Partial<Song> = {}
      if (song.bitrate === undefined && result.technicalParams.bitrate !== undefined) {
        patch.bitrate = result.technicalParams.bitrate
      }
      if (song.sampleRate === undefined && result.technicalParams.sampleRate !== undefined) {
        patch.sampleRate = result.technicalParams.sampleRate
      }
      if (Object.keys(patch).length > 0) await updateSong(song.id, patch)
      setAnalysis(result)
    } finally {
      setAnalyzing(false)
    }
  }, [song, updateSong])

  useEffect(() => {
    const id = setTimeout(() => void analyze(), 0)
    return () => clearTimeout(id)
  }, [analyze])

  // 侵权取证记录（C-1）：存在独立表，按 songId 读取（只读展示；增删改在编辑面板）
  const [infringementReports, setInfringementReports] = useState<InfringementReport[]>([])
  useEffect(() => {
    let alive = true
    const id = setTimeout(() => {
      void useLibraryStore.getState().getInfringementReportsBySong(song.id)
        .then((list) => { if (alive) setInfringementReports(list) })
        .catch(() => { /* 取证表不可用时静默 */ })
    }, 0)
    return () => { alive = false; clearTimeout(id) }
  }, [song.id])

  // 多封面预览（只读；增删/主图设置在编辑面板中完成）
  useEffect(() => {
    let alive = true
    const id = setTimeout(() => {
      void window.electronAPI?.listCoversBySong?.(song.id).then((list) => {
        if (alive) setCovers(list ?? [])
      }).catch(() => { /* 封面关联不可用时忽略 */ })
    }, 0)
    return () => { alive = false; clearTimeout(id) }
  }, [song.id])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 2200)
    return () => clearTimeout(t)
  }, [toast])

  /** 把文件标签中识别出的字段回填到曲库（仅覆盖标签中真实存在的字段） */
  const handleApplyAnalysis = () => {
    if (!analysis) return
    const patch: Partial<Song> = {}
    for (const field of APPLICABLE_FIELDS) {
      const v = analysis.fields[field]
      if (v === undefined) continue
      if (field === 'year' && typeof v === 'number') patch.year = v
      else if (field !== 'year' && typeof v === 'string' && v.trim()) {
        patch[field] = v.trim()
      }
    }
    if (Object.keys(patch).length === 0) {
      setToast('文件中没有可回填的元数据字段')
      return
    }
    void updateSong(song.id, { ...patch, updatedAt: Date.now() })
      .then(() => setToast('已将文件标签回填到曲库'))
      .catch(() => setToast('回填失败，请重试'))
  }

  // 对比行：曲库值 vs 文件标签值
  const diffRows = analysis
    ? APPLICABLE_FIELDS.map((field) => {
        const libVal = song[field]
        const tagVal = analysis.fields[field]
        const same = String(libVal ?? '') === String(tagVal ?? '')
        return { field, label: AUDIO_FIELD_LABELS[field] ?? field, libVal, tagVal, same }
      }).filter((r) => r.tagVal !== undefined)
    : []

  const modal = (
    <div
      role="dialog"
      aria-label="歌曲详情"
      style={{
        position: 'fixed', inset: 0, zIndex: 1500,
        background: 'var(--modal-scrim)',
        backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20,
      }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div
        style={{
          position: 'relative',
          width: 'min(880px, 94vw)',
          maxHeight: '86vh',
          background: 'var(--modal-surface)',
          border: '1px solid var(--border-glass)',
          borderRadius: 18,
          boxShadow: 'var(--shadow-glass-lg)',
          display: 'flex', flexDirection: 'column', overflow: 'hidden',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* ── 头部：固定不滚动 ── */}
        <div style={{
          display: 'flex', alignItems: 'center', gap: 10,
          padding: '14px 20px', borderBottom: '1px solid var(--border-subtle)',
          flexShrink: 0,
        }}>
          <Icon name="Music2" size="md" style={{ color: 'var(--accent)' }} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
            <span style={{ fontSize: 'var(--fs-body)', fontWeight: 600, color: 'var(--text-primary)' }}>歌曲详情</span>
            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>完整元数据与文件标签自动分析</span>
          </div>
          <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8 }}>
            <button onClick={() => onPlay(song)} style={actionBtnS} title="播放此歌曲">
              <Icon name="Play" size="xs" /> 播放
            </button>
            <button onClick={() => onEdit(song)} style={primaryBtnS} title="编辑歌曲信息">
              <Icon name="Pencil" size="xs" /> 编辑歌曲
            </button>
            <button
              onClick={onClose}
              aria-label="关闭歌曲详情"
              style={{ ...actionBtnS, padding: '5px 7px', border: 'none', background: 'none' }}
              title="关闭"
            >
              <Icon name="X" size="sm" />
            </button>
          </div>
        </div>

        {/* ── 滚动内容 ── */}
        <div ref={scrollRef} style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* 主视觉：封面 + 核心信息 */}
          <div style={{
            display: 'flex', gap: 20, alignItems: 'center',
            padding: 18, borderRadius: 14,
            background: 'var(--glass-subtle)',
            border: '1px solid var(--border-glass)',
            flexWrap: 'wrap',
          }}>
            <div style={{
              width: 156, height: 156, borderRadius: 12, overflow: 'hidden', flexShrink: 0,
              background: 'var(--bg-tertiary)', border: '1px solid var(--border-glass)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              boxShadow: 'var(--shadow-glass-md)',
            }}>
              {song.cover && resolveCoverUrl(song.cover) ? (
                <img src={resolveCoverUrl(song.cover) ?? undefined} alt="歌曲封面"
                  style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                  onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none' }} />
              ) : (
                <Icon name="Music" size="xl" style={{ opacity: 0.45 }} />
              )}
            </div>
            <div style={{ flex: '1 1 260px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div>
                <div style={{ fontSize: 'var(--fs-xl)', fontWeight: 700, color: 'var(--text-primary)', lineHeight: 1.35, overflowWrap: 'anywhere' }}>
                  {song.title}
                </div>
                <div style={{ fontSize: 'var(--fs-md)', color: 'var(--text-secondary)', marginTop: 4 }}>
                  {song.artist || '未知艺术家'}{song.album ? ` · ${song.album}` : ''}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {[
                  song.year ? `发行 ${song.year}` : null,
                  song.genre || null,
                  fmtDur(song.duration),
                  analysis?.format ?? null,
                  song.bitrate ? formatBitrate(song.bitrate) : null,
                  song.sampleRate ? formatSampleRate(song.sampleRate) : null,
                ].filter(Boolean).map((chip, i) => (
                  <span key={i} style={{
                    padding: '3px 10px', borderRadius: 999,
                    background: 'var(--accent-light)', border: '1px solid var(--border-accent)',
                    color: 'var(--accent)', fontSize: 'var(--fs-xs)', fontWeight: 500,
                  }}>{chip}</span>
                ))}
              </div>
              {stats && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
                  <Icon name="BarChart3" size="xs" style={{ color: 'var(--accent)' }} />
                  本机播放 {stats.count} 次
                  {stats.lastPlayed > 0 && ` · 最近 ${new Date(stats.lastPlayed).toLocaleString('zh-CN')}`}
                </div>
              )}
            </div>
          </div>

          {/* 双栏：基础信息 / 发行信息；第三张「版权与签约」整行铺满，内部再分三栏 */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 16 }}>
            <section style={cardS}>
              <SectionHeader icon="Info" title="基础信息" />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
                <InfoRow label="标题" value={song.title} />
                <InfoRow label="艺术家" value={song.artist} />
                <InfoRow label="专辑" value={song.album} />
                <InfoRow label="发行年份" value={song.year} />
                <InfoRow label="流派" value={song.genre} />
                <InfoRow label="时长" value={fmtDur(song.duration)} />
                <InfoRow label="码率" value={formatBitrate(song.bitrate)} />
                <InfoRow label="采样率" value={formatSampleRate(song.sampleRate)} />
                <InfoRow label="文件大小" value={formatBytes(song.fileSize ?? 0)} />
                <InfoRow label="加入曲库" value={song.addedAt ? new Date(song.addedAt).toLocaleString('zh-CN') : undefined} />
                <InfoRow label="最近更新" value={song.updatedAt ? new Date(song.updatedAt).toLocaleString('zh-CN') : undefined} />
              </div>
            </section>

            <section style={cardS}>
              <SectionHeader icon="Disc3" title="发行与来源" />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
                <InfoRow label="发行日期" value={song.releaseDate ? new Date(song.releaseDate).toLocaleDateString('zh-CN') : undefined} />
                <InfoRow label="发行公司" value={song.releaseCompany} />
                <InfoRow label="版权来源" value={song.copyright} />
                <InfoRow label="发行平台" value={
                  song.releasePlatforms && song.releasePlatforms.length > 0
                    ? (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {song.releasePlatforms.map((p, i) => (
                          p.url && /^https?:\/\//i.test(p.url)
                            ? (
                              <button key={i} onClick={() => void window.electronAPI.openExternal(p.url!)}
                                style={{ ...actionBtnS, padding: '2px 8px', color: 'var(--accent)' }}>
                                {p.name} <Icon name="ExternalLink" size={12} />
                              </button>
                            )
                            : <span key={i} style={{ padding: '2px 8px', borderRadius: 6, background: 'var(--glass-base)' }}>{p.name}</span>
                        ))}
                      </div>
                    )
                    : undefined
                } />
                <InfoRow label="歌词文件" value={song.lyricPath} mono />
              </div>
            </section>

            <section style={{ ...cardS, gridColumn: '1 / -1' }}>
              <SectionHeader icon="ShieldCheck" title="版权与签约"
                extra={<span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>编辑在「编辑歌曲」中</span>} />
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 16, alignItems: 'start' }}>
                {/* 版权记录 */}
                <div style={{ minWidth: 0 }}>
                  <div style={labelS}>版权记录（{song.copyrightRecords?.length ?? 0}）</div>
                  {song.copyrightRecords && song.copyrightRecords.length > 0 ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
                      {song.copyrightRecords.map((rec) => (
                        <div key={rec.id} style={{
                          padding: '8px 10px', borderRadius: 8,
                          background: 'var(--glass-base)', border: '1px solid var(--border-subtle)',
                        }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span style={{ fontSize: 'var(--fs-xs)', fontWeight: 600, color: 'var(--text-primary)' }}>
                              {rec.organization}
                            </span>
                            {rec.registrationNo && (
                              <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>登记号 {rec.registrationNo}</span>
                            )}
                            {rec.effectiveDate && (
                              <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{new Date(rec.effectiveDate).toLocaleDateString('zh-CN')}</span>
                            )}
                          </div>
                          {rec.evidenceType === 'link' && rec.evidenceUrl && (
                            <button onClick={() => void window.electronAPI.openExternal(rec.evidenceUrl!)}
                              style={{ ...actionBtnS, padding: '2px 8px', marginTop: 4, color: 'var(--accent)' }}>
                              <Icon name="ExternalLink" size={12} /> 查看链接
                            </button>
                          )}
                          {rec.evidenceType === 'text' && rec.evidenceText && (
                            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', marginTop: 4, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                              {rec.evidenceText}
                            </div>
                          )}
                          {rec.evidenceType === 'certificate' && rec.evidencePath && (
                            <button onClick={() => void window.electronAPI.openAttachment?.(rec.evidencePath!)}
                              style={{ ...actionBtnS, padding: '2px 8px', marginTop: 4, color: 'var(--accent)' }}>
                              <Icon name="ExternalLink" size={12} /> 打开证书文件
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 4 }}>暂无版权记录。</div>
                  )}
                </div>

                {/* 侵权取证记录（C-1，只读；增删改在编辑面板） */}
                <div style={{ minWidth: 0 }}>
                  <div style={labelS}>侵权取证记录（{infringementReports.length}）</div>
                  {infringementReports.length > 0 ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
                      {infringementReports.map((report) => {
                        const statusLabel: Record<InfringementReport['status'], string> = {
                          pending: '待处理', filed: '已提交', resolved: '已解决',
                        }
                        const statusColor: Record<InfringementReport['status'], string> = {
                          pending: 'var(--warning, #d29922)',
                          filed: 'var(--accent)',
                          resolved: 'var(--success, #3fb950)',
                        }
                        return (
                          <div key={report.id} style={{
                            padding: '8px 10px', borderRadius: 8,
                            background: 'var(--glass-base)', border: '1px solid var(--border-subtle)',
                            display: 'flex', flexDirection: 'column', gap: 4,
                          }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <span style={{ fontSize: 'var(--fs-xs)', fontWeight: 600, color: 'var(--text-primary)' }}>{report.platform}</span>
                              <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
                                {new Date(report.createdAt).toLocaleDateString('zh-CN')}
                              </span>
                              <span style={{ fontSize: 'var(--fs-xs)', marginLeft: 'auto', color: statusColor[report.status], fontWeight: 600 }}>
                                {statusLabel[report.status]}
                              </span>
                            </div>
                            {report.sourceUrl && (
                              <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {report.sourceUrl}
                              </div>
                            )}
                            {report.note && (
                              <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                                {report.note}
                              </div>
                            )}
                            {report.attachmentPath && (
                              <button onClick={() => void window.electronAPI.openAttachment?.(report.attachmentPath!)}
                                style={{ ...actionBtnS, padding: '2px 8px', alignSelf: 'flex-start', color: 'var(--accent)' }}>
                                <Icon name="ExternalLink" size={12} /> 打开证据附件
                              </button>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  ) : (
                    <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 4 }}>暂无取证记录。</div>
                  )}
                </div>

                {/* 签约合同 */}
                <div style={{ minWidth: 0 }}>
                  <div style={labelS}>签约合同（{song.licensingContracts?.length ?? 0}）</div>
                  {song.licensingContracts && song.licensingContracts.length > 0 ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
                      {song.licensingContracts.map((c) => {
                        const status: ContractStatus = deriveContractStatus(c, nowTs, remindDays)
                        const statusColor: Record<ContractStatus, string> = {
                          active: 'var(--success, #3fb950)',
                          expiring: 'var(--warning, #d29922)',
                          expired: 'var(--danger)',
                          perpetual: 'var(--text-muted)',
                        }
                        const statusLabel: Record<ContractStatus, string> = {
                          active: '生效中', expiring: '即将到期', expired: '已过期', perpetual: '长期有效',
                        }
                        return (
                          <div key={c.id} style={{
                            padding: '8px 10px', borderRadius: 8,
                            background: 'var(--glass-base)',
                            border: `1px solid ${status === 'expired' ? 'var(--danger)' : status === 'expiring' ? 'var(--warning, #d29922)' : 'var(--border-subtle)'}`,
                            display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
                          }}>
                            <span style={{ fontSize: 'var(--fs-xs)', fontWeight: 600, color: 'var(--text-primary)' }}>{c.platform}</span>
                            {c.contractNo && <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{c.contractNo}</span>}
                            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
                              {new Date(c.startDate).toLocaleDateString('zh-CN')}
                              {c.endDate ? ` → ${new Date(c.endDate).toLocaleDateString('zh-CN')}` : ' → 长期'}
                            </span>
                            {c.autoRenew && <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>自动续约</span>}
                            <span style={{ fontSize: 'var(--fs-xs)', marginLeft: 'auto', color: statusColor[status], fontWeight: 600 }}>
                              {statusLabel[status]}
                            </span>
                            {c.fileRef && (
                              <button onClick={() => void window.electronAPI.openAttachment?.(c.fileRef!)}
                                style={{ ...actionBtnS, padding: '2px 8px', color: 'var(--accent)' }}>
                                <Icon name="ExternalLink" size={12} /> 打开合同文件
                              </button>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  ) : (
                    <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 4 }}>暂无签约合同。</div>
                  )}
                </div>
              </div>
            </section>
          </div>

          {/* 全量自动分析 */}
          <section style={cardS}>
            <SectionHeader
              icon="Wand2"
              title="文件标签自动分析（全部数据）"
              extra={
                <>
                  <button onClick={() => void analyze()} disabled={analyzing} style={actionBtnS}>
                    <Icon name={analyzing ? 'Loader' : 'RefreshCw'} size="xs" />
                    {analyzing ? '分析中…' : analysis ? '重新分析' : '自动分析'}
                  </button>
                  {diffRows.length > 0 && (
                    <button onClick={handleApplyAnalysis} style={actionBtnS} title="将分析出的标签字段回填到曲库">
                      <Icon name="Download" size="xs" /> 回填曲库
                    </button>
                  )}
                </>
              }
            />

            {analysis?.error ? (
              <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--danger)' }}>{analysis.error}</div>
            ) : analyzing && !analysis ? (
              <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>正在扫描文件头与尾部标签…</div>
            ) : !analysis ? (
              <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>点击「自动分析」读取文件内全部标签与技术信息。</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                {/* 技术信息 */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 10 }}>
                  {analysis.technical.map((item) => (
                    <div key={item.label} style={{ background: 'var(--glass-base)', borderRadius: 8, padding: '8px 10px', border: '1px solid var(--border-subtle)' }}>
                      <div style={labelS}>{item.label}</div>
                      <div style={{ ...valueS, marginTop: 3 }}>{item.value}</div>
                    </div>
                  ))}
                </div>

                {/* 曲库值 vs 文件标签值 */}
                {diffRows.length > 0 && (
                  <div>
                    <div style={{ ...labelS, marginBottom: 8, fontWeight: 600 }}>关键字段比对（曲库 / 文件标签）</div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 8 }}>
                      {diffRows.map((r) => (
                        <div key={r.field} style={{
                          background: 'var(--glass-base)', borderRadius: 8, padding: '8px 10px',
                          border: `1px solid ${r.same ? 'var(--border-subtle)' : 'var(--border-accent)'}`,
                        }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <span style={{ ...labelS, fontWeight: 600 }}>{r.label}</span>
                            <span style={{
                              fontSize: 'var(--fs-xs)', marginLeft: 'auto',
                              color: r.same ? 'var(--text-muted)' : 'var(--accent)',
                            }}>{r.same ? '一致' : '有差异'}</span>
                          </div>
                          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', marginTop: 4 }}>
                            曲库：{String(r.libVal ?? '—')}
                          </div>
                          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-primary)', marginTop: 2 }}>
                            标签：{String(r.tagVal ?? '—')}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* 全部原始标签明细 */}
                <div>
                  <div style={{ ...labelS, marginBottom: 8, fontWeight: 600 }}>
                    解析出的全部标签（{analysis.tags.length} 项，含自定义字段）
                  </div>
                  {analysis.tags.length === 0 ? (
                    <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>未在文件中发现可用标签（仅保留容器技术信息）。</div>
                  ) : (
                    <div style={{ maxHeight: 260, overflowY: 'auto', border: '1px solid var(--border-subtle)', borderRadius: 8 }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--fs-xs)' }}>
                        <thead>
                          <tr style={{ background: 'var(--glass-subtle)', textAlign: 'left', color: 'var(--text-muted)' }}>
                            <th style={{ padding: '8px 10px', width: '22%' }}>原始标签</th>
                            <th style={{ padding: '8px 10px', width: '20%' }}>字段</th>
                            <th style={{ padding: '8px 10px' }}>解析值</th>
                            <th style={{ padding: '8px 10px', width: '14%' }}>来源</th>
                          </tr>
                        </thead>
                        <tbody>
                          {analysis.tags.map((t, i) => (
                            <tr key={`${t.raw}-${i}`} style={{ borderTop: '1px solid var(--border-subtle)' }}>
                              <td style={{ padding: '7px 10px', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', overflowWrap: 'anywhere' }}>{t.raw}</td>
                              <td style={{ padding: '7px 10px', color: 'var(--text-secondary)' }}>{t.label}</td>
                              <td style={{ padding: '7px 10px', color: 'var(--text-primary)', overflowWrap: 'anywhere' }}>{String(t.value)}</td>
                              <td style={{ padding: '7px 10px', color: 'var(--accent)' }}>{t.source}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>

          {/* 多封面预览 + 底部路径 */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 }}>
            <section style={cardS}>
              <SectionHeader icon="Images" title={`关联封面（${covers.length}）`}
                extra={<span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>在「编辑歌曲」中管理</span>} />
              {covers.length === 0 ? (
                <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>暂无关联封面。</div>
              ) : (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {covers.map((c) => (
                    <div key={c.name} style={{
                      width: 72, height: 72, borderRadius: 8, overflow: 'hidden',
                      background: 'var(--glass-base)', border: '1px solid var(--border-subtle)',
                    }} title={c.name}>
                      {resolveCoverUrl(c.path) ? (
                        <img src={resolveCoverUrl(c.path) ?? undefined} alt={c.name} loading="lazy"
                          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
                      ) : (
                        <div style={{ display: 'flex', height: '100%', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
                          <Icon name="Image" size="sm" />
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section style={cardS}>
              <SectionHeader icon="FolderOpen" title="文件位置"
                extra={
                  <button
                    onClick={() => {
                      void window.electronAPI.showItemInFolder(song.path).then((ok) => {
                        if (!ok) setToast('未能定位文件（目录可能未授权）')
                      }).catch(() => setToast('未能定位文件（目录可能未授权）'))
                    }}
                    style={actionBtnS}
                    title="在文件管理器中定位该音频文件"
                  >
                    <Icon name="FolderOpen" size={12} /> 打开文件位置
                  </button>
                } />
              <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', wordBreak: 'break-all', lineHeight: 1.6 }}>
                {song.path}
              </div>
              <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 8 }}>
                数据版本 v{song.version ?? 1} · 分析时间 {analysis ? new Date(analysis.analyzedAt).toLocaleTimeString('zh-CN') : '—'}
              </div>
            </section>
          </div>
        </div>

        {/* ── 底部操作栏：固定不滚动 ── */}
        <div style={{
          display: 'flex', alignItems: 'center', gap: 10,
          padding: '12px 20px', borderTop: '1px solid var(--border-subtle)', flexShrink: 0,
        }}>
          <span style={{ flex: 1, fontSize: 'var(--fs-xs)', color: toast ? 'var(--accent)' : 'var(--text-muted)' }}>
            {toast ?? '提示：修改元数据请点击顶部「编辑歌曲」'}
          </span>
          <button onClick={onClose} style={actionBtnS}>关闭</button>
        </div>
      </div>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal
}

export default SongDetailView
