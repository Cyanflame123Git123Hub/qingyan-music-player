/**
 * SongContextMenu - 歌曲操作菜单（行内竖三点与鼠标右键共用）
 *
 * 菜单项固定五项，术语与播放器习惯对齐：
 * - 下一首播放：只入队不切歌（requestNextPlay 共享动作）
 * - 添加到歌单：展开当前歌单列表，点击即加入
 * - 查看歌曲信息：就地弹出 SongDetailView（不关闭菜单宿主，关闭详情后一起收起）
 * - 查看歌词：就地弹出歌词小窗预览（不跳页、不改变播放）；小窗内再选「在歌词页打开」
 * - 打开文件所在位置：经主进程 shell.showItemInFolder 定位（受授权目录限制）
 *
 * 实现要点：
 * - createPortal 到 body，避免被表格 overflow 裁剪 / 被虚拟滚动行卸载带走
 * - 定位按视口夹紧，靠近屏幕右/下边缘时自动回退到可视范围内
 * - 点击外部、Esc、窗口 resize / blur 均关闭；详情打开期间不响应外部点击
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Song } from '@/types'
import { Icon } from '@/components/Icon'
import { usePlaylistStore } from '@/stores/playlistStore'
import { isSmartPlaylist } from '@/types/playlist'
import { useLibraryStore } from '@/stores/libraryStore'
import { useAudioStore } from '@/stores/audioStore'
import { useUIStore } from '@/stores/uiStore'
import { requestNextPlay } from '@/utils/requestNextPlay'
import { SongDetailView } from '@/components/views/SongDetailView'

/** 菜单固定宽度：定位夹紧与「添加到歌单」子列表共用 */
const MENU_WIDTH = 196

interface SongContextMenuProps {
  song: Song
  /** 视口坐标（右键位置或三点按钮位置） */
  x: number
  y: number
  onClose: () => void
  /** 「查看歌曲信息」里的编辑入口；缺省时回退到 uiStore 全局编辑面板（Shell 挂载） */
  onEdit?: (song: Song) => void
  /** 「查看歌曲信息」里的播放入口；缺省时按单曲播放 */
  onPlay?: (song: Song) => void
}

