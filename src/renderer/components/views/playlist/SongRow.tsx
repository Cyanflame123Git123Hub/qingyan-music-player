/**
 * SongRow - 歌单内歌曲行
 *
 * 从 PlaylistView 抽出：拖拽排序、播放、从歌单移除，hover 时显示操作按钮。
 * readOnly（智能歌单）：内容由规则派生，隐藏拖拽手柄与移除按钮，禁止拖放写入。
 */

import React, { useState } from 'react'
import type { Song } from '@/types'
import { formatDuration } from '@/utils/helpers'
import { Icon } from '@/components/Icon'

interface SongRowProps {
  song: Song
  index: number
  isActive: boolean
  onPlay: (index: number) => void
  onPlayNext: (song: Song) => void
  onRemove: (songId: string) => void
  onDragStart: (idx: number) => void
  onDrop: (dropIdx: number) => void
  /** 虚拟滚动固定行高；不传则自适应 */
  rowHeight?: number
  /** 行右键：交给外层弹出统用的歌曲操作菜单（下一首播放 / 歌单 / 信息 / 歌词 / 定位文件） */
  onContextMenu?: (song: Song, x: number, y: number) => void
  /** 只读行（智能歌单）：禁止拖拽排序与移除 */
  readOnly?: boolean
  /** 插队队列首项：显示「下一首」角标（§10.2 顺序 1） */
  upNext?: boolean
}

export const SongRow = React.memo(function SongRow({ song, index, isActive, onPlay, onPlayNext, onRemove, onDragStart, onDrop, rowHeight, onContextMenu, readOnly = false, upNext = false }: SongRowProps) {
  const [isHovered, setIsHovered] = useState(false)
  return (
    <tr
      style={{
        ...(rowHeight ? { height: rowHeight } : {}),
        background: isActive ? 'var(--accent-light)' : isHovered ? 'var(--glass-hover)' : 'transparent',
        transition: 'background var(--transition-fast)',
        cursor: 'default',
      }}
      onContextMenu={(event) => {
        if (!onContextMenu) return
        event.preventDefault()
        onContextMenu(song, event.clientX, event.clientY)
      }}
      onDragOver={(e) => {
        if (readOnly) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
      }}
      onDrop={() => { if (!readOnly) onDrop(index) }}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      {/* 拖拽手柄 */}
      <td style={{ ...tdStyle, width: 28, textAlign: 'center', color: 'var(--text-muted)', userSelect: 'none' }}>
        {isHovered && !readOnly && (
          <span draggable onDragStart={() => onDragStart(index)} style={{ cursor: 'grab', fontSize: 'var(--fs-sm)' }}><Icon name="GripVertical" size="xs" /></span>
        )}
      </td>
      {/* 序号 / 播放指示 */}
      <td style={{ ...tdStyle, width: 32, textAlign: 'center', color: isActive ? 'var(--accent)' : 'var(--text-muted)' }}>
        {isActive ? <Icon name="Music" size="xs" /> : index + 1}
      </td>
      {/* 标题 */}
      <td style={{ ...tdStyle, fontWeight: isActive ? 600 : 400, maxWidth: 240 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{song.title}</span>
          {upNext && (
            <span
              title="已设为下一首播放"
              aria-label="下一首"
              style={{
                flexShrink: 0,
                fontSize: 'var(--fs-xs)',
                padding: '0 6px',
                borderRadius: 999,
                border: '1px solid var(--border-accent)',
                background: 'var(--accent-light)',
                color: 'var(--accent)',
              }}
            >
              下一首
            </span>
          )}
        </div>
      </td>
      {/* 艺术家 */}
      <td style={{ ...tdStyle, color: 'var(--text-secondary)', maxWidth: 160 }}>
        {song.artist}
      </td>
      {/* 时长 */}
      <td style={{ ...tdStyle, textAlign: 'right', color: 'var(--text-muted)', fontSize: 'var(--fs-sm)', width: 56 }}>
        {song.duration > 0 ? formatDuration(song.duration) : '-:--'}
      </td>
      {/* 操作 */}
      <td style={{ ...tdStyle, width: 88, textAlign: 'center' }}>
        {isHovered && (
          <div style={{ display: 'flex', gap: 4, justifyContent: 'center' }}>
            <button
              onClick={() => onPlay(index)}
              title="播放此首"
              aria-label={`播放 ${song.title}`}
              style={iconBtnStyle}
            ><Icon name="Play" size="xs" /></button>
            <button
              onClick={() => onPlayNext(song)}
              title="下一首播放"
              aria-label={`下一首播放 ${song.title}`}
              style={iconBtnStyle}
            ><Icon name="ListPlus" size="xs" /></button>
            {!readOnly && (
              <button
                onClick={() => onRemove(song.id)}
                title="从歌单移除"
                aria-label={`从歌单移除 ${song.title}`}
                style={{ ...iconBtnStyle, color: 'var(--danger)' }}
              ><Icon name="X" size="xs" /></button>
            )}
          </div>
        )}
      </td>
    </tr>
  )
})

const tdStyle: React.CSSProperties = {
  padding: '7px 10px',
  borderBottom: '1px solid var(--border-subtle)',
  color: 'var(--text-primary)',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  fontSize: 'var(--fs-md)',
}

const iconBtnStyle: React.CSSProperties = {
  background: 'transparent',
  border: 'none',
  color: 'var(--text-secondary)',
  cursor: 'pointer',
  fontSize: 'var(--fs-sm)',
  padding: '2px 5px',
  borderRadius: 4,
  transition: 'color var(--transition-fast), background var(--transition-fast)',
}
