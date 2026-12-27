/**
 * 封面图库单歌曲管理入口结构守护
 *
 * 判别力：
 * - 「按歌曲筛选」输入框已移除（搜索封面图库可取代筛选），相关候选下拉/工具一并清理
 * - 单歌曲管理模式仍可由时间轴「管理」与网格卡片「管理封面」进入，且保留「退出管理页」
 * - 多引用共享封面进入管理页时给出歌曲候选，避免错误进入任意一首
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'

const src = readFileSync(
  resolve(process.cwd(), 'src/renderer/components/cover-gallery/ManageGalleryPanel.tsx'),
  'utf-8',
)

describe('封面图库单歌曲管理入口', () => {
  it('移除按歌曲筛选框与候选下拉，避免与图库搜索功能重叠', () => {
    expect(src).not.toContain('按歌曲筛选')
    expect(src).not.toContain('songFilterLabel')
    expect(src).not.toContain('songDropdownOpen')
    expect(src).not.toContain('filterSongCandidates')
    expect(src).not.toContain('aria-autocomplete="list"')
    expect(src).not.toContain('role="listbox"')
  })

  it('保留内部 songFilter 管理态与「退出管理页」唯一出口', () => {
    expect(src).toContain("useState('')")
    expect(src).toContain('const [songFilter, setSongFilter]')
    expect(src).toContain('退出管理页')
    expect(src).toContain('const exitSongMode =')
    expect(src.match(/\{!songFilter && \(/g)?.length ?? 0).toBeGreaterThanOrEqual(3)
  })

  it('时间轴「管理」与网格卡片「管理封面」共用 enterSongMode', () => {
    expect(src).toContain('const enterSongMode =')
    expect(src).toContain('onManage={enterSongMode}')
    expect(src).toContain('onRequestManage={handleRequestManage}')
    expect(src).toContain('管理封面')
    expect(src).toContain('const handleRequestManage =')
    expect(src).toContain("kind: 'manage'")
  })
})
