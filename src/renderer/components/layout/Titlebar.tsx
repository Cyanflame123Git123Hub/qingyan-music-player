/**
 * Titlebar - 自定义标题栏（无边框窗口）
 * 统一使用 SVG 图标替代 Unicode 字符，修复硬编码颜色。
 */

import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon, type IconName } from '@/components/Icon'
import { NAV_ITEMS, TOOL_ITEMS } from '@/navigation'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUIStore, type ViewKey } from '@/stores/uiStore'
import { activeFilterCount } from '@/utils/libraryFilter'
import { computeAnchoredPosition } from '@/utils/popoverPosition'
import {
  AnchoredPopover,
  LibraryFilterContent,
  LibraryFilterTriggerButton,
  LibrarySortContent,
  LibrarySortTriggerButton,
  useLibraryFilterOptions,
} from '@/components/library/LibraryFilterControls'

/** 极简模式顶部「导航」下拉：复用侧栏导航数据源，按主导航 9 项 + 工具 5 项分组（B1 单入口，不挤压拖拽区） */
/** 与浮层实际渲染高度对齐（14×34 + 分隔线 1 + 分隔线上下 margin 8 + 上下内边距 8 = 493） */
const SIMPLE_MENU_HEIGHT = 493
const SIMPLE_MENU_WIDTH = 168
/** 仅列表类视图在顶部显示筛选/排序入口；工具页无对应列表，避免改动不可见的全局筛选 */
const SIMPLE_LIST_VIEWS: ReadonlySet<ViewKey> = new Set(['library', 'player', 'playlist'])

interface TitlebarProps {
  activeView?: ViewKey
  onNavigate?: (view: ViewKey) => void
}

/** Electron 无边框窗口拖拽区域样式（React.CSSProperties 未声明 -webkit-app-region） */
interface DragStyle extends React.CSSProperties {
  WebkitAppRegion?: 'drag' | 'no-drag'
}
const _webkitDrag: DragStyle = { WebkitAppRegion: 'drag' }
const _webkitNoDrag: DragStyle = { WebkitAppRegion: 'no-drag' }

