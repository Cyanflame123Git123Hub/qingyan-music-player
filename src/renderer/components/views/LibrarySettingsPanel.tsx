/**
 * LibrarySettingsPanel - 音乐库专属设置面板（T16）
 *
 * 把音乐库相关操作从「系统设置」聚合到音乐库页：
 * - 重新扫描全部音乐文件夹
 * - 清理失效条目（文件已改名/删除）
 * - 手动去重（名称 + 时长双维度）
 * - 重探缺失时长（<audio> 优先，失败时容器头兜底）
 * - 重置详细筛选
 * - ID3 标签降级说明
 *
 * 操作结果以行内状态文案反馈，不阻塞面板关闭。
 */

import React, { useMemo, useState } from 'react'
import { useLibraryStore } from '@/stores/libraryStore'
import { useUIStore } from '@/stores/uiStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { deriveFolderOptions } from '@/utils/libraryFilter'
import type { Song } from '@/types'
import { Icon, type IconName } from '@/components/Icon'

/** 行内结果提示类型 */
type ResultMsg = { kind: 'ok' | 'info' | 'warn'; text: string } | null

export function LibrarySettingsPanel({ onClose }: { onClose: () => void }) {
  const musicFolders = useSettingsStore((s) => s.musicFolders)
  const id3Fallback = useLibraryStore((s) => s.id3Fallback)
  const songsMap = useLibraryStore((s) => s.songs)
  const songsCount = useLibraryStore((s) => s.songs.size)
  const scanning = useLibraryStore((s) => s.scanning)
  const scanProgress = useLibraryStore((s) => s.scanProgress)
  const scanScope = useLibraryStore((s) => s.scanScope)
  const resetLibraryFilter = useUIStore((s) => s.resetLibraryFilter)
  const setLibraryFilter = useUIStore((s) => s.setLibraryFilter)
  const libraryFilter = useUIStore((s) => s.libraryFilter)

  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<ResultMsg>(null)
  /** 去重前预检结果：非空时展示确认条（避免直接删歌） */
  const [dupePreview, setDupePreview] = useState<Song[] | null>(null)

  // 各音乐文件夹歌曲数（含子目录；未归属的归「其他导入」），用于「仅查看」
  const folderOptions = useMemo(
    () => deriveFolderOptions(Array.from(songsMap.values()), musicFolders),
    [songsMap, musicFolders],
  )
  /** 扫描进度文案：第 N/M 个文件夹 · 已处理 x/y 首 */
  const scanText = `${scanScope ? `第 ${scanScope.index}/${scanScope.total} 个文件夹 · ` : ''}${
    scanProgress ? `已处理 ${scanProgress.done}/${scanProgress.total} 首` : '正在遍历文件夹…'
  }`

  const run = async (key: string, task: () => Promise<ResultMsg>) => {
    setBusy(key)
    setMsg({ kind: 'info', text: '执行中…' })
    try {
      setMsg(await task())
    } catch {
      setMsg({ kind: 'warn', text: '操作失败，请重试' })
    } finally {
      setBusy(null)
    }
  }

  const handleRescan = () =>
    run('rescan', async () => {
      if (musicFolders.length === 0) return { kind: 'warn', text: '未配置音乐文件夹，请先在「设置 → 音乐文件夹」添加' } as ResultMsg
      // 单个文件夹失败不中断其余文件夹，最后汇总失败原因
      const { failed } = await useLibraryStore.getState().rescanAllFolders(musicFolders)
      await useLibraryStore.getState().pruneStaleSongs()
      useLibraryStore.getState().setError(null)
      if (failed.length > 0) {
        return {
          kind: 'warn',
          text: `${failed.length} 个文件夹扫描失败：${failed.map((f) => `${f.folder}（${f.reason}）`).join('、')}`,
        }
      }
      return { kind: 'ok', text: `已重新扫描 ${musicFolders.length} 个文件夹并清理失效条目` }
    })

  const handlePrune = () =>
    run('prune', async () => {
      const r = await useLibraryStore.getState().pruneStaleSongs()
      return { kind: 'ok', text: `已清理失效条目：检查 ${r.checked} 首，删除 ${r.removed} 首` }
    })

  // 第一步：预检（只读，不删歌）；有重复时展示确认条
  const handleDedupePreview = () =>
    run('dedupe', async () => {
      const dupes = await useLibraryStore.getState().previewDuplicates()
      setDupePreview(dupes)
      return dupes.length > 0
        ? { kind: 'warn', text: `发现 ${dupes.length} 首重复（同名且时长相近），确认后才会删除` }
        : { kind: 'ok', text: '未发现重复歌曲' }
    })

  // 第二步：用户确认后再真正删除
  const handleDedupeConfirm = () =>
    run('dedupe-confirm', async () => {
      const r = await useLibraryStore.getState().dedupeNow()
      setDupePreview(null)
      return r.removed > 0
        ? { kind: 'ok', text: `已删除 ${r.removed} 首重复歌曲` }
        : { kind: 'ok', text: '未发现重复歌曲' }
    })

  const handleProbe = () =>
    run('probe', async () => {
      const n = await useLibraryStore.getState().probeMissingDurations()
      return n > 0
        ? { kind: 'info', text: `已对 ${n} 首缺失时长的歌曲发起重新探测，完成后列表时长会自动更新` }
        : { kind: 'ok', text: '所有歌曲时长均已就绪，无需重探' }
    })

  const handleResetFilter = () => {
    resetLibraryFilter()
    setMsg({ kind: 'ok', text: '已重置详细筛选条件' })
  }

  const btnStyle = (key: string): React.CSSProperties => ({
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    padding: '8px 14px',
    borderRadius: 8,
    border: '1px solid ' + (busy === key ? 'var(--border-accent)' : 'var(--border-subtle)'),
    background: busy === key ? 'var(--accent-light)' : 'var(--glass-subtle)',
    color: 'var(--text-primary)',
    fontSize: 'var(--fs-sm)',
    cursor: busy === key ? 'wait' : 'pointer',
    transition: 'all var(--transition-fast)',
  })

  const items: Array<{ key: string; icon: IconName; title: string; desc: string; run: () => void }> = [
    {
      key: 'rescan',
      icon: 'RefreshCw',
      title: '重新扫描',
      desc: `扫描全部 ${musicFolders.length} 个音乐文件夹并清理失效条目`,
      run: () => void handleRescan(),
    },
    {
      key: 'prune',
      icon: 'Trash2',
      title: '清理失效条目',
      desc: '检查文件是否已改名/删除，移除曲库中失效的歌曲',
      run: () => void handlePrune(),
    },
    {
      key: 'dedupe',
      icon: 'CopyMinus',
      title: '手动去重',
      desc: '按「名称 + 时长」匹配，先预检再确认删除',
      run: () => void handleDedupePreview(),
    },
    {
      key: 'probe',
      icon: 'Timer',
      title: '重探缺失时长',
      desc: '对时长仍为 0:00 的歌曲重新探测（含 WAV/MP4 容器头兜底）',
      run: () => void handleProbe(),
    },
  ]

  return (
    <>
      <style>{`
        @keyframes lsp-spin { to { transform: rotate(360deg) } }
        @keyframes lsp-overlay-in { from { opacity: 0 } to { opacity: 1 } }
        @keyframes lsp-panel-in { from { opacity: 0; transform: scale(0.96) } to { opacity: 1; transform: scale(1) } }
      `}</style>
      <div
      role="dialog"
      aria-label="音乐库设置"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 200,
        background: 'color-mix(in srgb, var(--bg-primary) 60%, transparent)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        animation: 'lsp-overlay-in 0.15s ease-out',
      }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div
        style={{
          width: 'min(440px, 92vw)',
          maxHeight: '80vh',
          overflowY: 'auto',
          background: 'var(--modal-surface)',
          backdropFilter: 'blur(var(--blur-md))',
          border: '1px solid var(--border-glass)',
          borderRadius: 14,
          boxShadow: 'var(--shadow-glass-lg)',
          padding: '18px',
          animation: 'lsp-panel-in 0.18s ease-out',
        }}
      >
        {/* 头部 */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
          <h3 style={{ margin: 0, fontSize: 'var(--fs-lg)', fontWeight: 600, color: 'var(--text-primary)' }}>
            音乐库设置
          </h3>
          <button
            onClick={onClose}
            aria-label="关闭音乐库设置"
            style={{
              background: 'none', border: 'none', cursor: 'pointer',
              color: 'var(--text-muted)', display: 'flex', padding: 4, borderRadius: 6,
            }}
            onMouseEnter={(e) => { e.currentTarget.style.color = 'var(--text-primary)' }}
            onMouseLeave={(e) => { e.currentTarget.style.color = 'var(--text-muted)' }}
          >
            <Icon name="X" size="sm" />
          </button>
        </div>

        {/* 曲库状态 */}
        <div style={{
          display: 'flex', gap: 10, marginBottom: 14, fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)',
        }}>
          <span>当前 {songsCount} 首</span>
          {id3Fallback > 0 && <span style={{ color: 'var(--accent)' }}>{id3Fallback} 首标签降级</span>}
        </div>

        {/* 扫描进度 + 取消：重扫大目录时可随时中断（已入库部分保留） */}
        {scanning && (
          <div
            role="status"
            style={{
              display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12,
              padding: '8px 12px', borderRadius: 8,
              background: 'var(--accent-light)', border: '1px solid var(--border-accent)',
              fontSize: 'var(--fs-xs)', color: 'var(--accent)',
            }}
          >
            <Icon name="Loader" size="xs" style={{ animation: 'lsp-spin 1s linear infinite', flexShrink: 0 }} />
            <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {scanText}
            </span>
            <button
              onClick={() => useLibraryStore.getState().cancelScan()}
              style={{
                flexShrink: 0, padding: '2px 10px', fontSize: 'var(--fs-xs)',
                color: 'var(--accent)', background: 'transparent',
                border: '1px solid currentColor', borderRadius: 'var(--radius-sm)', cursor: 'pointer',
              }}
            >
              取消扫描
            </button>
          </div>
        )}

        {/* 去重确认条：预检到的重复条目在用户确认后才删除 */}
        {dupePreview && dupePreview.length > 0 && (
          <div
            role="alert"
            style={{
              marginBottom: 12, padding: '8px 12px', borderRadius: 8,
              background: 'var(--warning-bg)', border: '1px solid var(--warning-border)',
              fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)',
            }}
          >
            <div style={{ marginBottom: 6, maxHeight: 96, overflowY: 'auto', lineHeight: 1.6 }}>
              {dupePreview.slice(0, 20).map((s) => (
                <div key={s.id} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  · {s.title} — {s.artist}
                </div>
              ))}
              {dupePreview.length > 20 && <div>· 其余 {dupePreview.length - 20} 首…</div>}
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                onClick={() => void handleDedupeConfirm()}
                disabled={busy !== null}
                style={{
                  padding: '4px 12px', borderRadius: 6, fontSize: 'var(--fs-xs)',
                  border: '1px solid var(--danger-border)', background: 'var(--danger-bg-strong)',
                  color: 'var(--danger)', cursor: busy ? 'wait' : 'pointer',
                }}
              >
                确认删除 {dupePreview.length} 首
              </button>
              <button
                onClick={() => { setDupePreview(null); setMsg(null) }}
                disabled={busy !== null}
                style={{
                  padding: '4px 12px', borderRadius: 6, fontSize: 'var(--fs-xs)',
                  border: '1px solid var(--border-subtle)', background: 'transparent',
                  color: 'var(--text-secondary)', cursor: 'pointer',
                }}
              >
                取消
              </button>
            </div>
          </div>
        )}

        {/* 操作项 */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {items.map((item) => (
            <div
              key={item.key}
              style={{
                display: 'flex', alignItems: 'center', gap: 12,
                padding: '10px 12px', borderRadius: 10,
                background: 'var(--glass-base)', border: '1px solid var(--border-subtle)',
              }}
            >
              <Icon name={item.icon} size="md" style={{ color: 'var(--accent)', flexShrink: 0 }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 'var(--fs-sm)', fontWeight: 600, color: 'var(--text-primary)' }}>{item.title}</div>
                <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 2 }}>{item.desc}</div>
              </div>
              <button onClick={item.run} disabled={busy !== null} style={btnStyle(item.key)}>
                {busy === item.key ? <Icon name="Loader" size="xs" style={{ animation: 'lsp-spin 1s linear infinite' }} /> : <Icon name="ChevronRight" size="xs" />}
              </button>
            </div>
          ))}

          {/* 重置筛选 */}
          {(libraryFilter && Object.keys(libraryFilter).length > 0) && (
            <div style={{
              display: 'flex', alignItems: 'center', gap: 12,
              padding: '10px 12px', borderRadius: 10,
              background: 'var(--glass-base)', border: '1px solid var(--border-subtle)',
            }}>
              <Icon name="FilterX" size="md" style={{ color: 'var(--accent)', flexShrink: 0 }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 'var(--fs-sm)', fontWeight: 600, color: 'var(--text-primary)' }}>重置筛选</div>
                <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 2 }}>清除当前详细筛选条件</div>
              </div>
              <button
                onClick={handleResetFilter}
                style={{
                  padding: '5px 12px', borderRadius: 6, fontSize: 'var(--fs-xs)',
                  border: '1px solid var(--border-accent)', background: 'var(--accent-light)',
                  color: 'var(--accent)', cursor: 'pointer',
                }}
              >
                重置
              </button>
            </div>
          )}
        </div>

        {/* 按文件夹查看：每个音乐文件夹的歌曲数 + 一键只看该文件夹 */}
        {folderOptions.length > 0 && (
          <div style={{ marginTop: 14 }}>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginBottom: 6 }}>按文件夹查看</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {folderOptions.map((opt) => (
                <div
                  key={opt.folder}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 10,
                    padding: '6px 10px', borderRadius: 8,
                    background: 'var(--glass-base)', border: '1px solid var(--border-subtle)',
                  }}
                >
                  <Icon name="Folder" size="xs" style={{ color: 'var(--accent)', flexShrink: 0 }} />
                  <span
                    title={opt.label}
                    style={{
                      flex: 1, minWidth: 0, fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)',
                      overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                    }}
                  >
                    {opt.label}
                  </span>
                  <span style={{ flexShrink: 0, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
                    {opt.count} 首
                  </span>
                  <button
                    onClick={() => {
                      // 复用详细筛选的文件夹维度，与搜索 / 其它筛选条件 AND 组合
                      setLibraryFilter({ folder: opt.folder })
                      onClose()
                    }}
                    style={{
                      flexShrink: 0, padding: '2px 10px', fontSize: 'var(--fs-xs)',
                      border: '1px solid var(--border-accent)', background: 'var(--accent-light)',
                      color: 'var(--accent)', borderRadius: 6, cursor: 'pointer',
                    }}
                  >
                    仅查看
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ID3 降级说明 */}
        <div style={{
          marginTop: 14, padding: '10px 12px', borderRadius: 8,
          background: 'var(--glass-subtle)', border: '1px solid var(--border-subtle)',
          fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', lineHeight: 1.6,
        }}>
          ℹ 部分歌曲可能因标签解析失败而仅用文件名推断元数据（ID3 降级）。重新扫描或重探时长可尝试补全。
        </div>

        {/* 结果反馈 */}
        {msg && (
          <div
            role="status"
            style={{
              marginTop: 12,
              padding: '8px 12px',
              borderRadius: 8,
              fontSize: 'var(--fs-xs)',
              background: msg.kind === 'warn' ? 'var(--danger-bg)' : 'var(--glass-base)',
              border: '1px solid ' + (msg.kind === 'warn' ? 'var(--danger-border)' : 'var(--border-accent)'),
              color: msg.kind === 'warn' ? 'var(--danger)' : msg.kind === 'ok' ? 'var(--accent)' : 'var(--text-secondary)',
            }}
          >
            {msg.text}
          </div>
        )}
      </div>
      </div>
    </>
  )
}
