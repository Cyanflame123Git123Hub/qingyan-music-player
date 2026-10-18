import React from 'react'
import ReactDOM from 'react-dom/client'
import { MiniPlayerApp } from './MiniPlayerApp'
import './index.css'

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
