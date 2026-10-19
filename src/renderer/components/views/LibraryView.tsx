/**
 * LibraryView - 音乐库视图
 */

import React, { useRef, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { useLibraryStore, compareSongsByTitle } from '@/stores/libraryStore'
import { useAudioStore } from '@/stores/audioStore'
import { useQueueStore } from '@/stores/queueStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { formatDuration } from '@/utils/helpers'
import { ROW_HEIGHT, OVERSCAN, computeVirtualWindow } from '@/utils/virtualScroll'
// 保留导出：兼容既有测试与外部引用
export { ROW_HEIGHT, OVERSCAN, computeVirtualWindow }
import type { Song } from '@/types'
import { SongDetailPanel } from './SongDetailPanel'
import { Icon } from '@/components/Icon'
import { LazyCover } from '@/components/LazyCover'



/** 虚拟滚动占位行单元格：不能有 padding/border，否则占位行会被撑高 */
const spacerCellStyle: React.CSSProperties = { padding: 0, border: 'none' }

/**
 * 播放曲库中的第 index 首。
 *
 * 队列与当前歌曲必须同时设置：play() 读取的是 audioStore.currentSong，
 * 只调 setQueue 时 play() 会在无 currentSong 时直接返回（点了没反应），
 * 已有歌曲时则会播成上一首。
 */
export function playFromLibrary(songs: Song[], index: number): void {
  if (songs.length === 0) return
  const idx = Math.min(Math.max(0, index), songs.length - 1)
  useQueueStore.getState().setQueue(songs, idx)
  useAudioStore.getState().setSong(songs[idx])
  void useAudioStore.getState().play()
}

export function LibraryView() {
  const songs = useLibraryStore((s) => s.songs)
  const isLoading = useLibraryStore((s) => s.isLoading)
  const loadLibrary = useLibraryStore((s) => s.loadLibrary)
  const scanFolder = useLibraryStore((s) => s.scanFolder)
  const scanProgress = useLibraryStore((s) => s.scanProgress)
  const error = useLibraryStore((s) => s.error)
  const musicFolders = useSettingsStore((s) => s.musicFolders)
  const [editingSong, setEditingSong] = useState<Song | null>(null)
  const [scanning, setScanning] = useState(false)
  // P1-#8: 部分文件夹扫描失败时，记录失败项（含原因）并报告给用户
  const [rescanErrors, setRescanErrors] = useState<{ folder: string; reason: string }[]>([])
  // P2-#4: 本地控制"是否隐藏 ID3 降级横幅"（store 里的 id3Fallback 是全局最近值，
  // 一旦 > 0 就渲染，本地 dismissed 让用户可以手动关闭，下次扫描若仍有降级会再显示）
  const [id3FallbackDismissed, setId3FallbackDismissed] = useState(false)
  const id3Fallback = useLibraryStore((s) => s.id3Fallback)
  // P2-#6: 最近一次扫描结果（已扫过 / 本次新增），null 表示尚无结果
  const scanResult = useLibraryStore((s) => s.scanResult)
  // 用户手动关闭后，若 store 里 id3Fallback 再次变化（如新扫描又出现降级），重新显示
  // 仅在 0 → 非 0 转换时重置 dismissed；持续非 0 时不重置（避免关闭后立刻重显）
  const prevId3FallbackRef = useRef(0)
  React.useEffect(() => {
    if (id3Fallback > 0 && prevId3FallbackRef.current === 0) {
      setId3FallbackDismissed(false)
    }
    prevId3FallbackRef.current = id3Fallback
  }, [id3Fallback])

  // P2-#6: scanResult 每次扫描完成都是新对象，引用变化时重置 dismissed，让用户看到最新结果
  const [scanResultDismissed, setScanResultDismissed] = useState(false)
  const prevScanResultRef = useRef(scanResult)
  React.useEffect(() => {
    if (scanResult && scanResult !== prevScanResultRef.current) {
      setScanResultDismissed(false)
    }
    prevScanResultRef.current = scanResult
  }, [scanResult])

  // 刷新列表（保存后调用）
  const refresh = () => { setEditingSong(null); loadLibrary() }

  const songList = useMemo(
    () => Array.from(songs.values()).sort(compareSongsByTitle),
    [songs],
  )

  // ===== 虚拟滚动：只渲染可视区 ± OVERSCAN 行 =====
  // 曲目上千时，整表一次性挂载会在主线程上阻塞数百毫秒到数秒（并占用数百 MB），
  // 实测 5000 行为约 2.9s / +720MB，故改为按滚动位置窗口化渲染。
  const scrollRef = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(0)
  const pendingScrollTop = useRef(0)
  const rafId = useRef<number | null>(null)
  const hasSongs = songList.length > 0

  // 可视区高度：容器尺寸随窗口/播放栏变化，用 ResizeObserver 跟随
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const measure = () => setViewportHeight(el.clientHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasSongs])

  useEffect(() => () => {
    if (rafId.current !== null) cancelAnimationFrame(rafId.current)
  }, [])

  // 滚动用 rAF 合并、最新值胜出：一帧内多次滚动只触发一次重渲染
  const handleScroll = (event: React.UIEvent<HTMLDivElement>) => {
    pendingScrollTop.current = event.currentTarget.scrollTop
    if (rafId.current !== null) return
    rafId.current = requestAnimationFrame(() => {
      rafId.current = null
      setScrollTop(pendingScrollTop.current)
    })
  }

  const { start, end, topPad, bottomPad } = computeVirtualWindow(
    scrollTop,
    viewportHeight,
    songList.length
  )

  // 全部播放
  const handlePlayAll = () => {
    playFromLibrary(songList, 0)
  }

  // 重新扫描所有音乐文件夹
  const handleRescan = async () => {
    if (musicFolders.length === 0) { alert('请先在设置中添加音乐文件夹'); return }
    setScanning(true)
    setRescanErrors([])
    try {
      // P1-#8: scanFolder 失败时会 rethrow（已写入 store.error），逐个收集失败文件夹及其原因
      const failedFolders: { folder: string; reason: string }[] = []
      for (const folder of musicFolders) {
        try {
          await scanFolder(folder)
        } catch (e) {
          failedFolders.push({
            folder,
            reason: e instanceof Error ? e.message : '未知错误',
          })
        }
      }
      // 有失败文件夹时：清空 store.error（避免单个错误页面遮蔽汇总横幅），
      // 由 rescanErrors 横幅展示全部失败项及原因；全部成功时清除 error
      if (failedFolders.length > 0) {
        setRescanErrors(failedFolders)
        useLibraryStore.getState().setError(null)
      } else {
        useLibraryStore.getState().setError(null)
      }
      // 清理已失效的歌曲条目（磁盘文件已改名/删除、目录已移除）
      // 必须在 refresh() 之前完成，确保 loadLibrary 从 IndexedDB 读到的是清理后的数据
      await useLibraryStore.getState().pruneStaleSongs()
      refresh()
    } finally { setScanning(false) }
  }

  if (isLoading) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: 'var(--text-muted)' }}>
        加载中...
      </div>
    )
  }

  // P0-C: 启动/扫描致命错误不能被空态吞掉 —— 先展示错误与重试，再兜底空态
  if (error) {
    return (
      <div style={{ textAlign: 'center', padding: '60px 20px' }}>
        <div style={{ marginBottom: 16 }}><Icon name="AlertTriangle" size="xl" /></div>
        <p style={{ fontSize: 'var(--fs-lg)', color: 'var(--text-primary)' }}>{error}</p>
        <p style={{ fontSize: 'var(--fs-sm)', marginTop: 8, opacity: 0.6 }}>可能是文件夹访问失败或音乐库加载异常</p>
        <button
          onClick={() => {
            const store = useLibraryStore.getState()
            store.setError(null)
            // 先重载 IndexedDB,再扫描已配置的文件夹(若有的话),使"重试"真正生效
            void store.loadLibrary().then(() => {
              for (const folder of musicFolders) {
                void useLibraryStore.getState().scanFolder(folder)
              }
            })
          }}
          style={{
            marginTop: 16,
            padding: '6px 16px',
            fontSize: 'var(--fs-md)',
            color: 'var(--text-primary)',
            background: 'var(--glass-subtle)',
            border: '1px solid var(--border-accent)',
            borderRadius: 6,
            cursor: 'pointer',
          }}
        >
          重试加载
        </button>
      </div>
    )
  }

  if (songList.length === 0) {
    return (
      <div style={{ textAlign: 'center', padding: '60px 20px', color: 'var(--text-muted)' }}>
        <div style={{ marginBottom: 16 }}><Icon name="Library" size="xl" /></div>
        <p style={{ fontSize: 'var(--fs-lg)' }}>音乐库为空</p>
        <p style={{ fontSize: 'var(--fs-sm)', marginTop: 8, opacity: 0.6 }}>请在设置中添加音乐文件夹</p>
      </div>
    )
  }

  return (
    <>
      <div style={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden', paddingBottom: 'var(--player-bar-height)' }}>
        <div
          style={{
            padding: '16px 20px',
            borderBottom: '1px solid var(--border-subtle)',
            flexShrink: 0,
            background: 'var(--glass-subtle)',
            backdropFilter: 'blur(var(--blur-xs))',
            WebkitBackdropFilter: 'blur(var(--blur-xs))',
            display: 'flex',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <span style={{ fontSize: 'var(--fs-lg)', fontWeight: 600 }}>音乐库</span>
          <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>{songList.length} 首歌曲</span>
          <div style={{ flex: 1 }} />
          <button
            onClick={handlePlayAll}
            title="全部播放"
            style={{
              display: 'flex', alignItems: 'center', gap: 5,
              padding: '5px 12px', borderRadius: 6,
              border: '1px solid var(--border-glass)',
              background: 'var(--accent)', color: 'var(--text-on-accent)',
              cursor: 'pointer', fontSize: 'var(--fs-sm)', fontWeight: 500,
              transition: 'all var(--transition-fast)',
            }}
            onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.opacity = '0.85' }}
            onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.opacity = '1' }}
          >
            <Icon name="Play" size="xs" />全部播放
          </button>
          <button
            onClick={handleRescan}
            disabled={scanning}
            title="重新扫描音乐文件夹"
            style={{
              display: 'flex', alignItems: 'center', gap: 5,
              padding: '5px 12px', borderRadius: 6,
              border: '1px solid var(--border-glass)',
              background: 'transparent', color: 'var(--text-secondary)',
              cursor: scanning ? 'not-allowed' : 'pointer', fontSize: 'var(--fs-sm)',
              transition: 'all var(--transition-fast)', opacity: scanning ? 0.6 : 1,
            }}
            onMouseEnter={(e) => { if (!scanning) (e.currentTarget as HTMLButtonElement).style.background = 'var(--glass-hover)' }}
            onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}
          >
            <Icon name={scanning ? 'Loader' : 'RefreshCw'} size="xs" />
            {scanning ? (scanProgress ? `扫描中 ${scanProgress.done}/${scanProgress.total}` : '扫描中…') : '重新扫描'}
          </button>
        </div>
        {/* P1-#8: 部分文件夹扫描失败 → 内联可关闭横幅（非阻塞，不遮挡列表） */}
        {rescanErrors.length > 0 && (
          <div
            role="alert"
            style={{
              padding: '8px 20px',
              fontSize: 'var(--fs-sm)',
              color: 'var(--danger)',
              background: 'var(--danger-bg-strong)',
              borderBottom: '1px solid var(--danger-border)',
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              flexShrink: 0,
            }}
          >
            <span style={{ flex: 1, wordBreak: 'break-all' }}>
              ⚠️ {rescanErrors.length} 个文件夹扫描失败：
              {rescanErrors.map((e) => `${e.folder}（${e.reason}）`).join('、')}
            </span>
            <button
              onClick={() => setRescanErrors([])}
              title="关闭提示"
              aria-label="关闭提示"
              style={{
                background: 'transparent', border: 'none', color: 'var(--danger)',
                cursor: 'pointer', fontSize: 'var(--fs-body)', padding: '2px 6px',
                lineHeight: 1,
              }}
            >
              ×
            </button>
          </div>
        )}
        {/* P2-#6: 扫描结果反馈（已扫过 N 首 / 本次新增 M 首） */}
        {scanResult && !scanResultDismissed && (
          <div
            role="status"
            style={{
              padding: '6px 20px',
              fontSize: 'var(--fs-sm)',
              color: 'var(--text-secondary)',
              background: scanResult.added > 0
                ? 'var(--success-bg)'
                : 'var(--neutral-bg)',
              borderBottom: scanResult.added > 0
                ? '1px solid var(--success-border)'
                : '1px solid var(--neutral-border)',
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              flexShrink: 0,
            }}
          >
            <span style={{ flex: 1 }}>
              {scanResult.added > 0
                ? `✅ 已扫过 ${scanResult.existing} 首，本次新增 ${scanResult.added} 首`
                : `✅ 已扫过 ${scanResult.existing} 首，未发现新增歌曲`}
            </span>
            <button
              onClick={() => setScanResultDismissed(true)}
              title="关闭提示"
              aria-label="关闭提示"
              style={{
                background: 'transparent', border: 'none', color: 'var(--text-secondary)',
                cursor: 'pointer', fontSize: 'var(--fs-body)', padding: '2px 6px', lineHeight: 1,
              }}
            >
              ×
            </button>
          </div>
        )}
        {/* P2-#4: ID3 标签降级横幅（部分歌曲只能用文件名推断元数据） */}
        {id3Fallback > 0 && !id3FallbackDismissed && (
          <div
            role="status"
            style={{
              padding: '6px 20px',
              fontSize: 'var(--fs-sm)',
              color: 'var(--text-secondary)',
              background: 'var(--warning-bg)',
              borderBottom: '1px solid var(--warning-border)',
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              flexShrink: 0,
            }}
          >
            <span style={{ flex: 1 }}>
              ℹ️ {id3Fallback} 首歌曲标签解析失败，已使用文件名推断元数据
            </span>
            <button
              onClick={() => setId3FallbackDismissed(true)}
              title="关闭提示"
              aria-label="关闭提示"
              style={{
                background: 'transparent', border: 'none', color: 'var(--text-secondary)',
                cursor: 'pointer', fontSize: 'var(--fs-body)', padding: '2px 6px', lineHeight: 1,
              }}
            >
              ×
            </button>
          </div>
        )}
        <div ref={scrollRef} onScroll={handleScroll} style={{ flex: 1, overflow: 'auto' }}>
          <table className="data-table" style={{ minWidth: 860 }}>
            <thead>
              <tr style={{ position: 'sticky', top: 0, background: 'var(--bg-secondary)', zIndex: 1 }}>
                <th style={{ ...thStyle, width: 36, textAlign: 'center' }}></th>
                <th style={{ ...thStyle, minWidth: 160 }}>标题</th>
                <th style={{ ...thStyle, minWidth: 100 }}>艺术家</th>
                <th style={{ ...thStyle, minWidth: 100 }}>专辑</th>
                <th style={{ ...thStyle, width: 52 }}>年份</th>
                <th style={{ ...thStyle, width: 80 }}>流派</th>
                <th style={{ ...thStyle, width: 60, textAlign: 'right' }}>时长</th>
                <th style={{ ...thStyle, width: 100, textAlign: 'center' }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {topPad > 0 && (
                <tr style={{ height: topPad }}>
                  <td colSpan={8} style={spacerCellStyle} />
                </tr>
              )}
              {songList.slice(start, end).map((song, i) => {
                // idx 必须是全局索引：播放时要按曲库中的真实位置设置队列
                const idx = start + i
                return (
                <tr key={song.id} style={{ ...trStyle, height: ROW_HEIGHT }}>
                  <td style={{ ...tdStyle, textAlign: 'center', width: 36 }}>
                    <button
                      onClick={() => playFromLibrary(songList, idx)}
                      title={`播放 ${song.title}`}
                      aria-label={`播放 ${song.title}`}
                      style={{
                        background: 'none', border: 'none', cursor: 'pointer',
                        color: 'var(--text-muted)', padding: '2px 4px',
                        borderRadius: 4, fontSize: 'var(--fs-body)', lineHeight: 1,
                        transition: 'color var(--transition-fast)',
                      }}
                      onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--accent)' }}
                      onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-muted)' }}
                    >
                      <Icon name="Play" size="sm" />
                    </button>
                  </td>
                  <td style={{ ...tdStyle, fontWeight: 500, maxWidth: 200 }}>
                    {song.cover ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <LazyCover src={song.cover} alt={song.title} />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{song.title}</span>
                      </div>
                    ) : (
                      song.title
                    )}
                  </td>
                  <td style={{ ...tdStyle, color: 'var(--text-secondary)', maxWidth: 140 }}>{song.artist}</td>
                  <td style={{ ...tdStyle, color: 'var(--text-secondary)', maxWidth: 140 }}>{song.album}</td>
                  <td className="col-muted" style={{ ...tdStyle, width: 52 }}>{song.year ?? '—'}</td>
                  <td className="col-muted" style={{ ...tdStyle, width: 80 }}>{song.genre ?? '—'}</td>
                  <td className="col-muted" style={{ ...tdStyle, textAlign: 'right', width: 56 }}>
                    {formatDuration(song.duration)}
                  </td>
                  <td style={{ ...tdStyle, textAlign: 'center', width: 100 }}>
                    <button
                      onClick={() => setEditingSong(song)}
                      title="编辑元数据"
                      aria-label="编辑元数据"
                      style={{
                        background: 'none',
                        border: '1px solid var(--border-subtle)',
                        borderRadius: 6,
                        color: 'var(--text-muted)',
                        cursor: 'pointer',
                        padding: '3px 8px',
                        fontSize: 'var(--fs-xs)',
                        transition: 'all var(--transition-fast)',
                      }}
                      onMouseEnter={(e) => {
                        const el = e.currentTarget as HTMLButtonElement
                        el.style.background = 'var(--glass-hover)'
                        el.style.color = 'var(--text-primary)'
                        el.style.borderColor = 'var(--border-highlight)'
                      }}
                      onMouseLeave={(e) => {
                        const el = e.currentTarget as HTMLButtonElement
                        el.style.background = 'none'
                        el.style.color = 'var(--text-muted)'
                        el.style.borderColor = 'var(--border-subtle)'
                      }}
                    >
                      编辑
                    </button>
                  </td>
                </tr>
                )
              })}
              {bottomPad > 0 && (
                <tr style={{ height: bottomPad }}>
                  <td colSpan={8} style={spacerCellStyle} />
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {editingSong && <SongDetailPanel song={editingSong} onClose={refresh} />}
    </>
  )
}

const thStyle: React.CSSProperties = {
  textAlign: 'left',
  color: 'var(--text-muted)',
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.06em',
  borderBottom: '1px solid var(--border-subtle)',
  whiteSpace: 'nowrap',
}

const trStyle: React.CSSProperties = {
  transition: 'background var(--transition-fast)',
  cursor: 'default',
}

const tdStyle: React.CSSProperties = {
  borderBottom: '1px solid var(--border-subtle)',
  color: 'var(--text-primary)',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
}
