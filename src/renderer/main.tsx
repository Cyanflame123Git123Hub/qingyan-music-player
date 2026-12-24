import React, { useEffect, useState } from 'react'
import ReactDOM from 'react-dom/client'
import { HomePage } from './pages/HomePage'
import { App } from './App'
import { useSettingsStore } from './stores/settingsStore'
import './index.css'

// 黑屏诊断：捕获未捕获的 JS 错误与未处理的 Promise 拒绝
// 直接走 console.error，绕过 helpers.ts 在生产环境对 err 的静默化，
// 使黑屏时 DevTools / 日志能看到真实错误栈；
// 同时上报主进程落盘（生产环境没有 DevTools，日志文件是唯一取证通道）
function reportToMain(kind: string, detail: unknown): void {
  try {
    const text = detail instanceof Error ? detail.stack || detail.message : String(detail)
    window.electronAPI?.reportRendererError?.(`${kind}: ${text}`.slice(0, 4000))
  } catch {
    // 上报失败不影响渲染进程
  }
}
window.addEventListener('error', (e) => {
  console.error('[Renderer] uncaught error:', e.message, e.error?.stack ?? e)
  reportToMain('uncaught error', e.error ?? e.message)
})
window.addEventListener('unhandledrejection', (e) => {
  console.error('[Renderer] unhandled rejection:', e.reason)
  reportToMain('unhandled rejection', e.reason)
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

  // 外部文件（文件关联 / 命令行）唤起时跳过欢迎页：
  // 欢迎页期间 App 未挂载，事件监听未注册，文件关联投递会被阻塞直到用户点「开始使用」
  useEffect(() => {
    if (started) return
    let cancelled = false
    void window.electronAPI?.getLaunchContext?.()
      .then((ctx) => { if (!cancelled && ctx?.externalFiles) setStarted(true) })
      .catch(() => { /* 查询失败维持欢迎页默认行为 */ })
    return () => { cancelled = true }
  }, [started])

  if (!started) return <HomePage onStart={() => setStarted(true)} />
  return <App />
}
