/**
 * LibraryView 状态外壳常驻（批 1）结构守护
 *
 * 判别力：
 * - 若把「加载 / 错误 / 空库 / 无匹配」改回整页 return，外壳（标题、搜索、重新扫描、
 *   筛选条、扫描横幅）会被卸载 —— 空库首次扫描时连「取消扫描」都点不到，第 1 条失败；
 * - 若占位不放进列表容器，第 2 条失败；
 * - 若横幅被移到列表容器之后（或删掉），第 3 条失败；
 * - 若错误态重试又写回手写循环，第 4 条失败（单文件夹失败会中断后续且不汇总原因）。
 *
 * 采用与 libraryViewVirtual.test.ts 相同的静态解析方式，不导入组件以避免
 * 依赖 React 运行时与大量 store 依赖。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'

const src = readFileSync(
  resolve(process.cwd(), 'src/renderer/components/views/LibraryView.tsx'),
  'utf-8'
)

describe('LibraryView 状态外壳常驻', () => {
  it('加载 / 错误 / 空库 / 无匹配不再整页早退', () => {
    expect(src).not.toMatch(/if \(isLoading\) \{\s*return/)
    expect(src).not.toMatch(/if \(error\) \{\s*return/)
    expect(src).not.toMatch(/if \(songList\.length === 0\) \{\s*return/)
    expect(src).not.toMatch(/if \(showNoFilterMatch\) \{\s*return/)
  })

  it('四态统一走 EmptyState，并作为列表容器内的占位渲染', () => {
    expect(src).toContain("from '@/components/EmptyState'")
    expect(src).toMatch(/\{content \?\? \(/)
    expect((src.match(/<EmptyState/g) ?? []).length).toBeGreaterThanOrEqual(4)
  })

  it('扫描横幅位于列表容器之前，且极简视图不再隐藏进度与取消（批 2）', () => {
    const banner = src.indexOf('{storeScanning && (')
    const list = src.indexOf('{content ?? (')
    expect(banner).toBeGreaterThan(-1)
    expect(list).toBeGreaterThan(banner)
    // 极简视图也展示扫描进度与「取消扫描」：不得再被 !simple 门控
    expect(src).not.toMatch(/!simple && storeScanning/)
    expect(src).toMatch(/action=\{\{ label: '取消扫描'/)
  })

  it('状态提醒统一走 StatusBanner（不再手写内联横幅结构）', () => {
    expect(src).toContain("from '@/components/StatusBanner'")
    expect((src.match(/<StatusBanner/g) ?? []).length).toBeGreaterThanOrEqual(3)
    // 失败横幅在极简视图同样可见（错误不应被隐藏）
    expect(src).not.toMatch(/!simple && rescanErrors\.length > 0/)
  })

  it('错误态重试复用 rescanAllFolders，不再手写第三套重扫循环', () => {
    expect(src).toMatch(/rescanAllFolders\(musicFolders\)/)
    expect(src).not.toMatch(/for \(const folder of musicFolders\)/)
  })
})
