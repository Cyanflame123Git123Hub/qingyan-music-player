/**
 * Shell - 应用主布局框架
 *
 * 结构：
 *  [标题栏]
 *  ┌─────────┬──────────────────────────────┐
 *  │ 侧边栏   │     主内容区                  │
 *  │ (Nav)    │                              │
 *  │          │                              │
 *  └─────────┴──────────────────────────────┘
 *  ┌────────────────────────────────────────┐
 *  │           播放控制栏                    │
 *  └────────────────────────────────────────┘
 */

import type { ReactNode } from 'react'
import { Titlebar } from './Titlebar'
import { Sidebar } from './Sidebar'
import { DynamicBackground } from '@/components/DynamicBackground'
import { VisualizerBackground } from '@/components/VisualizerBackground'
import { GlobalSongContextMenu } from '@/components/GlobalSongContextMenu'
import { useUIStore } from '@/stores/uiStore'
import { useSettingsStore } from '@/stores/settingsStore'
import type { ViewKey } from '@/stores/uiStore'

interface ShellProps {
  children: ReactNode
  currentView: ViewKey
  onNavigate: (view: string) => void
}

export function Shell({ children, currentView, onNavigate }: ShellProps) {
  const sidebarCollapsed = useUIStore((s) => s.sidebarCollapsed)
  const playerCollapsed = useUIStore((s) => s.playerCollapsed)
  const dynamicBg = useSettingsStore((s) => s.dynamicBackgroundEnabled)
  const spectrumBg = useSettingsStore((s) => s.spectrumBackgroundEnabled)
  // 极简模式：只留歌曲列表与底部播放栏，隐藏侧边栏与背景动效
  const simpleMode = useSettingsStore((s) => s.simpleMode)

  const mainPaddingBottom = playerCollapsed ? 56 : 106

  return (
    <div className="app-shell" style={{ display: 'flex', flexDirection: 'column', height: '100vh', background: 'var(--bg-primary)', position: 'relative' }}>
      {/* 动态背景层（封面模糊背景，z-index 0；内容区保持在其上方） */}
      {!simpleMode && dynamicBg && <DynamicBackground />}
      {/* 频谱背景层（可调用插件 VisualizerBackground，z-index 1；DOM 顺序在封面层之上、内容区之下） */}
      {!simpleMode && <VisualizerBackground />}

      {/* 标题栏（极简模式下拉需要当前视图与导航回调） */}
      <Titlebar activeView={currentView} onNavigate={onNavigate} />
      {/* 全局歌曲右键菜单（音乐库空白处 / 侧栏） */}
      <GlobalSongContextMenu />

      {/* 主体区域：开启任一背景层（封面 / 频谱）时透明化，让背景透过 app-main 的玻璃态显现 */}
      <div className="app-body" style={{ display: 'flex', flex: 1, overflow: 'hidden', background: !simpleMode && (dynamicBg || spectrumBg) ? 'transparent' : 'var(--bg-secondary)', position: 'relative', zIndex: 2 }}>
        {/* 侧边栏（极简模式隐藏，由标题栏按钮切回常规模式） */}
        {!simpleMode && (
          <Sidebar
            collapsed={sidebarCollapsed}
            activeView={currentView}
            onNavigate={onNavigate}
          />
        )}

        {/* 主内容区（滚动下沉到 view-enter 包裹层，避免动画层钳制长页面高度） */}
        <main className="app-main" style={{
          flex: 1,
          overflow: 'hidden',
          padding: simpleMode ? `10px 10px ${mainPaddingBottom}px` : `16px 16px ${mainPaddingBottom}px`,
          background: 'var(--glass-base)',
          // 任一背景层（频谱 / 封面模糊）持续动画时，大面积 backdrop-filter 会让合成器
          // 每帧重算模糊；在无 GPU / 低端设备上会显著拖慢输入响应与实时事件处理。
          // 开启任一背景时保留 --glass-base 半透明玻璃底色但不做 backdrop 模糊，让画布/背景直接透出。
          ...((spectrumBg || dynamicBg) && !simpleMode
            ? {}
            : { backdropFilter: 'blur(var(--blur-xs))', WebkitBackdropFilter: 'blur(var(--blur-xs))' }),
          transition: 'padding-bottom var(--transition-normal)',
        }}>
          {/* 视图切换淡入：key 随视图变化触发 view-enter 动画（迷你播放器展开 / 常规导航共用） */}
          <div key={currentView} className="view-enter" style={{ height: '100%', overflowY: 'auto' }}>
            {children}
          </div>
        </main>
      </div>
    </div>
  )
}
