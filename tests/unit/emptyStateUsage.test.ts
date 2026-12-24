/**
 * 空态统一（批 3）结构守护
 *
 * 判别力：
 * - 若某个列表视图改回手写空态（居中 div / 行内小字），第 1 条失败；
 * - E2E 依赖的空态字面量（音乐库为空 / 曲库为空）被改动时第 2 条失败，
 *   避免「统一文案」悄悄打破 tests/e2e/electron/* 的断言；
 * - 副文案写回手写 opacity（0.6 / 0.7）而不是 --text-muted 时第 3 条失败。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf-8')

const LIBRARY = read('src/renderer/components/views/LibraryView.tsx')
const PLAYER = read('src/renderer/components/views/PlayerView.tsx')
const LYRICS = read('src/renderer/components/views/LyricsLibraryList.tsx')
const PLAYLIST = read('src/renderer/components/views/PlaylistView.tsx')

describe('空态统一走 EmptyState', () => {
  it('四个列表视图都复用同一组件', () => {
    for (const src of [LIBRARY, PLAYER, LYRICS, PLAYLIST]) {
      expect(src).toContain("from '@/components/EmptyState'")
      expect(src).toMatch(/<EmptyState/)
    }
  })

  it('E2E 依赖的空态字面量保持不变', () => {
    // core-modules / performance 断言「音乐库为空」
    expect(LIBRARY).toContain('音乐库为空')
    expect(PLAYER).toContain('音乐库为空')
    // lyrics-library 断言「曲库为空」
    expect(LYRICS).toContain('曲库为空')
  })

  it('空态副文案不再手写 opacity（走 --text-muted）', () => {
    for (const src of [LIBRARY, PLAYER, LYRICS, PLAYLIST]) {
      expect(src).not.toMatch(/opacity: 0\.[67]/)
    }
  })

  it('播放页 / 歌词库 / 歌单不再保留手写空态容器', () => {
    expect(PLAYER).not.toMatch(/padding: 40, textAlign: 'center'/)
    expect(LYRICS).not.toMatch(/padding: '60px 20px'/)
    expect(PLAYLIST).not.toMatch(/padding: 40, textAlign: 'center'/)
  })
})
