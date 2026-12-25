/**
 * Titlebar - 自定义标题栏（无边框窗口）
 * 统一使用 SVG 图标替代 Unicode 字符，修复硬编码颜色。
 */

import { useEffect, useState } from 'react'
import { Icon, type IconName } from '@/components/Icon'
import { useSettingsStore } from '@/stores/settingsStore'

/** Electron 无边框窗口拖拽区域样式（React.CSSProperties 未声明 -webkit-app-region） */
interface DragStyle extends React.CSSProperties {
  WebkitAppRegion?: 'drag' | 'no-drag'
}
const _webkitDrag: DragStyle = { WebkitAppRegion: 'drag' }
const _webkitNoDrag: DragStyle = { WebkitAppRegion: 'no-drag' }

export function Titlebar() {
  // 应用名：品牌自定义优先（安装后可在设置里改），未获取到时回落默认名
  const [appName, setAppName] = useState('青焰音乐日记')
  // R13：窗口最大化态（主进程 window:maximize 切换时广播，渲染层据此翻转按钮图标）
  const [isMaximized, setIsMaximized] = useState(false)
  // 极简模式开关（持久化）：主界面只留歌曲列表与播放栏
  const simpleMode = useSettingsStore((s) => s.simpleMode)
  const updateSetting = useSettingsStore((s) => s.updateSetting)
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
        <button
          onClick={() => updateSetting('simpleMode', !simpleMode)}
          title={simpleMode ? '退出极简模式' : '进入极简模式（只留歌曲列表）'}
          aria-label={simpleMode ? '退出极简模式' : '进入极简模式'}
          aria-pressed={simpleMode}
          style={{
            height: 26,
            padding: '0 10px',
            marginRight: 6,
            display: 'flex',
            alignItems: 'center',
            gap: 5,
            border: '1px solid ' + (simpleMode ? 'var(--border-accent)' : 'var(--border-subtle)'),
            borderRadius: 6,
            background: simpleMode ? 'var(--accent-light)' : 'transparent',
            color: simpleMode ? 'var(--accent)' : 'var(--text-muted)',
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
            el.style.color = simpleMode ? 'var(--accent)' : 'var(--text-muted)'
            el.style.borderColor = simpleMode ? 'var(--border-accent)' : 'var(--border-subtle)'
          }}
        >
          <Icon name={simpleMode ? 'LayoutGrid' : 'ListMusic'} size="xs" />
          {simpleMode ? '退出极简模式' : '极简模式'}
        </button>
        <WindowBtn
          icon="Minus"
          onClick={() => window.electronAPI.minimizeWindow()}
          tooltip="最小化"
        />
        <WindowBtn
          icon={isMaximized ? 'Restore' : 'Square'}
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

function WindowBtn({
  icon,
  onClick,
  tooltip,
  accent = false,
}: {
  icon: string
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
      <Icon name={icon as IconName} size="xs" />
    </button>
  )
}
