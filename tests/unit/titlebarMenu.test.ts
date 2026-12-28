/**
 * 标题栏图标与极简模式「导航」下拉守护（静态解析 + Lucide 导出校验，不依赖 DOM 运行时）
 *
 * FIX-P0-01：防止 `Restore` 这类不存在的图标名再次逃逸类型检查（WindowBtn.icon 曾为 string + as IconName）。
 * FIX-P0-02：锁定极简模式全量导航白名单、侧栏/顶部同源、B1 单下拉入口与 Esc/点外关闭行为。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import * as Lucide from 'lucide-react'
import { ALL_NAV_ITEMS, NAV_ITEMS, TOOL_ITEMS } from '@/navigation'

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

describe('极简模式顶部「导航」下拉与侧栏全量导航守护（FIX-P0-02）', () => {
  const app = readSource('src/renderer/App.tsx')
  const titlebar = readSource('src/renderer/components/layout/Titlebar.tsx')
  const shell = readSource('src/renderer/components/layout/Shell.tsx')
  const sidebar = readSource('src/renderer/components/layout/Sidebar.tsx')

  it('共享导航数据源含 9 主导航 + 5 工具，键唯一且图标均为有效导出', () => {
    expect(NAV_ITEMS).toHaveLength(9)
    expect(TOOL_ITEMS).toHaveLength(5)
    expect(ALL_NAV_ITEMS).toHaveLength(14)
    expect(new Set(ALL_NAV_ITEMS.map((i) => i.key)).size).toBe(14)
    for (const item of ALL_NAV_ITEMS) {
      expect(isLucideIcon(item.icon), `图标 ${item.icon} 不存在于 lucide-react`).toBe(true)
    }
    expect(isLucideIcon('Compass')).toBe(true)
    expect(isLucideIcon('LayoutGrid')).toBe(true)
    // 个人中心与艺术家图标区分，避免侧栏/顶部导航歧义
    expect(ALL_NAV_ITEMS.find((i) => i.key === 'profile')?.icon).toBe('Contact')
    expect(ALL_NAV_ITEMS.find((i) => i.key === 'artist')?.icon).not.toBe(
      ALL_NAV_ITEMS.find((i) => i.key === 'profile')?.icon,
    )
  })

  it('极简模式白名单与共享导航项集合完全一致，其余回落歌曲列表', () => {
    expect(app).toContain('SIMPLE_MODE_VIEWS: ReadonlySet<ViewKey>')
    const whitelist = app.match(/const SIMPLE_MODE_VIEWS: ReadonlySet<ViewKey> = new Set\(\[([\s\S]*?)\]\)/)?.[1] ?? ''
    const keys = [...whitelist.matchAll(/'([a-z]+)'/g)].map((m) => m[1])
    expect(keys.sort()).toEqual(ALL_NAV_ITEMS.map((i) => i.key).sort())
    expect(app).toMatch(/if \(simpleMode && !SIMPLE_MODE_VIEWS\.has\(currentView\)\) return <LibraryView simple \/>/)
    expect(app).toMatch(/if \(simpleMode && currentView === 'library'\) return <LibraryView simple \/>/)
  })

  it('顶部「导航」与侧栏共用数据源并按 9+5 分组，布局切换统一收归底部单按钮', () => {
    expect(titlebar).toMatch(/\{simpleMode && \(/)
    expect(titlebar).toContain('<Icon name="Compass" size="xs" />')
    expect(titlebar).toContain('title="导航"')
    expect(titlebar).toContain('aria-label="导航"')
    expect(titlebar).toContain('aria-label="页面导航"')
    expect(titlebar).toContain("import { NAV_ITEMS, TOOL_ITEMS } from '@/navigation'")
    expect(titlebar).toContain('[NAV_ITEMS, TOOL_ITEMS].map')
    expect(titlebar).not.toContain('SIMPLE_MENU_ITEMS')
    expect(sidebar).toContain("import { ALL_NAV_ITEMS, NAV_ITEMS } from '@/navigation'")
    expect(sidebar).toContain('ALL_NAV_ITEMS.map')
    // 三态入口已聚合到底部播放栏单按钮，标题栏与 Shell 不再有独立极简/退出按钮
    expect(titlebar).not.toContain("updateSetting('simpleMode'")
    expect(shell).not.toContain('aria-label="退出极简模式"')
    expect(shell).not.toContain('退出极简')
  })

  it('筛选/排序仅在列表类视图显示，导航类型收紧为 ViewKey', () => {
    expect(titlebar).toContain("const SIMPLE_LIST_VIEWS: ReadonlySet<ViewKey> = new Set(['library', 'player', 'playlist'])")
    expect(titlebar).toContain('{activeView && SIMPLE_LIST_VIEWS.has(activeView) && <SimpleLibraryFilterSort />}')
    expect(titlebar).toContain('onNavigate?: (view: ViewKey) => void')
    expect(shell).toContain('onNavigate: (view: ViewKey) => void')
  })

  it('复用视口定位与 portal，高度与全量 14 项对齐，层级收敛到全局浮层体系', () => {
    expect(titlebar).toContain('computeAnchoredPosition')
    expect(titlebar).toContain('createPortal')
    const expectedHeight = ALL_NAV_ITEMS.length * 34 + 17
    expect(titlebar).toContain(`const SIMPLE_MENU_HEIGHT = ${expectedHeight}`)
    expect(titlebar).toContain("maxHeight: 'calc(100vh - 16px)'")
    expect(titlebar).toContain('zIndex: 1900')
    expect(titlebar).not.toContain('zIndex: 9999')
    expect(titlebar).toContain('aria-haspopup="menu"')
    expect(titlebar).toContain("e.key === 'Escape'")
    expect(titlebar).toContain("document.addEventListener('mousedown'")
    expect(shell).toContain('<Titlebar activeView={currentView} onNavigate={onNavigate} />')
  })
})
