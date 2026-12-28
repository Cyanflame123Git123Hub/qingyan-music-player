/**
 * LayoutModeSwitch - 完整 / 极简 / 迷你三态单按钮切换
 *
 * 左键按 完整 → 极简 → 迷你 → 完整 循环；右键弹出三态直达菜单。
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
}: {
  mode: LayoutMode
  variant?: 'bar' | 'mini'
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const next = nextLayoutMode(mode)
  const label = LAYOUT_MODE_LABELS[mode]
  const nextLabel = LAYOUT_MODE_LABELS[next]

  const switchTo = (target: LayoutMode) => {
    setMenuOpen(false)
    void window.electronAPI?.setLayoutMode?.(target)
  }

  const openMenu = () => {
    const anchor = btnRef.current?.getBoundingClientRect()
    if (!anchor) return
    const pos = computeAnchoredPosition(
      { left: anchor.left, right: anchor.right, top: anchor.top, bottom: anchor.bottom },
      { width: MENU_WIDTH, height: MENU_HEIGHT },
      { width: window.innerWidth, height: window.innerHeight },
    )
    setMenuPos({ left: pos.left, top: pos.top })
    setMenuOpen(true)
  }

  useEffect(() => {
    if (!menuOpen) return
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null
      if (menuRef.current?.contains(target) || btnRef.current?.contains(target)) return
      setMenuOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false)
    }
    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        data-layout-mode={mode}
        onClick={() => switchTo(next)}
        onContextMenu={(e) => {
          e.preventDefault()
          if (menuOpen) setMenuOpen(false)
          else openMenu()
        }}
        title={`当前${label} · 点击切换到${nextLabel}，右键选择目标布局`}
        aria-label={`布局模式：${label}，点击切换到${nextLabel}`}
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
            padding: '4px 0',
            background: 'var(--glass-base)',
            backdropFilter: 'blur(var(--blur-md))',
            WebkitBackdropFilter: 'blur(var(--blur-md))',
            border: '1px solid var(--border-subtle)',
            borderRadius: 8,
            boxShadow: 'var(--shadow-glass-md)',
            zIndex: 1900,
            ...noDrag,
          }}
        >
          {LAYOUT_MODE_CYCLE.map((m) => {
            const active = m === mode
            return (
              <button
                key={m}
                type="button"
                role="menuitem"
                onClick={() => switchTo(m)}
                style={{
                  width: '100%',
                  height: 32,
                  padding: '0 12px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  border: 'none',
                  background: active ? 'var(--accent-light)' : 'transparent',
                  color: active ? 'var(--accent)' : 'var(--text-primary)',
                  cursor: 'pointer',
                  fontSize: 'var(--fs-xs)',
                  textAlign: 'left',
                }}
                onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--bg-hover)' }}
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
