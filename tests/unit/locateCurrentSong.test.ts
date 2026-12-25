/**
 * 底部播放器封面 → 音乐库定位当前播放歌曲
 *
 * 行为验证：uiStore.requestLocateCurrentSong 切到音乐库并递增请求计数（纯运行时，不持久化）；
 * 结构守护：折叠/展开态封面均可点击，音乐库消费请求并清除遮挡当前歌曲的搜索/筛选条件。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { useUIStore } from '@/stores/uiStore'
import { EMPTY_FILTER } from '@/utils/libraryFilter'

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf-8')

describe('点击封面定位当前播放歌曲', () => {
  beforeEach(() => {
    useUIStore.setState({ activeTab: 'diary', locateCurrentSongRequest: 0, searchQuery: '', libraryFilter: EMPTY_FILTER })
  })

  it('切到音乐库并单调递增定位请求计数', () => {
    const store = useUIStore.getState()
    store.requestLocateCurrentSong()
    expect(useUIStore.getState().activeTab).toBe('library')
    expect(useUIStore.getState().locateCurrentSongRequest).toBe(1)
    useUIStore.getState().requestLocateCurrentSong()
    expect(useUIStore.getState().locateCurrentSongRequest).toBe(2)
  })

  it('定位请求不写入持久化字段', () => {
    const persisted = useUIStore.persist.getOptions().partialize?.(useUIStore.getState()) ?? {}
    expect(persisted).not.toHaveProperty('locateCurrentSongRequest')
  })

  it('折叠态与展开态封面均为可点击按钮并接入定位回调', () => {
    const collapsed = read('src/renderer/components/layout/player-bar/CollapsedParts.tsx')
    const expanded = read('src/renderer/components/layout/player-bar/ExpandedParts.tsx')
    const bar = read('src/renderer/components/layout/UnifiedPlayerBar.tsx')
    for (const src of [collapsed, expanded]) {
      expect(src).toContain('onCoverClick')
      expect(src).toMatch(/<button[\s\S]*?onClick=\{onCoverClick\}/)
    }
    expect(bar).toContain('requestLocateCurrentSong')
    expect((bar.match(/onCoverClick=\{handleCoverClick\}/g) ?? []).length).toBe(2)
  })

  it('音乐库响应定位请求：清除遮挡筛选并滚动居中', () => {
    const view = read('src/renderer/components/views/LibraryView.tsx')
    expect(view).toContain('locateCurrentSongRequest')
    expect(view).toContain('setSearchQuery(\'\')')
    expect(view).toContain('resetLibraryFilter()')
    expect(view).toContain('scrollToCurrentSong()')
  })
})
