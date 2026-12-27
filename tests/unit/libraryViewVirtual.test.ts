/**
 * LibraryView 虚拟滚动窗口计算（L-11）
 *
 * 判别力：若退化成"整表渲染"（start 恒为 0、end 恒为 total），
 * 「渲染行数受视口限制」「渲染行数上限与列表规模无关」会失败；
 * 若去掉 scrollTop 夹紧，列表缩短后的残留 scrollTop 会让 end < total（滚不到底、底部空白）；
 * 若占位高度算错，「占位 + 真实行 = 内容总高度」会失败（滚动条长度失真）。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { computeVirtualWindow } from '@/utils/virtualScroll'

/** 与组件内 ROW_HEIGHT / OVERSCAN 保持一致 */
const ROW = 45
const OVERSCAN = 6
const VIEWPORT = 600
const TOTAL = 1000
/** 视口 600 / 行高 45 → 14 行可视，+1 行边界，上下各 OVERSCAN 行 */
const BOUND = Math.ceil(VIEWPORT / ROW) + 1 + OVERSCAN * 2

describe('computeVirtualWindow', () => {
  it('空列表返回空窗口', () => {
    expect(computeVirtualWindow(0, VIEWPORT, 0)).toEqual({
      start: 0,
      end: 0,
      topPad: 0,
      bottomPad: 0,
    })
  })

  it('顶部：无上方占位，尾部占位等于剩余高度', () => {
    const w = computeVirtualWindow(0, VIEWPORT, TOTAL)
    expect(w.start).toBe(0)
    expect(w.topPad).toBe(0)
    expect(w.end).toBe(BOUND)
    expect(w.bottomPad).toBe((TOTAL - w.end) * ROW)
  })

  it('中部：上方占位随滚动位置前移，渲染行数不变', () => {
    const w = computeVirtualWindow(50 * ROW, VIEWPORT, TOTAL)
    expect(w.start).toBe(50 - OVERSCAN)
    expect(w.topPad).toBe((50 - OVERSCAN) * ROW)
    expect(w.end - w.start).toBe(BOUND)
  })

  it('底部：无下方占位，末行可达', () => {
    const w = computeVirtualWindow(TOTAL * ROW - VIEWPORT, VIEWPORT, TOTAL)
    expect(w.end).toBe(TOTAL)
    expect(w.bottomPad).toBe(0)
  })

  it('渲染行数上限与列表规模无关（数千首也只渲染可视区）', () => {
    for (const total of [50, 1000, 5000, 50000]) {
      for (const scrollTop of [0, ROW * 37, total * ROW - VIEWPORT, total * ROW * 2]) {
        const w = computeVirtualWindow(scrollTop, VIEWPORT, total)
        expect(w.start).toBeGreaterThanOrEqual(0)
        expect(w.end).toBeLessThanOrEqual(total)
        expect(w.end - w.start).toBeLessThanOrEqual(BOUND)
        expect(w.end).toBeGreaterThan(w.start)
      }
    }
  })

  it('占位高度 + 真实行高度恒等于内容总高度（滚动条长度不失真）', () => {
    for (const total of [1, 20, 1000, 5000]) {
      for (let scrollTop = 0; scrollTop <= total * ROW; scrollTop += ROW * 97) {
        const w = computeVirtualWindow(scrollTop, VIEWPORT, total)
        expect(w.topPad + (w.end - w.start) * ROW + w.bottomPad).toBe(total * ROW)
      }
    }
  })

  it('内容外 scrollTop（列表缩短后的残留值）被夹紧，渲染尾部而非空白', () => {
    const w = computeVirtualWindow(999999, VIEWPORT, TOTAL)
    expect(w.end).toBe(TOTAL)
    expect(w.bottomPad).toBe(0)
    expect(w.end - w.start).toBeGreaterThan(0)
  })
})

/**
 * PlayerView 结构守护（静态解析，不导入组件以免依赖 DOM/React 运行时）。
 *
 * 判别力：若有人把播放页歌曲列表改回 `filteredSongs.map(...)` 整表渲染，
 * 「仅渲染可视区切片」与「未退化为整表 map」会失败（数千行会阻塞主线程数百毫秒并占用数百 MB）。
 */
describe('PlayerView 虚拟滚动结构守护', () => {
  const src = readFileSync(
    resolve(process.cwd(), 'src/renderer/components/views/PlayerView.tsx'),
    'utf-8'
  )

  it('复用共享的 computeVirtualWindow 计算可视窗口', () => {
    expect(src).toContain("from '@/utils/virtualScroll'")
    expect(src).toMatch(/computeVirtualWindow\s*\(/)
  })

  it('只渲染可视区切片，并保留上下占位行', () => {
    expect(src).toMatch(/filteredSongs\.slice\(start,\s*end\)/)
    expect(src).toMatch(/topPad\s*>\s*0/)
    expect(src).toMatch(/bottomPad\s*>\s*0/)
  })

  it('未退化为整表 map 渲染', () => {
    expect(src).not.toMatch(/filteredSongs\.map\(/)
  })

  it('挂载时仅在曲库为空时加载（不再每次进页全量重读）', () => {
    // 判别力：每次进入播放页都 loadLibrary() 会整表切回「加载中」并全库重排
    expect(src).toMatch(/state\.songs\.size\s*>\s*0/)
    expect(src).not.toMatch(/\n\s*loadLibrary\(\)\n/)
  })

  it('表头与数据行列数一致（5 列，含时长），「更多」锚定歌曲操作菜单', () => {
    const thead = src.slice(src.indexOf('<thead>'), src.indexOf('</thead>'))
    const dataRow = src.slice(src.indexOf('filteredSongs.slice(start, end).map'), src.indexOf('{bottomPad > 0'))
    expect((thead.match(/<th\b/g) ?? []).length).toBe(5)
    expect((dataRow.match(/<td\b/g) ?? []).length).toBe(5)
    // 表头与数据行同列宽、同对齐，避免「标题栏和列表内容不统一」
    for (const width of [32, 60, 56]) {
      expect(thead).toContain(`width: ${width}`)
      expect(dataRow).toContain(`width: ${width}`)
    }
    expect((thead.match(/textAlign: 'center'/g) ?? []).length).toBe(2)
    expect((thead.match(/textAlign: 'right'/g) ?? []).length).toBe(1)
    expect(dataRow).toContain("song.duration > 0 ? formatDuration(song.duration) : '-:--'")
    expect(dataRow).toContain('title="更多操作"')
    expect(dataRow).toContain('setSongMenu({ song, x: rect.right - 196, y: rect.bottom + 4 })')
    expect(src).not.toContain("from '@/utils/requestNextPlay'")
  })
})