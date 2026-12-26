/**
 * 歌曲菜单全局化与「下一首」行角标守护（§10.2 顺序 1，静态解析，不依赖 DOM 运行时）
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'

function readSource(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf-8')
}

describe('全局歌曲右键菜单（音乐库空白处 / 侧栏）', () => {
  const globalMenu = readSource('src/renderer/components/GlobalSongContextMenu.tsx')
  const shell = readSource('src/renderer/components/layout/Shell.tsx')
  const library = readSource('src/renderer/components/views/LibraryView.tsx')

  it('仅覆盖音乐库空白处与侧栏，跳过行级右键与输入框', () => {
    expect(globalMenu).toContain("target.closest('aside.sidebar')")
    expect(globalMenu).toContain("target.closest('.library-view-root')")
    expect(globalMenu).toContain("target.closest('[data-song-id]')")
    expect(globalMenu).toContain("target.closest('input, textarea, select, [contenteditable=\"true\"]')")
    expect(globalMenu).toContain('useAudioStore.getState().currentSong')
  })

  it('Shell 挂载全局菜单，LibraryView 提供根标识与行 songId', () => {
    expect(shell).toContain('<GlobalSongContextMenu />')
    expect(library).toContain('className="library-view-root"')
    expect(library).toContain('data-song-id={song.id}')
  })
})

describe('「下一首」行角标（interrupt[0] 随消费更新）', () => {
  const library = readSource('src/renderer/components/views/LibraryView.tsx')
  const playlist = readSource('src/renderer/components/views/PlaylistView.tsx')
  const row = readSource('src/renderer/components/views/playlist/SongRow.tsx')

  it('音乐库与歌单列表均按插队首项显示角标', () => {
    expect(library).toContain('useQueueStore((s) => s.interrupt)')
    expect(library).toContain('upNextSongId === song.id')
    expect(playlist).toContain('useQueueStore((s) => s.interrupt[0]?.song.id)')
    expect(playlist).toContain('upNext={upNextSongId === song.id}')
    expect(row).toContain('upNext?: boolean')
    for (const src of [library, row]) {
      expect(src).toContain('aria-label="下一首"')
      expect(src).toContain('已设为下一首播放')
    }
  })
})
