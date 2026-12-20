import React from 'react'
import ReactDOM from 'react-dom/client'
import { DesktopBackgroundApp } from './components/DesktopBackgroundApp'
import './index.css'

window.addEventListener('error', (e) => {
  console.error('[DesktopBackground] uncaught error:', e.message, e.error?.stack ?? e)
})
window.addEventListener('unhandledrejection', (e) => {
  console.error('[DesktopBackground] unhandled rejection:', e.reason)
})

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <DesktopBackgroundApp />
  </React.StrictMode>,
)
