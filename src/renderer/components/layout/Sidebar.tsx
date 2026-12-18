/**
 * Sidebar - 侧边导航栏
 *
 * 功能：
 * - 5 个导航项（播放/歌单/音乐库/歌词/设置）
 * - 折叠/展开切换
 * - 迷你播放器开关
 * - 统一使用 Icon 组件（lucide-react）
 * - 键盘无障碍支持
 */

import { useUIStore } from '@/stores/uiStore'
import type { ViewKey } from '@/stores/uiStore'
import { Icon, type IconName } from '@/components/Icon'

const NAV_ITEMS = [
  { key: 'diary' as const, label: '日记', icon: 'NotebookPen' },
  { key: 'player' as const, label: '播放', icon: 'Music' },
  { key: 'playlist' as const, label: '歌单', icon: 'List' },
  { key: 'library' as const, label: '音乐库', icon: 'Library' },
  { key: 'lyrics' as const, label: '歌词', icon: 'FileText' },
  { key: 'covers' as const, label: '封面图库', icon: 'Images' },
  { key: 'visualizer' as const, label: '可视化', icon: 'Activity' },
] as const

const TOOL_ITEMS = [
  { key: 'settings' as const, label: '设置', icon: 'Settings' },
] as const

interface SidebarProps {
  collapsed: boolean
  activeView: ViewKey
  onNavigate: (view: string) => void
}

