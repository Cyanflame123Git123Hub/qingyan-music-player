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

import React, { useState } from 'react'
import { useLibraryStore } from '@/stores/libraryStore'
import { useUIStore } from '@/stores/uiStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { Icon, type IconName } from '@/components/Icon'

/** 行内结果提示类型 */
type ResultMsg = { kind: 'ok' | 'info' | 'warn'; text: string } | null

export function LibrarySettingsPanel({ onClose }: { onClose: () => void }) {
  const musicFolders = useSettingsStore((s) => s.musicFolders)
  const id3Fallback = useLibraryStore((s) => s.id3Fallback)
  const songsCount = useLibraryStore((s) => s.songs.size)
  const resetLibraryFilter = useUIStore((s) => s.resetLibraryFilter)
  const libraryFilter = useUIStore((s) => s.libraryFilter)

  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<ResultMsg>(null)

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
      try {
        for (const folder of musicFolders) {
          await useLibraryStore.getState().scanFolder(folder)
        }
        await useLibraryStore.getState().pruneStaleSongs()
        useLibraryStore.getState().setError(null)
        return { kind: 'ok', text: '已重新扫描并清理失效条目' }
      } catch (e) {
        return { kind: 'warn', text: `部分文件夹扫描失败：${e instanceof Error ? e.message : '未知错误'}` }
      }
    })

  const handlePrune = () =>
    run('prune', async () => {
      const r = await useLibraryStore.getState().pruneStaleSongs()
      return { kind: 'ok', text: `已清理失效条目：检查 ${r.checked} 首，删除 ${r.removed} 首` }
    })

  const handleDedupe = () =>
    run('dedupe', async () => {
      const r = await useLibraryStore.getState().dedupeNow()
      return { kind: 'ok', text: r.removed > 0 ? `已删除 ${r.removed} 首重复歌曲` : '未发现重复歌曲' }
    })

  const handleProbe = () =>
    run('probe', async () => {
      const n = await useLibraryStore.getState().probeMissingDurations()
      return n > 0
        ? { kind: 'ok', text: `已对 ${n} 首缺失时长的歌曲重新探测（含容器头兜底）` }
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
      desc: '按「名称 + 时长」双维度匹配并删除重复歌曲',
      run: () => void handleDedupe(),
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
