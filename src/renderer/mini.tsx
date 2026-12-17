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

applyThemeFromStorage()
window.addEventListener('storage', (e) => {
  if (e.key === 'qingyan-settings') applyThemeFromStorage()
})

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <MiniPlayerApp />
  </React.StrictMode>,
)