export function Sidebar({ collapsed, activeView, onNavigate }: SidebarProps) {
  const toggleSidebar = useUIStore((s) => s.toggleSidebar)
  const miniWindowVisible = useUIStore((s) => s.miniWindowVisible)
  const setMiniWindowVisible = useUIStore((s) => s.setMiniWindowVisible)

  const handleMiniToggle = () => {
    const next = !miniWindowVisible
    setMiniWindowVisible(next)
    window.electronAPI.toggleMiniWindow()
  }

  return (
    <aside
      className="sidebar"
      style={{
        width: collapsed ? '64px' : '240px',
        background: 'var(--glass-panel)',
        backdropFilter: 'blur(var(--blur-md))',
        WebkitBackdropFilter: 'blur(var(--blur-md))',
        borderRight: '1px solid var(--border-glass)',
        boxShadow: 'var(--shadow-glass-sm)',
        display: 'flex',
        flexDirection: 'column',
        transition: 'width var(--transition-normal)',
        overflow: 'hidden',
      }}
    >
      {/* 折叠按钮 */}
      <button
        onClick={toggleSidebar}
        title={collapsed ? '展开' : '收起'}
        aria-label={collapsed ? '展开侧边栏' : '收起侧边栏'}
        style={{
          height: '40px',
          border: 'none',
          background: 'transparent',
          color: 'var(--text-secondary)',
          cursor: 'pointer',
          paddingLeft: collapsed ? '0' : '12px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: collapsed ? 'center' : 'flex-start',
          outline: 'none',
          transition: 'color var(--transition-fast)',
          flexShrink: 0,
        }}
        onFocus={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--accent)' }}
        onBlur={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-secondary)' }}
        onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--accent)' }}
        onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-secondary)' }}
      >
        <Icon name="ChevronLeft" size="sm" />
      </button>

      {/* 导航项 */}
      <nav style={{ flex: 1, padding: '4px 0', display: 'flex', flexDirection: 'column', overflowY: 'auto' }}>
        {!collapsed && (
          <span style={{
            padding: '8px 16px 4px',
            fontSize: 'var(--fs-xs)',
            letterSpacing: '0.08em',
            textTransform: 'uppercase',
            color: 'var(--text-muted)',
            userSelect: 'none',
          }}>导航</span>
        )}
        {[...NAV_ITEMS, ...TOOL_ITEMS].map((item, i) => {
          const isActive = activeView === item.key
          const showDivider = !collapsed && i === NAV_ITEMS.length
          return (
            <div key={item.key} style={{ display: 'contents' }}>
              {showDivider && <div style={{ height: 1, background: 'var(--border-subtle)', margin: '6px 12px' }} />}
              <button
                onClick={() => onNavigate(item.key)}
                title={collapsed ? item.label : undefined}
                aria-label={item.label}
                aria-current={isActive ? 'page' : undefined}
                style={{
                  position: 'relative',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '12px',
                  width: '100%',
                  padding: collapsed ? '10px 0' : '10px 16px',
                  justifyContent: collapsed ? 'center' : 'flex-start',
                  border: 'none',
                  background: isActive ? 'var(--accent-light)' : 'transparent',
                  color: isActive ? 'var(--accent)' : 'var(--text-secondary)',
                  cursor: 'pointer',
                  fontSize: 'var(--fs-body)',
                  transition: 'background var(--transition-fast), color var(--transition-fast)',
                  outline: 'none',
                  borderRadius: collapsed ? '0' : '0 8px 8px 0',
                }}
                onFocus={(e) => {
                  if (!isActive) (e.currentTarget as HTMLButtonElement).style.background = 'var(--bg-hover)'
                }}
                onBlur={(e) => {
                  if (!isActive) (e.currentTarget as HTMLButtonElement).style.background = 'transparent'
                }}
                onMouseEnter={(e) => {
                  if (!isActive) (e.currentTarget as HTMLButtonElement).style.background = 'var(--bg-hover)'
                }}
                onMouseLeave={(e) => {
                  if (!isActive) (e.currentTarget as HTMLButtonElement).style.background = 'transparent'
                }}
              >
                {/* 激活态左侧 3px accent 指示条 */}
                {isActive && !collapsed && (
                  <span style={{
                    position: 'absolute',
                    left: 0,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    width: 3,
                    height: '18px',
                    borderRadius: '0 2px 2px 0',
                    background: 'var(--accent)',
                    boxShadow: '0 0 8px var(--accent-glow)',
                  }} />
                )}
                <span style={{ flexShrink: 0 }}>
                  <Icon name={item.icon as IconName} size="sm" active={isActive} />
                </span>
                {!collapsed && <span>{item.label}</span>}
              </button>
            </div>
          )
        })}
      </nav>

      {/* 底部：迷你窗口按钮 */}
      <div style={{ padding: '4px 8px 8px' }}>
        <div style={{ borderTop: '1px solid var(--border-subtle)', margin: '0 4px 8px' }} />
        <button
          onClick={handleMiniToggle}
          title="迷你播放器"
          aria-label="迷你播放器"
          aria-pressed={miniWindowVisible}
          style={{
            width: '100%',
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            padding: collapsed ? '10px 0' : '10px 16px',
            justifyContent: collapsed ? 'center' : 'flex-start',
            border: 'none',
            background: miniWindowVisible ? 'var(--accent-light)' : 'transparent',
            color: miniWindowVisible ? 'var(--accent)' : 'var(--text-secondary)',
            cursor: 'pointer',
            fontSize: 'var(--fs-body)',
            borderRadius: collapsed ? '0' : '0 8px 8px 0',
            transition: 'background var(--transition-fast), color var(--transition-fast)',
            outline: 'none',
          }}
          onFocus={(e) => {
            if (!miniWindowVisible) (e.currentTarget as HTMLButtonElement).style.background = 'var(--bg-hover)'
          }}
          onBlur={(e) => {
            if (!miniWindowVisible) (e.currentTarget as HTMLButtonElement).style.background = 'transparent'
          }}
          onMouseEnter={(e) => {
            if (!miniWindowVisible) (e.currentTarget as HTMLButtonElement).style.background = 'var(--bg-hover)'
          }}
          onMouseLeave={(e) => {
            if (!miniWindowVisible) (e.currentTarget as HTMLButtonElement).style.background = 'transparent'
          }}
        >
          <span style={{ flexShrink: 0 }}>
            <Icon name="Monitor" size="sm" active={miniWindowVisible} />
          </span>
          {!collapsed && <span>迷你播放器</span>}
        </button>
      </div>
    </aside>
  )
}
