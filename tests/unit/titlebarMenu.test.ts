/**
 * 标题栏图标与极简模式「更多」下拉守护（静态解析 + Lucide 导出校验，不依赖 DOM 运行时）
 *
 * FIX-P0-01：防止 `Restore` 这类不存在的图标名再次逃逸类型检查（WindowBtn.icon 曾为 string + as IconName）。
 * FIX-P0-02：锁定极简模式视图白名单、B1 单下拉入口与 Esc/点外关闭行为。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import * as Lucide from 'lucide-react'

function readSource(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf-8')
}

function isLucideIcon(name: string): boolean {
  return typeof (Lucide as Record<string, unknown>)[name] !== 'undefined'
}

describe('Titlebar 最大化态图标守护（FIX-P0-01）', () => {
  const src = readSource('src/renderer/components/layout/Titlebar.tsx')

  it('最大化/还原两态图标名均为 lucide-react 有效导出', () => {
    const match = src.match(/icon=\{isMaximized \? '([^']+)' : '([^']+)'\}/)
    expect(match).not.toBeNull()
    const names = match ? [match[1], match[2]] : []
    expect(names).toEqual(['Minimize2', 'Square'])
    for (const name of names) {
      expect(isLucideIcon(name), `图标 ${name} 不存在于 lucide-react`).toBe(true)
    }
  })

  it('WindowBtn.icon 收窄为 IconName，无强转与未知图标名', () => {
    expect(src).not.toContain("'Restore'")
    expect(src).not.toContain('icon as IconName')
    expect(src).toMatch(/icon: IconName/)
  })
})

describe('极简模式顶部「更多」下拉与路由白名单守护（FIX-P0-02）', () => {
  const app = readSource('src/renderer/App.tsx')
  const titlebar = readSource('src/renderer/components/layout/Titlebar.tsx')
  const shell = readSource('src/renderer/components/layout/Shell.tsx')

  it('极简模式覆盖歌曲列表/播放页/歌单页与主题/设置/关于，其余回落歌曲列表', () => {
    expect(app).toContain('SIMPLE_MODE_VIEWS: ReadonlySet<ViewKey>')
    for (const view of ['library', 'player', 'playlist', 'theme', 'settings', 'about']) {
      expect(app).toContain(`'${view}'`)
    }
    expect(app).toMatch(/if \(simpleMode && !SIMPLE_MODE_VIEWS\.has\(currentView\)\) return <LibraryView simple \/>/)
    expect(app).toMatch(/if \(simpleMode && currentView === 'library'\) return <LibraryView simple \/>/)
  })

  it('下拉含六页入口，布局切换统一收归底部单按钮，图标均有效', () => {
    expect(titlebar).toMatch(/\{simpleMode && \(/)
    for (const view of ['library', 'player', 'playlist', 'theme', 'settings', 'about']) {
      expect(titlebar).toContain(`view: '${view}'`)
    }
    // 三态入口已聚合到底部播放栏单按钮，标题栏与 Shell 不再有独立极简/退出按钮
    expect(titlebar).not.toContain("updateSetting('simpleMode'")
    expect(shell).not.toContain('aria-label="退出极简模式"')
    expect(shell).not.toContain('退出极简')
    for (const icon of ['Palette', 'Settings', 'Info', 'ListMusic', 'Music', 'ListVideo', 'MoreHorizontal', 'LayoutGrid']) {
      expect(isLucideIcon(icon), `图标 ${icon} 不存在于 lucide-react`).toBe(true)
    }
  })

  it('筛选/排序仅在列表类视图显示，导航类型收紧为 ViewKey', () => {
    expect(titlebar).toContain("const SIMPLE_LIST_VIEWS: ReadonlySet<ViewKey> = new Set(['library', 'player', 'playlist'])")
    expect(titlebar).toContain('{activeView && SIMPLE_LIST_VIEWS.has(activeView) && <SimpleLibraryFilterSort />}')
    expect(titlebar).toContain('onNavigate?: (view: ViewKey) => void')
    expect(shell).toContain('onNavigate: (view: ViewKey) => void')
  })

  it('复用视口定位与 portal，层级收敛到全局浮层体系，支持 Esc 与点击外部关闭', () => {
    expect(titlebar).toContain('computeAnchoredPosition')
    expect(titlebar).toContain('createPortal')
    expect(titlebar).toContain('zIndex: 1900')
    expect(titlebar).not.toContain('zIndex: 9999')
    expect(titlebar).toContain('aria-haspopup="menu"')
    expect(titlebar).toContain("e.key === 'Escape'")
    expect(titlebar).toContain("document.addEventListener('mousedown'")
    expect(shell).toContain('<Titlebar activeView={currentView} onNavigate={onNavigate} />')
  })
})
