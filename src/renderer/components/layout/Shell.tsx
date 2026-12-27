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

import { lazy, Suspense, useEffect, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '@/components/Icon'
import { Titlebar } from './Titlebar'
import { Sidebar } from './Sidebar'
import { DynamicBackground } from '@/components/DynamicBackground'
import { VisualizerBackground } from '@/components/VisualizerBackground'
import { GlobalSongContextMenu } from '@/components/GlobalSongContextMenu'
import { StatusBanner } from '@/components/StatusBanner'
import { AutoUpdateBanner } from '@/components/AutoUpdateBanner'
import { UpdateReminderBanner } from '@/components/UpdateReminderBanner'
import { useUIStore } from '@/stores/uiStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { isTransparentWindow } from '@/utils/transparentWindow'
import type { ViewKey } from '@/stores/uiStore'

/** 全局歌曲编辑面板：非音乐库页面详情内「编辑歌曲」的统一回退挂载点（按需分包，不拖慢冷启动） */
const SongDetailPanel = lazy(() =>
  import('@/components/views/SongDetailPanel').then((m) => ({ default: m.SongDetailPanel })),
)

interface ShellProps {
  children: ReactNode
  currentView: ViewKey
  onNavigate: (view: string) => void
}

/**
 * 签约到期提醒横幅：消费 uiStore.contractAlerts（由 useContractAlerts 启动扫描 + 曲库变化重扫写入）。
 * 主窗口 Shell 标题栏下方渲染；迷你窗/桌面背景窗不走 Shell，天然不显示。
 * 用户点关闭后本会话不再重显（uiStore.contractAlertDismissed）。
 */
function ContractAlertBanner() {
  const alerts = useUIStore((s) => s.contractAlerts)
  const dismissed = useUIStore((s) => s.contractAlertDismissed)
  const dismiss = useUIStore((s) => s.dismissContractAlert)
  if (!alerts || dismissed) return null
  const total = alerts.expiringCount + alerts.expiredCount
  if (total === 0) return null
  // 计数口径是「合同条目数」，不是歌曲数；涉及歌曲数取 alerts.songs（去重命中列表）长度
  const parts: string[] = []
  if (alerts.expiringCount > 0) parts.push(`${alerts.expiringCount} 份合同即将到期`)
  if (alerts.expiredCount > 0) parts.push(`${alerts.expiredCount} 份合同已过期`)
  const songCount = alerts.songs.length
  const suffix = songCount > 0 ? `（涉及 ${songCount} 首歌）` : ''
  return (
    <StatusBanner
      tone="warning"
      onDismiss={() => dismiss()}
      action={{
        label: '查看',
        onClick: () => {
          // 切到音乐库并打开首个命中歌曲的详情（版权与签约卡片内可见各合同状态）
          useUIStore.getState().openContractAlertSong()
        },
      }}
    >
      <span style={{ flex: 1 }}>{parts.join('、')}{suffix}，点击查看</span>
    </StatusBanner>
  )
}

/**
 * 全局歌曲编辑面板宿主：消费 uiStore.globalEditSong。
 * SongContextMenu 在各视图未提供局部 onEdit 时调用 requestGlobalEdit，
 * 避免「查看歌曲信息 → 编辑歌曲」在播放页 / 专辑页 / 歌单页 / 全局右键下静默无反应。
 * 面板自身 portal 到 body（zIndex 1600），与局部编辑入口互斥，不会重复弹窗。
 */
export function GlobalSongEditor() {
  const song = useUIStore((s) => s.globalEditSong)
  if (!song) return null
  return (
    <Suspense fallback={null}>
      <SongDetailPanel song={song} onClose={() => useUIStore.getState().clearGlobalEdit()} />
    </Suspense>
  )
}

export function Shell({ children, currentView, onNavigate }: ShellProps) {
  const sidebarCollapsed = useUIStore((s) => s.sidebarCollapsed)
  const playerCollapsed = useUIStore((s) => s.playerCollapsed)
  const dynamicBg = useSettingsStore((s) => s.dynamicBackgroundEnabled)
  const spectrumBg = useSettingsStore((s) => s.spectrumBackgroundEnabled)
  // 极简模式：覆盖歌曲列表 / 播放页 / 歌单页与主题/设置/关于，隐藏侧边栏与背景动效
  const simpleMode = useSettingsStore((s) => s.simpleMode)
  const updateSetting = useSettingsStore((s) => s.updateSetting)

  const mainPaddingBottom = playerCollapsed ? 56 : 106
  // R22：仅透明窗（动态封面/频谱背景且非极简）开启灰度抗锯齿；
  // 不透明窗保留 Windows ClearType 子像素渲染，避免中文小字发灰。
  const transparentBg = isTransparentWindow(simpleMode, dynamicBg, spectrumBg)
  useEffect(() => {
    document.body.dataset.transparentBg = transparentBg ? 'true' : 'false'
    return () => { delete document.body.dataset.transparentBg }
  }, [transparentBg])

  return (
    <div className="app-shell" style={{ display: 'flex', flexDirection: 'column', height: '100vh', background: 'var(--bg-primary)', position: 'relative' }}>
      {/* 动态背景层（封面模糊背景，z-index 0；内容区保持在其上方） */}
      {!simpleMode && dynamicBg && <DynamicBackground />}
      {/* 频谱背景层（可调用插件 VisualizerBackground，z-index 1；DOM 顺序在封面层之上、内容区之下） */}
      {!simpleMode && <VisualizerBackground />}

      {/* 标题栏（极简模式下拉需要当前视图与导航回调） */}
      <Titlebar activeView={currentView} onNavigate={onNavigate} />
      {/* 签约到期提醒横幅（主窗口；迷你窗/桌面背景窗不显示）：临期/过期合同，可关闭 */}
      <ContractAlertBanner />
      {/* 自动更新横幅（仅自动更新启用且发现新版本 / 已下载时渲染） */}
      <AutoUpdateBanner />
      {/* 手动链路更新提醒横幅（自动更新未启用时，由「更新提醒」设置控制） */}
      <UpdateReminderBanner />
      {/* 全局歌曲右键菜单（音乐库空白处 / 侧栏） */}
      <GlobalSongContextMenu />
      {/* 全局歌曲编辑面板（详情内「编辑歌曲」缺少局部 onEdit 时的回退入口） */}
      <GlobalSongEditor />

      {/* 主体区域：开启任一背景层（封面 / 频谱）时透明化，让背景透过 app-main 的玻璃态显现 */}
      <div className="app-body" style={{ display: 'flex', flex: 1, overflow: 'hidden', background: transparentBg ? 'transparent' : 'var(--bg-secondary)', position: 'relative', zIndex: 2 }}>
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
          ...(transparentBg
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
      {/* 顺序 3：极简模式任意视图均可一键退出（悬浮入口，状态持久化由 settingsStore 负责） */}
      {simpleMode && typeof document !== 'undefined' && createPortal(
        <button
          type="button"
          aria-label="退出极简模式"
          title="退出极简模式，恢复完整布局"
          onClick={() => updateSetting('simpleMode', false)}
          style={{
            position: 'fixed', right: 16, bottom: 'calc(var(--player-bar-height, 92px) + 12px)',
            zIndex: 50, display: 'flex', alignItems: 'center', gap: 6,
            padding: '6px 12px', borderRadius: 20,
            border: '1px solid var(--border-subtle)',
            background: 'var(--glass-strong)', backdropFilter: 'blur(var(--blur-sm))',
            WebkitBackdropFilter: 'blur(var(--blur-sm))',
            color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)', cursor: 'pointer',
            boxShadow: 'var(--shadow-glass-sm)',
            transition: 'color var(--transition-fast), border-color var(--transition-fast)',
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.color = 'var(--accent)'
            e.currentTarget.style.borderColor = 'var(--border-accent)'
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.color = 'var(--text-secondary)'
            e.currentTarget.style.borderColor = 'var(--border-subtle)'
          }}
        >
          <Icon name="LayoutGrid" size="xs" />
          退出极简
        </button>,
        document.body,
      )}
    </div>
  )
}
