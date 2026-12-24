/**
 * 失效条目「标识 + 单条移除」结构守护
 *
 * 判别力：
 * - 列表去掉「文件缺失」标识，或标识不再依赖 staleIds → 第 1 条失败；
 * - 右键菜单把「移除失效条目」变成常驻项（正常歌曲也能一键删库）→ 第 2 条失败；
 * - 单条移除不再复用 removeSongsByIds（丢失队列/播放态/封面级联）→ 第 2 条失败；
 * - staleIds 不再由预检写入 / 删除后不清空 → 第 3 条失败。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf-8')

const LIBRARY_VIEW = read('src/renderer/components/views/LibraryView.tsx')
const CONTEXT_MENU = read('src/renderer/components/SongContextMenu.tsx')
const STORE = read('src/renderer/stores/libraryStore.ts')

describe('失效条目标识与单条移除', () => {
  it('列表行按 staleIds 标注「文件缺失」', () => {
    expect(LIBRARY_VIEW).toContain('staleIds.has(song.id)')
    expect(LIBRARY_VIEW).toContain('文件缺失')
  })

  it('右键菜单仅在失效时出现「移除失效条目」，且复用 removeSongsByIds', () => {
    // 受 stale 门控（不是常驻项，避免正常歌曲被误删）
    expect(CONTEXT_MENU).toMatch(/\{stale && \(/)
    expect(CONTEXT_MENU).toContain('移除失效条目')
    expect(CONTEXT_MENU).toContain('removeSongsByIds([song.id])')
    // 不得触碰磁盘文件
    expect(CONTEXT_MENU).not.toContain('deleteFile')
    expect(CONTEXT_MENU).not.toContain('unlink')
  })

  it('staleIds 由全库 stat 结论写入，删除后同步清空', () => {
    // 预检写入
    expect(STORE).toContain('set({ staleIds: new Set(stale.map((s) => s.id)) })')
    // removeSongsByIds 内清空
    expect(STORE).toMatch(/const staleIds = new Set\(s\.staleIds\)\s*\n\s*for \(const id of ids\) staleIds\.delete\(id\)/)
    // pruneStaleSongs 内同步
    expect(STORE).toMatch(/for \(const song of stale\) staleIds\.delete\(song\.id\)/)
  })
})