export function Titlebar({ activeView, onNavigate }: TitlebarProps = {}) {
  // 应用名：品牌自定义优先（安装后可在设置里改），未获取到时回落默认名
  const [appName, setAppName] = useState('青焰音乐日记')
  // R13：窗口最大化态（主进程 window:maximize 切换时广播，渲染层据此翻转按钮图标）
  const [isMaximized, setIsMaximized] = useState(false)
  // 极简模式由底部播放栏三态单按钮切换；标题栏只负责极简专属导航与筛选/排序
  const simpleMode = useSettingsStore((s) => s.simpleMode)
  // FIX-P0-02：极简模式顶部「导航」下拉
  const [menuOpen, setMenuOpen] = useState(false)
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null)
  const menuBtnRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  const openMenu = () => {
    const anchor = menuBtnRef.current?.getBoundingClientRect()
    if (!anchor) return
    const pos = computeAnchoredPosition(
      { left: anchor.left, right: anchor.right, top: anchor.top, bottom: anchor.bottom },
      { width: SIMPLE_MENU_WIDTH, height: SIMPLE_MENU_HEIGHT },
      { width: window.innerWidth, height: window.innerHeight },
    )
    setMenuPos({ left: pos.left, top: pos.top })
    setMenuOpen(true)
  }

  // 点外部 / Esc 关闭；退出极简模式时同步收起
  useEffect(() => {
    if (!menuOpen) return
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null
      if (menuRef.current?.contains(target) || menuBtnRef.current?.contains(target)) return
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

  // 退出极简模式时同步收起极简专属菜单（渲染期派生重置，避免 effect 内级联 setState）
  const [prevSimpleMode, setPrevSimpleMode] = useState(simpleMode)
  if (simpleMode !== prevSimpleMode) {
    setPrevSimpleMode(simpleMode)
    if (!simpleMode) setMenuOpen(false)
  }

  useEffect(() => {
    let cancelled = false
    const readName = () =>
      window.electronAPI?.getAppInfo?.()
        ?.then((info) => { if (!cancelled && info?.name) setAppName(info.name) })
        .catch(() => {})
    readName()
    // T19 被动刷新：品牌名称变更（set/reset）后主进程广播，页面内标题栏即时跟随，无需手动重载
    const off = window.electronAPI?.onBrandingChanged?.(() => { if (!cancelled) readName() })
    // R13：最大化态由主进程广播真实 isMaximized()（挂载时主动拉取一次），
    // 不再用 screen.availWidth/Height 视口近似：全宽手拉 / 多屏 / 任务栏差异不再误判
    void window.electronAPI?.getWindowMaximized?.()
      .then((maximized) => { if (!cancelled) setIsMaximized(!!maximized) })
      .catch(() => {})
    const offMax = window.electronAPI?.onMaximizedChange?.((maximized) => {
      if (!cancelled) setIsMaximized(!!maximized)
    })
    return () => {
      cancelled = true
      off?.()
      offMax?.()
    }
  }, [])

  return (
    <div
      className="titlebar"
      style={{
        // R21：高度由 --titlebar-height 单一驱动（index.css :root），避免内联值与 CSS 变量脱钩
        height: 'var(--titlebar-height)',
        background: 'var(--glass-subtle)',
        backdropFilter: 'blur(var(--blur-xs))',
        WebkitBackdropFilter: 'blur(var(--blur-xs))',
        borderBottom: '1px solid var(--border-subtle)',
        display: 'flex',
        alignItems: 'center',
        padding: '0 12px',
        // 抬升到动态背景层（z-index 0）之上，保证标题栏内容与拖拽区可交互
        position: 'relative',
        zIndex: 1,
        ..._webkitDrag,
        userSelect: 'none',
      }}
    >
      {/* 左侧：Logo + 标题 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, ..._webkitDrag }}>
        <Icon name="Music" size="xs" style={{ color: 'var(--accent)', flexShrink: 0 }} />
        <span style={{ fontSize: 'var(--fs-md)', color: 'var(--text-secondary)', fontWeight: 500 }}>
          {appName}
        </span>
      </div>

      {/* 右侧：极简模式切换 + 窗口控制按钮 */}
      <div
        style={{
          ..._webkitNoDrag,
          display: 'flex',
          gap: '2px',
          marginLeft: 'auto',
          alignItems: 'center',
        }}
      >
        {simpleMode && (
          <>
            {/* 极简模式：固定「主页」按钮，点击回音乐库列表（替代隐藏的封面点击） */}
            <button
              onClick={() => onNavigate?.('library')}
              title="返回音乐库"
              aria-label="返回音乐库"
              style={{
                height: 26,
                width: 26,
                marginRight: 4,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                border: '1px solid var(--border-subtle)',
                borderRadius: 6,
                background: 'transparent',
                color: 'var(--text-muted)',
                cursor: 'pointer',
                transition: 'all var(--transition-fast)',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.color = 'var(--accent)'
                e.currentTarget.style.borderColor = 'var(--accent-glow)'
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.color = 'var(--text-muted)'
                e.currentTarget.style.borderColor = 'var(--border-subtle)'
              }}
            >
              <Icon name="Library" size="xs" />
            </button>
            {/* L10：极简模式筛选/排序入口，仅列表类视图显示，与常规模式共用同一筛选状态源 */}
            {activeView && SIMPLE_LIST_VIEWS.has(activeView) && <SimpleLibraryFilterSort />}
            <button
              ref={menuBtnRef}
              onClick={() => (menuOpen ? setMenuOpen(false) : openMenu())}
              title="导航"
              aria-label="导航"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              style={{
                height: 26,
                padding: '0 10px',
                marginRight: 6,
                display: 'flex',
                alignItems: 'center',
                gap: 5,
                border: '1px solid ' + (menuOpen ? 'var(--border-accent)' : 'var(--border-subtle)'),
                borderRadius: 6,
                background: menuOpen ? 'var(--accent-light)' : 'transparent',
                color: menuOpen ? 'var(--accent)' : 'var(--text-muted)',
                cursor: 'pointer',
                fontSize: 'var(--fs-xs)',
                transition: 'all var(--transition-fast)',
              }}
              onMouseEnter={(e) => {
                const el = e.currentTarget as HTMLButtonElement
                el.style.color = 'var(--accent)'
                el.style.borderColor = 'var(--accent-glow)'
              }}
              onMouseLeave={(e) => {
                const el = e.currentTarget as HTMLButtonElement
                el.style.color = menuOpen ? 'var(--accent)' : 'var(--text-muted)'
                el.style.borderColor = menuOpen ? 'var(--border-accent)' : 'var(--border-subtle)'
              }}
            >
              <Icon name="Compass" size="xs" />
              导航
            </button>
            {menuOpen && menuPos && createPortal(
              <div
                ref={menuRef}
                role="menu"
                aria-label="页面导航"
                style={{
                  position: 'fixed',
                  left: menuPos.left,
                  top: menuPos.top,
                  width: SIMPLE_MENU_WIDTH,
                  maxHeight: 'calc(100vh - 16px)',
                  overflowY: 'auto',
                  padding: '4px 0',
                  background: 'var(--glass-base)',
                  backdropFilter: 'blur(var(--blur-md))',
                  WebkitBackdropFilter: 'blur(var(--blur-md))',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 8,
                  boxShadow: 'var(--shadow-glass-md)',
                  // 收敛到全局浮层层级体系（高于 1210 歌词预览 / 1800 授权弹窗，低于 2000 歌词卡）
                  zIndex: 1900,
                  ..._webkitNoDrag,
                }}
              >
                {[NAV_ITEMS, TOOL_ITEMS].map((group, groupIndex) => (
                  <div key={groupIndex} style={{ display: 'contents' }}>
                    {groupIndex > 0 && <div style={{ height: 1, background: 'var(--border-subtle)', margin: '4px 6px' }} />}
                    {group.map((item) => {
                      const active = activeView === item.key
                      return (
                        <button
                          key={item.key}
                          role="menuitem"
                          onClick={() => { setMenuOpen(false); onNavigate?.(item.key) }}
                          style={menuItemStyle(active)}
                          onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.background = 'var(--bg-hover)' }}
                          onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = active ? 'var(--accent-light)' : 'transparent' }}
                        >
                          <Icon name={item.icon} size="xs" active={active} />
                          {item.label}
                        </button>
                      )
                    })}
                  </div>
                ))}
              </div>,
              document.body,
            )}
          </>
        )}
        <WindowBtn
          icon="Minus"
          onClick={() => window.electronAPI.minimizeWindow()}
          tooltip="最小化"
        />
        <WindowBtn
          icon={isMaximized ? 'Minimize2' : 'Square'}
          onClick={() => window.electronAPI.maximizeWindow()}
          tooltip={isMaximized ? '还原' : '最大化'}
        />
        <WindowBtn
          icon="X"
          onClick={() => window.electronAPI.closeWindow()}
          tooltip="关闭到后台（继续播放）"
          accent
        />
      </div>
    </div>
  )
}

