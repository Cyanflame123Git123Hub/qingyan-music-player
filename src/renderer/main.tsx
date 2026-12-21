import React, { useState } from 'react'
import ReactDOM from 'react-dom/client'
import { HomePage } from './pages/HomePage'
import { App } from './App'
import { useSettingsStore } from './stores/settingsStore'
import './index.css'

// 黑屏诊断：捕获未捕获的 JS 错误与未处理的 Promise 拒绝
// 直接走 console.error，绕过 helpers.ts 在生产环境对 err 的静默化，
// 使黑屏时 DevTools / 日志能看到真实错误栈
window.addEventListener('error', (e) => {
  console.error('[Renderer] uncaught error:', e.message, e.error?.stack ?? e)
})
window.addEventListener('unhandledrejection', (e) => {
  console.error('[Renderer] unhandled rejection:', e.reason)
})

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AppBoot />
  </React.StrictMode>,
)

function AppBoot() {
  // T9：showWelcome=false（欢迎页勾选「不再显示」或设置页关闭）时跳过欢迎页
  const showWelcome = useSettingsStore((s) => s.showWelcome)
  const [started, setStarted] = useState(!showWelcome)
  if (!started) return <HomePage onStart={() => setStarted(true)} />
  return <App />
}
