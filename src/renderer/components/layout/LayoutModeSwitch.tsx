/**
 * LayoutModeSwitch - 完整 / 极简 / 迷你三态单按钮切换
 *
 * 左键弹出三态直达菜单；右键按 完整 → 极简 → 迷你 → 完整 循环。
 * 一个控件取代原先分散在侧栏底部与标题栏的两个入口，
 * 底部播放栏与迷你播放器共用本组件，保证三态随时可切换、随时可切回。
 */
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon, type IconName } from '@/components/Icon'
import { computeAnchoredPosition } from '@/utils/popoverPosition'
import { LAYOUT_MODE_CYCLE, LAYOUT_MODE_LABELS, nextLayoutMode, type LayoutMode } from '../../../shared/layoutMode'

const MODE_ICONS: Readonly<Record<LayoutMode, IconName>> = {
  full: 'LayoutGrid',
  simple: 'ListMusic',
  mini: 'Monitor',
}
const MENU_WIDTH = 132
const MENU_HEIGHT = 104
/** Electron 无边框窗口拖拽区样式（迷你播放器标题栏为 drag，按钮必须显式 no-drag） */
interface NoDragStyle extends React.CSSProperties {
  WebkitAppRegion?: 'no-drag'
}
const noDrag: NoDragStyle = { WebkitAppRegion: 'no-drag' }

export function LayoutModeSwitch({
  mode,
  variant = 'bar',
  onMenuOpenChange,
}: {
  mode: LayoutMode
  variant?: 'bar' | 'mini'
  /** 迷你窗口菜单展开时通知宿主保持卡片/窗口展开，避免菜单被窗口边界裁掉 */
  onMenuOpenChange?: (open: boolean) => void
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const onMenuOpenChangeRef = useRef(onMenuOpenChange)
  useEffect(() => {
    onMenuOpenChangeRef.current = onMenuOpenChange
  }, [onMenuOpenChange])
  const next = nextLayoutMode(mode)
  const label = LAYOUT_MODE_LABELS[mode]
  const nextLabel = LAYOUT_MODE_LABELS[next]

  const closeMenu = () => {
    setMenuOpen(false)
    onMenuOpenChangeRef.current?.(false)
  }

  const switchTo = (target: LayoutMode) => {
    closeMenu()
    void window.electronAPI?.setLayoutMode?.(target)
  }

  const computeMenuPos = () => {
    const anchor = btnRef.current?.getBoundingClientRect()
    if (!anchor) return null
    const pos = computeAnchoredPosition(
      { left: anchor.left, right: anchor.right, top: anchor.top, bottom: anchor.bottom },
      { width: MENU_WIDTH, height: MENU_HEIGHT },
      { width: window.innerWidth, height: window.innerHeight },
    )
    return { left: pos.left, top: pos.top }
  }

  const openMenu = () => {
    // 迷你窗口收起态高度不足，先请求宿主展开窗口，再按展开后的视口重算锚点
    onMenuOpenChangeRef.current?.(true)
    setMenuPos(computeMenuPos())
    setMenuOpen(true)
  }

  useEffect(() => {
    if (!menuOpen) return
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null
      if (menuRef.current?.contains(target) || btnRef.current?.contains(target)) return
      closeMenu()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMenu()
    }
    // 宿主展开迷你窗口会改变视口尺寸，重算位置避免菜单贴顶/裁切
    const onResize = () => {
      const pos = computeMenuPos()
      if (pos) setMenuPos(pos)
    }
    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', onResize)
    }
  }, [menuOpen])

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        data-layout-mode={mode}
        onClick={() => {
          if (menuOpen) closeMenu()
          else openMenu()
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          switchTo(next)
        }}
        title={`当前${label} · 左键选择目标布局，右键切换到${nextLabel}`}
        aria-label={`布局模式：${label}，左键选择目标布局，右键切换到${nextLabel}`}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        style={{
          height: 26,
          width: variant === 'mini' ? 26 : undefined,
          padding: variant === 'mini' ? 0 : '0 8px',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 4,
          border: '1px solid ' + (menuOpen ? 'var(--border-accent)' : 'var(--border-subtle)'),
          borderRadius: 6,
          background: menuOpen ? 'var(--accent-light)' : 'transparent',
          color: menuOpen ? 'var(--accent)' : 'var(--text-secondary)',
          cursor: 'pointer',
          fontSize: 'var(--fs-xs)',
          flexShrink: 0,
          transition: 'all var(--transition-fast)',
          ...noDrag,
        }}
        onMouseEnter={(e) => {
          e.currentTarget.style.color = 'var(--accent)'
          e.currentTarget.style.borderColor = 'var(--accent-glow)'
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.color = menuOpen ? 'var(--accent)' : 'var(--text-secondary)'
          e.currentTarget.style.borderColor = menuOpen ? 'var(--border-accent)' : 'var(--border-subtle)'
        }}
      >
        <Icon name={MODE_ICONS[mode]} size="xs" />
        {variant === 'bar' && <span>{label.replace('版', '')}</span>}
      </button>
      {menuOpen && menuPos && createPortal(
        <div
          ref={menuRef}
          role="menu"
          aria-label="布局模式"
          style={{
            position: 'fixed',
            left: menuPos.left,
            top: menuPos.top,
            width: MENU_WIDTH,
            padding: 4,
            // 浮层必须用近不透明表面（--modal-surface）：原 --glass-base（暗 5% 白 / 亮 35% 白）
            // 会让底层播放栏/页面文字穿透叠在菜单项上；迷你窗口 body 透明时更几乎无背景
            background: 'var(--modal-surface)',
            backdropFilter: 'blur(var(--blur-md))',
            WebkitBackdropFilter: 'blur(var(--blur-md))',
            border: '1px solid var(--border-glass)',
            borderRadius: 10,
            boxShadow: '0 12px 32px var(--shadow-deep)',
            // 迷你窗口的播放器卡片 zIndex 为 9999（拖拽浮窗 10000），portal 到 body 的浮层必须高于它们，
            // 否则菜单会被卡片本体连同 backdropFilter 完全遮住，表现为「点开却看不到菜单」
            zIndex: variant === 'mini' ? 10001 : 1900,
            ...noDrag,
          }}
        >
          {LAYOUT_MODE_CYCLE.map((m) => {
            const active = m === mode
            return (
              <button
                key={m}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                onClick={() => switchTo(m)}
                style={{
                  width: '100%',
                  height: 32,
                  padding: '0 10px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  border: 'none',
                  borderRadius: 6,
                  background: active ? 'var(--accent-light)' : 'transparent',
                  color: active ? 'var(--accent)' : 'var(--text-primary)',
                  fontWeight: active ? 600 : 400,
                  cursor: 'pointer',
                  fontSize: 'var(--fs-xs)',
                  textAlign: 'left',
                }}
                onMouseEnter={(e) => {
                  // 亮色主题的 --glass-hover 是 50% 白，在近白浮层上不可见；
                  // --neutral-bg 是双向可见的中性叠加（暗：白 8% / 亮：深 5%）
                  if (!active) e.currentTarget.style.background = 'var(--neutral-bg)'
                }}
                onMouseLeave={(e) => { e.currentTarget.style.background = active ? 'var(--accent-light)' : 'transparent' }}
              >
                <Icon name={MODE_ICONS[m]} size="xs" active={active} />
                {LAYOUT_MODE_LABELS[m]}
              </button>
            )
          })}
        </div>,
        document.body,
      )}
    </>
  )
}
