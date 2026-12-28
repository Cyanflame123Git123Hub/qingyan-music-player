/**
 * 三态布局单按钮守护：完整 / 极简 / 迷你聚合为一个按钮，
 * 左键弹出三态直达菜单、右键按 完整 → 极简 → 迷你 → 完整 循环；
 * 主进程统一编排窗口显隐并广播状态。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import * as Lucide from 'lucide-react'
import { LAYOUT_MODE_CYCLE, LAYOUT_MODE_LABELS, isLayoutMode, nextLayoutMode } from '../../src/shared/layoutMode'

function readSource(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf-8')
}

describe('三态布局循环定义', () => {
  it('按 完整 → 极简 → 迷你 → 完整 闭环，且校验非法值', () => {
    expect(LAYOUT_MODE_CYCLE).toEqual(['full', 'simple', 'mini'])
    expect(nextLayoutMode('full')).toBe('simple')
    expect(nextLayoutMode('simple')).toBe('mini')
    expect(nextLayoutMode('mini')).toBe('full')
    expect(LAYOUT_MODE_LABELS).toEqual({ full: '完整版', simple: '极简版', mini: '迷你版' })
    expect(isLayoutMode('full')).toBe(true)
    expect(isLayoutMode('unknown')).toBe(false)
  })
})

describe('单按钮入口与旧入口收敛', () => {
  const sw = readSource('src/renderer/components/layout/LayoutModeSwitch.tsx')
  const bar = readSource('src/renderer/components/layout/UnifiedPlayerBar.tsx')
  const mini = readSource('src/renderer/MiniPlayerApp.tsx')
  const titlebar = readSource('src/renderer/components/layout/Titlebar.tsx')
  const sidebar = readSource('src/renderer/components/layout/Sidebar.tsx')

  it('同一组件左键弹出三态菜单、右键循环切换', () => {
    expect(sw).toContain('else openMenu()')
    expect(sw).toContain('onContextMenu={(e) => {')
    expect(sw).toContain('switchTo(next)')
    expect(sw).toContain('LAYOUT_MODE_CYCLE.map((m) =>')
    expect(sw).toContain('createPortal')
    expect(sw).toContain('void window.electronAPI?.setLayoutMode?.(target)')
    expect(sw).toContain('WebkitAppRegion')
    for (const icon of ['LayoutGrid', 'ListMusic', 'Monitor']) {
      expect((Lucide as Record<string, unknown>)[icon], `图标 ${icon} 不存在`).toBeDefined()
    }
  })

  it('底部播放栏与迷你播放器共用同一按钮，旧分散入口已移除', () => {
    expect(bar).toContain('<LayoutModeSwitch mode={layoutMode} variant="bar" />')
    expect(mini).toContain('<LayoutModeSwitch mode="mini" variant="mini" onMenuOpenChange={handleLayoutMenuOpenChange} />')
    expect(titlebar).not.toContain("updateSetting('simpleMode'")
    expect(titlebar).not.toContain('进入极简模式（只留歌曲列表）')
    expect(sidebar).not.toContain('aria-label="迷你播放器"')
    expect(sidebar).not.toContain('toggleMiniWindow')
  })

  it('迷你窗口浮层高于卡片并随菜单展开保持窗口高度，避免菜单被遮挡/裁切', () => {
    // 迷你播放器本体 .mini-player 为 zIndex 9999，portal 菜单必须高于它
    expect(sw).toContain("zIndex: variant === 'mini' ? 10001 : 1900")
    expect(sw).toContain('onMenuOpenChangeRef.current?.(true)')
    expect(sw).toContain("window.addEventListener('resize', onResize)")
    expect(mini).toContain("if (collapseTimerRef.current) clearTimeout(collapseTimerRef.current)")
    expect(mini).toContain('const handleLayoutMenuOpenChange = useCallback((open: boolean) => {')
    // 菜单展开期间鼠标离开卡片不得重排收起计时，否则 3s 后窗口缩回 78px 裁掉菜单
    expect(mini).toContain('if (authHint || layoutMenuOpenRef.current || cardHoverRef.current) return')
    expect(mini).toContain('layoutMenuOpenRef.current = open')
  })
})

describe('主进程编排与广播', () => {
  const windows = readSource('src/main/windows.ts')
  const ipc = readSource('src/main/ipc.ts')
  const preload = readSource('src/preload/index.ts')
  const listeners = readSource('src/renderer/hooks/useAppEventListeners.ts')

  it('主进程统一处理窗口显隐并广播 layout:state', () => {
    expect(windows).toContain('export function setWindowLayoutMode(mode: LayoutMode): void')
    expect(windows).toContain("safeSend(win.webContents, 'layout:state', mode)")
    expect(windows).toContain('if (main && !main.isDestroyed() && main.isVisible()) main.hide()')
    expect(windows).toContain('ensureMiniWindowVisible()')
    expect(ipc).toContain("ipcMain.handle('layout:set-mode'")
    expect(ipc).toContain('isTrustedAppFrameSender(event)')
    expect(ipc).toContain('setWindowLayoutMode(mode)')
  })

  it('preload 暴露切换与订阅，主窗监听同步 simpleMode', () => {
    expect(preload).toContain("ipcRenderer.invoke('layout:set-mode', mode)")
    expect(preload).toContain("ipcRenderer.on('layout:state', handler)")
    expect(listeners).toContain('onLayoutState?.((mode) =>')
    expect(listeners).toContain("settings.updateSetting('simpleMode', mode === 'simple')")
  })
})
