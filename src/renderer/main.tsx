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

  // 欢迎页遮罩模式：App 后台挂载，就绪前不可见；欢迎页作为遮罩覆盖
  const [appReady, setAppReady] = useState(false)
  const [welcomeDismissed, setWelcomeDismissed] = useState(false)
  // 启动超时兜底：App 5s 未就绪时显示错误提示，避免用户被永久挡在欢迎页
  const [bootTimedOut, setBootTimedOut] = useState(false)

  // 派生可见性：设置关闭欢迎页、用户主动进入、外部文件唤起或 App 就绪后自动收起遮罩
  const welcomeVisible = showWelcome && !welcomeDismissed && !appReady
  const dismissWelcome = () => setWelcomeDismissed(true)

  // 外部文件（文件关联 / 命令行）唤起时立即隐藏欢迎页：
  // App 已在后台挂载并监听文件关联，无需阻塞等待
  useEffect(() => {
    if (!welcomeVisible) return
    let cancelled = false
    void window.electronAPI?.getLaunchContext?.()
      .then((ctx) => { if (!cancelled && ctx?.externalFiles) dismissWelcome() })
      .catch(() => { /* 查询失败维持欢迎页默认行为 */ })
    return () => { cancelled = true }
  }, [welcomeVisible])

  // 启动超时兜底：欢迎页仍在显示时，5s 后标记超时；遮罩收起即清除计时
  useEffect(() => {
    if (!welcomeVisible) return
    const timer = window.setTimeout(() => setBootTimedOut(true), 5000)
    return () => window.clearTimeout(timer)
  }, [welcomeVisible])

  return (
    <>
      {/* App 后台挂载（欢迎页遮罩期间不可见），初始化插件/治理/曲库 */}
      <div style={{ visibility: appReady || !welcomeVisible ? 'visible' : 'hidden' }}>
        <App onReady={() => setAppReady(true)} />
      </div>

      {/* 欢迎页遮罩（showWelcome=true 时覆盖在 App 之上） */}
      {welcomeVisible && (
        <HomePage
          loading={!appReady}
          onStart={dismissWelcome}
          bootTimedOut={bootTimedOut}
        />
      )}
    </>
  )
}