/**
 * 极简模式标题栏筛选/排序入口。
 * 独立成子组件：只有 simpleMode 挂载时才订阅曲库并派生筛选选项，
 * 避免常驻 Titlebar 在常规模式/非音乐库视图随 songs 变化做无用的全库派生。
 */
function SimpleLibraryFilterSort() {
  const libraryFilter = useUIStore((s) => s.libraryFilter)
  const setLibraryFilter = useUIStore((s) => s.setLibraryFilter)
  const resetLibraryFilter = useUIStore((s) => s.resetLibraryFilter)
  const { filterOptions, folderOptions } = useLibraryFilterOptions()
  const filterActiveCount = activeFilterCount(libraryFilter)
  const [filterOpen, setFilterOpen] = useState(false)
  const [sortOpen, setSortOpen] = useState(false)
  const filterBtnRef = useRef<HTMLButtonElement>(null)
  const sortBtnRef = useRef<HTMLButtonElement>(null)
  return (
    <div style={{ display: 'flex', gap: 4, alignItems: 'center', marginRight: 6 }}>
      <LibraryFilterTriggerButton
        open={filterOpen}
        activeCount={filterActiveCount}
        buttonRef={filterBtnRef}
        compact
        onClick={() => { setSortOpen(false); setFilterOpen((v) => !v) }}
      />
      <AnchoredPopover
        open={filterOpen}
        anchorRef={filterBtnRef}
        width={520}
        height={280}
        ariaLabel="音乐库筛选"
        onClose={() => setFilterOpen(false)}
      >
        <LibraryFilterContent
          filter={libraryFilter}
          options={filterOptions}
          folderOptions={folderOptions}
          activeCount={filterActiveCount}
          onPatch={setLibraryFilter}
          onReset={resetLibraryFilter}
        />
      </AnchoredPopover>
      <LibrarySortTriggerButton
        open={sortOpen}
        buttonRef={sortBtnRef}
        onClick={() => { setFilterOpen(false); setSortOpen((v) => !v) }}
      />
      <AnchoredPopover
        open={sortOpen}
        anchorRef={sortBtnRef}
        width={180}
        height={140}
        ariaLabel="音乐库排序"
        onClose={() => setSortOpen(false)}
      >
        <LibrarySortContent />
      </AnchoredPopover>
    </div>
  )
}

/** 极简模式「导航」下拉单项样式（当前视图高亮） */
function menuItemStyle(active: boolean): React.CSSProperties {
  return {
    width: '100%',
    height: 34,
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
    transition: 'background var(--transition-fast)',
  }
}

function WindowBtn({
  icon,
  onClick,
  tooltip,
  accent = false,
}: {
  icon: IconName
  onClick: () => void
  tooltip: string
  accent?: boolean
}) {
  return (
    <button
      onClick={onClick}
      title={tooltip}
      aria-label={tooltip}
      style={{
        width: '46px',
        // R21：按钮高度同样由 --titlebar-height 驱动，与标题栏容器等高
        height: 'var(--titlebar-height)',
        border: 'none',
        background: accent ? 'var(--danger)' : 'transparent',
        color: accent ? 'var(--text-on-accent)' : 'var(--text-primary)',
        cursor: 'pointer',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        transition: 'background var(--transition-fast)',
      }}
      onMouseEnter={(e) => {
        if (!accent) (e.currentTarget as HTMLElement).style.background = 'var(--bg-hover)'
      }}
      onMouseLeave={(e) => {
        if (!accent) (e.currentTarget as HTMLElement).style.background = accent ? 'var(--danger)' : 'transparent'
      }}
    >
      <Icon name={icon} size="xs" />
    </button>
  )
}
