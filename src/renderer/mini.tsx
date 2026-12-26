import React from 'react'
import ReactDOM from 'react-dom/client'
import { MiniPlayerApp } from './MiniPlayerApp'
import './index.css'

// 黑屏诊断：捕获未捕获的 JS 错误与未处理的 Promise 拒绝。
// 迷你窗口是独立渲染上下文，MiniPlayerApp 未包 ErrorBoundary，IPC 调用 /
// 封面 img 加载 / 拖拽等异常会让整个迷你窗口白屏；直接走 console.error，
// 使崩溃时 DevTools / 日志能看到真实错误栈（与 main.tsx 的入口兜底同口径）。
window.addEventListener('error', (e) => {
  console.error('[Mini] uncaught error:', e.message, e.error?.stack ?? e)
})
window.addEventListener('unhandledrejection', (e) => {
  console.error('[Mini] unhandled rejection:', e.reason)
})

/**
 * 迷你窗口主题同步：主/mini 窗口同 session 共享 localStorage，
 * 启动时还原主题（mini.html 内联脚本已先行处理首帧），
 * 之后通过 storage 事件实时跟随主窗口的设置变更。
 */
function applyThemeFromStorage(): void {
  try {
    const raw = localStorage.getItem('qingyan-settings')
    const s: Record<string, unknown> = raw ? (JSON.parse(raw).state ?? {}) : {}
    let t = (s.theme as string) ?? 'dark'
    if (t === 'system') {
      t = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
    }
    const d = document.documentElement
    d.setAttribute('data-theme', t)
    d.setAttribute('data-preset', (s.themePreset as string) ?? 'default')
    if (typeof s.accentColor === 'string') d.style.setProperty('--accent', s.accentColor)
  } catch {
    // 持久化数据损坏时保持默认主题，不阻断迷你窗口启动
  }
}

// R22：迷你播放器为透明玻璃窗，启用灰度抗锯齿避免中文小字发灰
document.body.dataset.transparentBg = 'true'

applyThemeFromStorage()
window.addEventListener('storage', (e) => {
  if (e.key === 'qingyan-settings') applyThemeFromStorage()
})

// 系统主题变化：theme=system 时主题应实时跟随（此前只在启动/storage 事件时重算，
// 系统切换深浅色后迷你窗口会与主窗口、系统背景不一致）
if (typeof window.matchMedia === 'function') {
  const media = window.matchMedia('(prefers-color-scheme: dark)')
  const onSchemeChange = () => applyThemeFromStorage()
  if (typeof media.addEventListener === 'function') {
    media.addEventListener('change', onSchemeChange)
  } else {
    // 旧版 Chromium 仅支持 addListener
    media.addListener?.(onSchemeChange)
  }
}

/**
 * 迷你窗口专用错误边界（紧凑版）。
 *
 * 主窗口的 ErrorBoundary 是全屏 UI（100vh + 重试按钮），在 360×96 的迷你窗口里
 * 会溢出/裁切。迷你窗口只做镜像展示，崩溃时降级为一条紧凑提示 + 重载即可，
 * 避免白屏且保留最小可恢复路径（与 main.tsx 的全局 error 监听同口径）。
 */
class MiniErrorBoundary extends React.Component<{ children: React.ReactNode }, { hasError: boolean }> {
  constructor(props: { children: React.ReactNode }) {
    super(props)
    this.state = { hasError: false }
  }
  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true }
  }
  componentDidCatch(error: unknown): void {
    console.error('[Mini] render error:', error)
  }
  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div style={{
          position: 'fixed', bottom: 20, right: 20, width: 320, height: 38,
          display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
          gap: 4, borderRadius: 14, background: 'var(--glass-strong, #1a1a2e)',
          border: '1px solid var(--border-subtle, #333)',
          color: 'var(--text-muted, #aaa)', fontSize: 'var(--fs-sm)', userSelect: 'none',
        }}>
          <span>迷你播放器异常，请重试</span>
          <button
            onClick={() => window.location.reload()}
            style={{
              background: 'none', border: '1px solid var(--border-subtle, #333)', borderRadius: 12,
              color: 'var(--text-primary, #fff)', fontSize: 'var(--fs-xs)', padding: '2px 14px', cursor: 'pointer',
            }}
          >
            重试
          </button>
        </div>
      )
    }
    return this.props.children
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <MiniErrorBoundary>
      <MiniPlayerApp />
    </MiniErrorBoundary>
  </React.StrictMode>,
)