export function SongContextMenu({ song, x, y, onClose, onEdit, onPlay }: SongContextMenuProps) {
  const playlists = usePlaylistStore((s) => s.playlists)
  // 只有手动歌单可手动加歌：智能歌单内容由规则实时派生，songIds 恒为空
  const manualPlaylists = playlists.filter((p) => !isSmartPlaylist(p))
  const hasSmartPlaylists = manualPlaylists.length !== playlists.length
  // 该条目是否已被判定「磁盘文件缺失」（由预检 / 清理的全库 stat 结论写入）
  const stale = useLibraryStore((s) => s.staleIds.has(song.id))
  const removeSongsByIds = useLibraryStore((s) => s.removeSongsByIds)
  const menuRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ x, y })
  const [playlistOpen, setPlaylistOpen] = useState(false)
  const [detailSong, setDetailSong] = useState<Song | null>(null)
  const [busy, setBusy] = useState(false)

  // 视口夹紧：菜单实际尺寸在渲染后才可知，故首帧放在点击点，随后按需回拉
  useLayoutEffect(() => {
    const el = menuRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const maxX = Math.max(8, window.innerWidth - rect.width - 8)
    const maxY = Math.max(8, window.innerHeight - rect.height - 8)
    setPos({ x: Math.min(Math.max(8, x), maxX), y: Math.min(Math.max(8, y), maxY) })
  }, [x, y, playlistOpen])

  // 外部点击 / Esc / 窗口变化关闭；详情打开时不监听（详见组件注释）
  useEffect(() => {
    if (detailSong) return
    const onPointerDown = (event: MouseEvent) => {
      const el = menuRef.current
      if (el && !el.contains(event.target as Node)) onClose()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    // 捕获阶段监听：避免行内 onClick 先执行后菜单仍残留
    document.addEventListener('mousedown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', onClose)
    window.addEventListener('blur', onClose)
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', onClose)
      window.removeEventListener('blur', onClose)
    }
  }, [detailSong, onClose])

  const handlePlayNext = useCallback(() => {
    requestNextPlay(song)
    onClose()
  }, [song, onClose])

  const handleAddToPlaylist = useCallback(async (playlistId: string, playlistName: string) => {
    const target = usePlaylistStore.getState().playlists.find((p) => p.id === playlistId)
    if (!target || isSmartPlaylist(target)) return
    setBusy(true)
    try {
      await usePlaylistStore.getState().addSong(playlistId, song)
      useUIStore.getState().pushInfoMessage(`已添加到歌单：${playlistName}`)
      onClose()
    } catch (e) {
      useUIStore.getState().pushAudioError(`添加到歌单失败：${e instanceof Error ? e.message : '未知错误'}`)
    } finally {
      setBusy(false)
    }
  }, [song, onClose])

  const handleShowLyrics = useCallback(() => {
    // L7：就地弹出歌词小窗（只读预览），不切换 tab、不改播放；锚点为菜单弹出位置
    useUIStore.getState().setLyricPreview({ song, x, y })
    onClose()
  }, [song, x, y, onClose])

  /** 查看专辑：切到音乐库并按专辑筛选（LibraryFilter.album 子串匹配） */
  const handleViewAlbum = useCallback(() => {
    const album = song.album?.trim()
    if (!album) {
      useUIStore.getState().pushInfoMessage('该歌曲没有专辑信息')
      onClose()
      return
    }
    const ui = useUIStore.getState()
    ui.setLibraryFilter({ album })
    ui.setSearchQuery('')
    ui.setTab('library')
    onClose()
  }, [song, onClose])

  const handleRevealInFolder = useCallback(async () => {
    const api = window.electronAPI
    if (!api?.showItemInFolder) {
      useUIStore.getState().pushInfoMessage('该功能仅在桌面应用中可用')
      onClose()
      return
    }
    const ok = await api.showItemInFolder(song.path)
    useUIStore.getState().pushInfoMessage(
      ok ? `已在文件管理器中定位：${song.title}` : '无法打开所在位置（文件不存在或目录未授权）',
    )
    onClose()
  }, [song, onClose])

  const handleShowDetail = useCallback(() => {
    setDetailSong(song)
  }, [song])

  /**
   * 单条移除失效条目：只删曲库记录，绝不触碰磁盘文件。
   * 复用 removeSongsByIds —— 已含 CAS 删库、内存 Map、播放队列/当前曲、分类表与封面级联。
   */
  const handleRemoveStale = useCallback(async () => {
    setBusy(true)
    try {
      await removeSongsByIds([song.id])
      useUIStore.getState().pushInfoMessage(`已移除失效条目：${song.title}`)
    } finally {
      setBusy(false)
      onClose()
    }
  }, [song, removeSongsByIds, onClose])

  const handleDetailPlay = useCallback((target: Song) => {
    if (onPlay) { onPlay(target); return }
    const audio = useAudioStore.getState()
    audio.setSong(target)
    void audio.play()
  }, [onPlay])

  if (detailSong) {
    return createPortal(
      <SongDetailView
        song={detailSong}
        onClose={() => { setDetailSong(null); onClose() }}
        onEdit={(target) => {
          setDetailSong(null)
          onClose()
          // 局部入口优先（音乐库 / 封面图库管理页）；其余页面回退到全局编辑面板，
          // 避免「查看歌曲信息 → 编辑歌曲」在播放页 / 专辑页 / 歌单页 / 全局右键下点击无反应
          if (onEdit) onEdit(target)
          else useUIStore.getState().requestGlobalEdit(target)
        }}

        onPlay={handleDetailPlay}
      />,
      document.body,
    )
  }

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={`歌曲操作：${song.title?.trim() || '未命名歌曲'}`}
      style={{
        position: 'fixed',
        left: pos.x,
        top: pos.y,
        width: MENU_WIDTH,
        zIndex: 1200,
        // 小窗口下展开「添加到歌单」后仍保持在视口内，不裁掉底部菜单项
        maxHeight: 'calc(100vh - 16px)',
        overflowY: 'auto',
        padding: 6,
        borderRadius: 10,
        background: 'var(--glass-panel, var(--bg-secondary))',
        backdropFilter: 'blur(var(--blur-md, 12px))',
        WebkitBackdropFilter: 'blur(var(--blur-md, 12px))',
        border: '1px solid var(--border-glass, var(--border-subtle))',
        boxShadow: '0 12px 32px var(--shadow-deep)',
      }}
    >
      <div style={{ padding: '4px 8px 6px', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {/* 头部展示「标题 · 艺术家」：无标签的音频（如测试夹具）标题会退化成文件名，
            叠加艺术家后仍能判断是哪首歌，避免只剩一串裸文件名显得像内部标识 */}
        {song.title?.trim() || '未命名歌曲'}
        <span style={{ marginLeft: 6 }}>· {song.artist?.trim() || '未知艺术家'}</span>
      </div>
      <MenuItem icon="ListPlus" label="下一首播放" onClick={handlePlayNext} />
      <MenuItem
        icon="ListMusic"
        label="添加到歌单"
        expandable
        expanded={playlistOpen}
        onClick={() => setPlaylistOpen((v) => !v)}
      />
      {playlistOpen && (
        <div style={{ maxHeight: 180, overflowY: 'auto', margin: '2px 0 4px', borderTop: '1px solid var(--border-subtle)', paddingTop: 4 }}>
          {manualPlaylists.length === 0 ? (
            <div style={{ padding: '6px 10px', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', whiteSpace: 'normal', lineHeight: 1.5 }}>
              {playlists.length === 0
                ? '暂无歌单，请先在歌单页创建'
                : '暂无可手动添加的歌单（智能歌单按规则实时派生，无需手动添加）'}
            </div>
          ) : (
            manualPlaylists.map((p) => (
              <button
                key={p.id}
                role="menuitem"
                disabled={busy}
                onClick={() => void handleAddToPlaylist(p.id, p.name)}
                title={`添加到 ${p.name}`}
                style={{
                  width: '100%', textAlign: 'left', display: 'block',
                  padding: '6px 10px 6px 30px', borderRadius: 6, border: 'none',
                  background: 'transparent', color: 'var(--text-secondary)',
                  fontSize: 'var(--fs-sm)', cursor: busy ? 'wait' : 'pointer',
                  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                }}
                onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'var(--glass-hover)' }}
                onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}
              >
                {p.name}
              </button>
            ))
          )}
        </div>
      )}
      {playlistOpen && hasSmartPlaylists && manualPlaylists.length > 0 && (
        <div style={{ padding: '0 10px 4px 30px', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', whiteSpace: 'normal', lineHeight: 1.5 }}>
          智能歌单按规则自动派生，不在手动添加列表
        </div>
      )}
      <MenuItem icon="Info" label="查看歌曲信息" onClick={handleShowDetail} />
      <MenuItem icon="FileText" label="查看歌词" onClick={handleShowLyrics} />
      <MenuItem icon="Disc3" label="查看专辑" onClick={handleViewAlbum} />
      <MenuItem icon="FolderOpen" label="打开文件所在位置" onClick={() => void handleRevealInFolder()} />
      {/* 仅在已判定文件缺失时出现：正常歌曲不提供「从曲库移除」，避免误删 */}
      {stale && (
        <MenuItem icon="Trash2" label="移除失效条目" onClick={() => void handleRemoveStale()} />
      )}
    </div>,
    document.body,
  )
}

interface MenuItemProps {
  icon: 'ListPlus' | 'ListMusic' | 'Info' | 'FileText' | 'Disc3' | 'FolderOpen' | 'Trash2'
  label: string
  onClick: () => void
  expandable?: boolean
  expanded?: boolean
}

function MenuItem({ icon, label, onClick, expandable, expanded }: MenuItemProps) {
  return (
    <button
      role="menuitem"
      onClick={onClick}
      aria-label={label}
      aria-expanded={expandable ? expanded : undefined}
      title={label}
      style={{
        width: '100%', display: 'flex', alignItems: 'center', gap: 8,
        padding: '7px 10px', borderRadius: 6, border: 'none',
        background: 'transparent', color: 'var(--text-primary)',
        fontSize: 'var(--fs-sm)', cursor: 'pointer', textAlign: 'left',
        transition: 'background var(--transition-fast)',
      }}
      onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'var(--glass-hover)' }}
      onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}
    >
      <Icon name={icon} size="xs" style={{ color: 'var(--text-muted)' }} />
      <span style={{ flex: 1 }}>{label}</span>
      {expandable && <Icon name={expanded ? 'ChevronUp' : 'ChevronDown'} size="xs" style={{ color: 'var(--text-muted)' }} />}
    </button>
  )
}

export default SongContextMenu
