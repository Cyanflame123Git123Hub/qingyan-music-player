/**
 * MiniDragOverlay - 迷你播放器拖拽视觉反馈层
 *
 * 从 MiniPlayerApp 抽出：拖拽幽灵占位、点击涟漪、跟随光标的歌曲信息浮窗。
 * 纯展示组件，由父组件传入拖拽状态。
 */

import type { Song } from '@/types'
import { Icon } from '@/components/Icon'
import { resolveCoverUrl } from '@/utils/coverUrl'
import {
  MINI_CARD_WIDTH,
  MINI_CARD_H_COLLAPSED,
  MINI_CARD_H_EXPANDED,
  MINI_MARGIN,
} from '../../../shared/miniGeometry'

interface MiniDragOverlayProps {
  isDragging: boolean
  dragOrigin: { x: number; y: number } | null
  dragMousePos: { x: number; y: number } | null
  expanded: boolean
  ripples: Array<{ id: number; x: number; y: number }>
  currentSong: Song | null
}

export function MiniDragOverlay({ isDragging, dragMousePos, expanded, ripples, currentSong }: MiniDragOverlayProps) {
  return (
    <>
      {/* ── 幽灵占位（拖拽时在原位置显示轮廓） ── */}
      {/* 定位用播放器实际 CSS 位置（miniGeometry 常量），
          而非鼠标按下坐标 dragOrigin——后者在鼠标点标题栏边缘时会让幽灵偏离原位 */}
      {isDragging && (
        <div
          data-no-drag
          style={{
            position: 'fixed',
            bottom: MINI_MARGIN,
            right: MINI_MARGIN,
            width: MINI_CARD_WIDTH,
            height: expanded ? MINI_CARD_H_EXPANDED : MINI_CARD_H_COLLAPSED,
            border: '1.5px dashed var(--accent-glow)',
            borderRadius: 14,
            background: 'var(--glass-base)',
            backdropFilter: 'blur(4px)',
            WebkitBackdropFilter: 'blur(4px)',
            boxShadow: '0 0 0 3px var(--accent-light)',
            pointerEvents: 'none',
            zIndex: 9998,
            animation: 'mp-float 1.2s ease-in-out infinite',
          }}
        >
          {/* 拖拽提示文字 */}
          <div style={{
            position: 'absolute',
            top: '50%',
            left: '50%',
            transform: 'translate(-50%,-50%)',
            fontSize: 'var(--fs-xs)',
            color: 'color-mix(in srgb, var(--accent) 70%, transparent)',
            fontWeight: 500,
            letterSpacing: '0.08em',
            whiteSpace: 'nowrap',
          }}>
            <Icon name="GripHorizontal" size="xs" style={{ marginRight: 4 }} />拖拽中…
          </div>
        </div>
      )}

      {/* ── 涟漪特效 ── */}
      {ripples.map((r) => (
        <div
          key={r.id}
          data-no-drag
          style={{
            position: 'fixed',
            left: r.x,
            top:  r.y,
            width: 8,
            height: 8,
            borderRadius: '50%',
            border: '2px solid color-mix(in srgb, var(--accent) 70%, transparent)',
            background: 'transparent',
            pointerEvents: 'none',
            zIndex: 9997,
            animation: 'mp-ripple 0.55s ease-out forwards',
          }}
        />
      ))}

      {/* ── 拖拽时歌曲信息浮窗（跟随光标） ── */}
      {isDragging && dragMousePos && currentSong && (
        <div
          data-no-drag
          style={{
            position: 'fixed',
            left: dragMousePos.x + 16,
            top:  dragMousePos.y - 24,
            width: 160,
            background: 'var(--glass-strong)',
            backdropFilter: 'blur(16px)',
            WebkitBackdropFilter: 'blur(16px)',
            border: '1px solid var(--accent-glow)',
            borderRadius: 10,
            boxShadow: '0 8px 32px var(--scrim), 0 0 12px var(--accent-light)',
            padding: '8px 10px',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            pointerEvents: 'none',
            zIndex: 10000,
            animation: 'mp-fadeIn 0.15s ease',
          }}
        >
          {/* 小封面（cover 为本地绝对路径时须经 resolveCoverUrl 转协议 URL） */}
          {currentSong.cover ? (
            <img
              src={resolveCoverUrl(currentSong.cover, 80) ?? undefined}
              alt=""
              style={{
                width: 40,
                height: 40,
                borderRadius: 6,
                objectFit: 'cover',
                flexShrink: 0,
                boxShadow: '0 2px 8px var(--scrim)',
              }}
            />
          ) : (
            <div style={{
              width: 40,
              height: 40,
              borderRadius: 6,
              background: 'linear-gradient(135deg, var(--accent-glow), var(--accent-light))',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 'var(--fs-xl)',
              flexShrink: 0,
              border: '1px solid var(--glass-hover)',
            }}>
              <Icon name="Music" size="sm" style={{ opacity: 0.5 }} />
            </div>
          )}
          {/* 歌曲信息 */}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{
              fontSize: 'var(--fs-sm)',
              fontWeight: 600,
              color: 'var(--text-primary)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              marginBottom: 2,
            }}>
              {currentSong.title}
            </div>
            <div style={{
              fontSize: 'var(--fs-xs)',
              color: 'var(--accent-soft)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}>
              {currentSong.artist}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
