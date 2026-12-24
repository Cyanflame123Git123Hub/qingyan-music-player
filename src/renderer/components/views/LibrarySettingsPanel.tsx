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
import { deriveFolderOptions, OTHER_FOLDER } from '@/utils/libraryFilter'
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
  /** 清理失效前预检结果：非空时展示确认条（避免直接删条目） */
  const [stalePreview, setStalePreview] = useState<Song[] | null>(null)
  /** 新增文件夹的待授权目录（先明示「将授权读取以下目录」再执行） */
  const [pendingDir, setPendingDir] = useState<string | null>(null)
  /** 移除文件夹的二次确认（防误点） */
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null)
  const lastScanTime = useLibraryStore((s) => s.lastScanTime)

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

  // 第一步：预检失效条目（只读 stat，不删条目）
  const handlePrunePreview = () =>
    run('prune', async () => {
      const stale = await useLibraryStore.getState().previewStaleSongs()
      setStalePreview(stale)
      return stale.length > 0
        ? { kind: 'warn', text: `发现 ${stale.length} 首文件已缺失，确认后才会移除` }
        : { kind: 'ok', text: '未发现失效条目（文件均存在）' }
    })

  // 第二步：确认后再真正清理（内部按 missing===true 才删，保守保留不可判定项）
  const handlePruneConfirm = () =>
    run('prune-confirm', async () => {
      const r = await useLibraryStore.getState().pruneStaleSongs()
      setStalePreview(null)
      return { kind: 'ok', text: `已清理失效条目：检查 ${r.checked} 首，删除 ${r.removed} 首` }
    })

  /** 添加音乐文件夹：选目录 → 可扫描性预检 → 明示授权范围 → 确认后授权并扫描 */
  const handleAddFolder = () =>
    run('add-folder', async () => {
      const api = window.electronAPI
      if (!api?.openDirectory) return { kind: 'warn', text: '该功能仅在桌面应用中可用' }
      const dir = await api.openDirectory()
      if (!dir) return null
      const check = await api.validateMusicRoot?.(dir)
      if (check && !check.ok) return { kind: 'warn', text: check.reason ?? '该文件夹不能添加为音乐库' }
      if (musicFolders.includes(dir)) return { kind: 'warn', text: '该文件夹已在列表中，无需重复添加' }
      setPendingDir(dir)
      return { kind: 'info', text: '确认授权后将扫描该文件夹' }
    })

  const handleConfirmAddFolder = () =>
    run('add-folder-confirm', async () => {
      const dir = pendingDir
      if (!dir) return null
      setPendingDir(null)
      const authorized = await window.electronAPI.authorizeDirectory(dir)
      if (!authorized) return { kind: 'warn', text: '授权未通过：请重新从系统对话框选择目录' }
      const folders = [...musicFolders, dir]
      useSettingsStore.getState().setMusicFolders(folders)
      useLibraryStore.getState().setFolders(new Map(folders.map((f) => [f, []])))
      await useLibraryStore.getState().scanFolder(dir, { index: folders.length, total: folders.length })
      return { kind: 'ok', text: `已添加并扫描：${dir}` }
    })

  /** 移除音乐文件夹：只解除归属，不动已入库歌曲（可用「清理失效条目」回收） */
  const handleRemoveFolder = (dir: string) => {
    if (confirmRemove !== dir) {
      setConfirmRemove(dir)
      return
    }
    setConfirmRemove(null)
    const folders = musicFolders.filter((f) => f !== dir)
    useSettingsStore.getState().setMusicFolders(folders)
    useLibraryStore.getState().setFolders(new Map(folders.map((f) => [f, []])))
    setMsg({ kind: 'info', text: `已移除文件夹（歌曲仍保留，可再用「清理失效条目」回收）：${dir}` })
  }

  const handleOpenFolder = async (dir: string) => {
    const ok = await window.electronAPI?.openFolder?.(dir)
    if (!ok) setMsg({ kind: 'warn', text: '无法打开该文件夹（可能已被移动或未授权）' })
  }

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
      desc: '检查文件是否已改名/删除，先预检再确认移除',
      run: () => void handlePrunePreview(),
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
          <span>最后扫描：{lastScanTime ? new Date(lastScanTime).toLocaleString('zh-CN', { hour12: false }) : '尚未扫描'}</span>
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

        {/* 失效条目确认条：预检到的缺失文件在用户确认后才移除 */}
        {stalePreview && stalePreview.length > 0 && (
          <div
            role="alert"
            style={{
              marginBottom: 12, padding: '8px 12px', borderRadius: 8,
              background: 'var(--warning-bg)', border: '1px solid var(--warning-border)',
              fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)',
            }}
          >
            <div style={{ marginBottom: 6, maxHeight: 96, overflowY: 'auto', lineHeight: 1.6 }}>
              {stalePreview.slice(0, 20).map((s) => (
                <div key={s.id} title={s.path} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  · {s.title} — {s.path}
                </div>
              ))}
              {stalePreview.length > 20 && <div>· 其余 {stalePreview.length - 20} 首…</div>}
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                onClick={() => void handlePruneConfirm()}
                disabled={busy !== null}
                style={{
                  padding: '4px 12px', borderRadius: 6, fontSize: 'var(--fs-xs)',
                  border: '1px solid var(--danger-border)', background: 'var(--danger-bg-strong)',
                  color: 'var(--danger)', cursor: busy ? 'wait' : 'pointer',
                }}
              >
                确认移除 {stalePreview.length} 首
              </button>
              <button
                onClick={() => { setStalePreview(null); setMsg(null) }}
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

        {/* 音乐文件夹：计数 / 仅查看 / 打开目录 / 移除 / 添加 */}
        <div style={{ marginTop: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
            <span style={{ flex: 1, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>音乐文件夹</span>
            <button
              onClick={() => void handleAddFolder()}
              disabled={busy !== null}
              style={{
                padding: '3px 10px', fontSize: 'var(--fs-xs)', borderRadius: 6,
                border: '1px solid var(--border-accent)', background: 'var(--accent-light)',
                color: 'var(--accent)', cursor: busy ? 'wait' : 'pointer',
              }}
            >
              添加文件夹
            </button>
          </div>

          {/* 新目录授权确认：先明示「将授权读取以下目录」再执行（与设置页同口径） */}
          {pendingDir && (
            <div
              role="alert"
              style={{
                marginBottom: 8, padding: '8px 10px', borderRadius: 8,
                background: 'var(--accent-light)', border: '1px solid var(--border-accent)',
                fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)',
              }}
            >
              <div style={{ marginBottom: 6, wordBreak: 'break-all' }}>将授权读取并扫描：{pendingDir}</div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  onClick={() => void handleConfirmAddFolder()}
                  disabled={busy !== null}
                  style={{
                    padding: '3px 12px', borderRadius: 6, fontSize: 'var(--fs-xs)',
                    border: '1px solid var(--border-accent)', background: 'var(--accent-light)',
                    color: 'var(--accent)', cursor: busy ? 'wait' : 'pointer',
                  }}
                >
                  确认授权并扫描
                </button>
                <button
                  onClick={() => setPendingDir(null)}
                  style={{
                    padding: '3px 12px', borderRadius: 6, fontSize: 'var(--fs-xs)',
                    border: '1px solid var(--border-subtle)', background: 'transparent',
                    color: 'var(--text-secondary)', cursor: 'pointer',
                  }}
                >
                  取消
                </button>
              </div>
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {musicFolders.length === 0 && (
              <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>尚未添加音乐文件夹</div>
            )}
            {musicFolders.map((folder) => {
              const count = folderOptions.find((o) => o.folder === folder)?.count ?? 0
              const removing = confirmRemove === folder
              return (
                <div
                  key={folder}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 8,
                    padding: '6px 10px', borderRadius: 8,
                    background: 'var(--glass-base)', border: '1px solid var(--border-subtle)',
                  }}
                >
                  <Icon name="Folder" size="xs" style={{ color: 'var(--accent)', flexShrink: 0 }} />
                  <span
                    title={folder}
                    style={{
                      flex: 1, minWidth: 0, fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)',
                      overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                    }}
                  >
                    {folder}
                  </span>
                  <span style={{ flexShrink: 0, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{count} 首</span>
                  <button
                    onClick={() => {
                      // 复用详细筛选的文件夹维度，与搜索 / 其它筛选条件 AND 组合
                      setLibraryFilter({ folder })
                      onClose()
                    }}
                    style={{
                      flexShrink: 0, padding: '2px 8px', fontSize: 'var(--fs-xs)',
                      border: '1px solid var(--border-accent)', background: 'var(--accent-light)',
                      color: 'var(--accent)', borderRadius: 6, cursor: 'pointer',
                    }}
                  >
                    仅查看
                  </button>
                  <button
                    onClick={() => void handleOpenFolder(folder)}
                    title="在系统文件管理器中打开"
                    style={{
                      flexShrink: 0, padding: '2px 8px', fontSize: 'var(--fs-xs)',
                      border: '1px solid var(--border-subtle)', background: 'transparent',
                      color: 'var(--text-secondary)', borderRadius: 6, cursor: 'pointer',
                    }}
                  >
                    打开
                  </button>
                  <button
                    onClick={() => handleRemoveFolder(folder)}
                    title="仅解除归属，不删除已入库歌曲"
                    style={{
                      flexShrink: 0, padding: '2px 8px', fontSize: 'var(--fs-xs)',
                      border: '1px solid ' + (removing ? 'var(--danger-border)' : 'var(--border-subtle)'),
                      background: removing ? 'var(--danger-bg)' : 'transparent',
                      color: removing ? 'var(--danger)' : 'var(--text-secondary)',
                      borderRadius: 6, cursor: 'pointer',
                    }}
                  >
                    {removing ? '确认移除' : '移除'}
                  </button>
                </div>
              )
            })}
            {/* 「其他导入」：不在任何配置文件夹内的歌曲（文件关联 / 手动导入） */}
            {folderOptions
              .filter((o) => o.folder === OTHER_FOLDER)
              .map((opt) => (
                <div
                  key={opt.folder}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 8,
                    padding: '6px 10px', borderRadius: 8,
                    background: 'var(--glass-subtle)', border: '1px dashed var(--border-subtle)',
                  }}
                >
                  <Icon name="Folder" size="xs" style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                  <span style={{ flex: 1, minWidth: 0, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{opt.label}</span>
                  <span style={{ flexShrink: 0, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{opt.count} 首</span>
                  <button
                    onClick={() => {
                      setLibraryFilter({ folder: opt.folder })
                      onClose()
                    }}
                    style={{
                      flexShrink: 0, padding: '2px 8px', fontSize: 'var(--fs-xs)',
                      border: '1px solid var(--border-subtle)', background: 'transparent',
                      color: 'var(--text-secondary)', borderRadius: 6, cursor: 'pointer',
                    }}
                  >
                    仅查看
                  </button>
                </div>
              ))}
          </div>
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
