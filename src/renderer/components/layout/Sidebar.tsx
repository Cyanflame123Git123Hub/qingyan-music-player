/**
 * Sidebar - 侧边导航栏
 *
 * 功能：
 * - 8 个主导航项 + 3 个工具项（个性主题 / 设置 / 关于，与标题栏极简下拉同序）
 * - 折叠/展开切换
 * - 迷你播放器开关
 * - 统一使用 Icon 组件（lucide-react）
 * - 键盘无障碍支持
 */

import { useUIStore } from '@/stores/uiStore'
import type { ViewKey } from '@/stores/uiStore'
import { Icon, type IconName } from '@/components/Icon'

const NAV_ITEMS = [
  { key: 'center' as const, label: '个人中心', icon: 'UserRound' },
  { key: 'diary' as const, label: '日记', icon: 'NotebookPen' },
  { key: 'player' as const, label: '播放', icon: 'Music' },
  { key: 'playlist' as const, label: '歌单', icon: 'List' },
  { key: 'library' as const, label: '音乐库', icon: 'Library' },
  { key: 'lyrics' as const, label: '歌词', icon: 'FileText' },
  { key: 'covers' as const, label: '封面图库', icon: 'Images' },
  { key: 'album' as const, label: '专辑', icon: 'Disc3' },
  { key: 'visualizer' as const, label: '可视化', icon: 'Activity' },
] as const

const TOOL_ITEMS = [
  { key: 'theme' as const, label: '个性主题', icon: 'Palette' },
  { key: 'settings' as const, label: '设置', icon: 'Settings' },
  { key: 'about' as const, label: '关于', icon: 'Info' },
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
        // 折叠 116px＝完整显示「迷你播放器」（全栏最长标签，5 字 + 图标 + 间距，留 12px 余量防省略）；
        // 展开 200px（较原 240 收窄）
        width: collapsed ? '116px' : '200px',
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
      {/* T8：顶部行——"导航"标签居左，折叠按钮居右 */}
      <div style={{
        height: 40,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: collapsed ? '0 6px' : '0 12px',
        flexShrink: 0,
      }}>
        <span style={{
          fontSize: 'var(--fs-xs)',
          letterSpacing: '0.08em',
          textTransform: 'uppercase',
          color: 'var(--text-muted)',
          userSelect: 'none',
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}>导航</span>
        <button
          onClick={toggleSidebar}
          title={collapsed ? '展开' : '收起'}
          aria-label={collapsed ? '展开侧边栏' : '收起侧边栏'}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 28,
            height: 28,
            border: 'none',
            background: 'transparent',
            color: 'var(--text-secondary)',
            cursor: 'pointer',
            borderRadius: 6,
            outline: 'none',
            flexShrink: 0,
            transition: 'color var(--transition-fast), background var(--transition-fast)',
          }}
          onFocus={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--accent)'; (e.currentTarget as HTMLButtonElement).style.background = 'var(--bg-hover)' }}
          onBlur={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-secondary)'; (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}
          onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--accent)'; (e.currentTarget as HTMLButtonElement).style.background = 'var(--bg-hover)' }}
          onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-secondary)'; (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}
        >
          <Icon name={collapsed ? 'ChevronRight' : 'ChevronLeft'} size="sm" />
        </button>
      </div>

      {/* 导航项（T8：折叠态图标+文字同显示） */}
      <nav style={{ flex: 1, padding: '4px 0', display: 'flex', flexDirection: 'column', overflowY: 'auto' }}>
        {[...NAV_ITEMS, ...TOOL_ITEMS].map((item, i) => {
          const isActive = activeView === item.key
          const showDivider = i === NAV_ITEMS.length
          return (
            <div key={item.key} style={{ display: 'contents' }}>
              {showDivider && <div style={{ height: 1, background: 'var(--border-subtle)', margin: collapsed ? '6px 8px' : '6px 12px' }} />}
              <button
                onClick={() => onNavigate(item.key)}
                title={collapsed ? item.label : undefined}
                aria-label={item.label}
                aria-current={isActive ? 'page' : undefined}
                style={{
                  position: 'relative',
                  display: 'flex',
                  alignItems: 'center',
                  gap: collapsed ? '8px' : '12px',
                  width: '100%',
                  padding: collapsed ? '10px 8px' : '10px 16px',
                  justifyContent: 'flex-start',
                  border: 'none',
                  background: isActive ? 'var(--accent-light)' : 'transparent',
                  color: isActive ? 'var(--accent)' : 'var(--text-secondary)',
                  cursor: 'pointer',
                  // 展开字号升一档（fs-body→fs-lg）；折叠降一档但不缩到 11px（fs-xs→fs-sm）
                  fontSize: collapsed ? 'var(--fs-sm)' : 'var(--fs-lg)',
                  transition: 'background var(--transition-fast), color var(--transition-fast)',
                  outline: 'none',
                  borderRadius: collapsed ? '6px' : '0 8px 8px 0',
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
                {/* 激活态左侧 3px accent 指示条（展开态显示） */}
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
                {/* T8：折叠态也显示文字（小号字体 + 截断） */}
                <span style={{
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  minWidth: 0,
                }}>{item.label}</span>
              </button>
            </div>
          )
        })}
      </nav>

      {/* 底部：迷你窗口按钮（T8：折叠态也显示文字）。容器水平 padding 取 0，
          与上方导航容器（nav padding:'4px 0'）一致——使迷你按钮全宽对齐导航项，
          文字可用宽度与导航项相同（否则多出的 6/8px 内缩会让 5 字「迷你播放器」被截断） */}
      <div style={{ padding: '4px 0 8px' }}>
        <div style={{ borderTop: '1px solid var(--border-subtle)', margin: collapsed ? '0 2px 8px' : '0 4px 8px' }} />
        <button
          onClick={handleMiniToggle}
          title="迷你播放器"
          aria-label="迷你播放器"
          aria-pressed={miniWindowVisible}
          style={{
            width: '100%',
            display: 'flex',
            alignItems: 'center',
            gap: collapsed ? '8px' : '12px',
            padding: collapsed ? '10px 8px' : '10px 16px',
            justifyContent: 'flex-start',
            border: 'none',
            background: miniWindowVisible ? 'var(--accent-light)' : 'transparent',
            color: miniWindowVisible ? 'var(--accent)' : 'var(--text-secondary)',
            cursor: 'pointer',
            // 与导航项一致：展开 fs-lg / 折叠 fs-sm
            fontSize: collapsed ? 'var(--fs-sm)' : 'var(--fs-lg)',
            borderRadius: collapsed ? '6px' : '0 8px 8px 0',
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
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>迷你播放器</span>
        </button>
      </div>
    </aside>
  )
}
