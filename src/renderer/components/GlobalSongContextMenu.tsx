/**
 * GlobalSongContextMenu - 歌曲右键菜单全局化（§10.2 顺序 1）
 *
 * 音乐库列表空白处与侧栏右键时，以当前播放歌曲为目标弹出统用的 SongContextMenu；
 * 行级右键（[data-song-id]）与其他视图自有右键由各自处理，不重复弹菜单。
 * 无当前播放歌曲时静默忽略，不打扰用户。
 */

import { useEffect, useState } from 'react'
import type { Song } from '@/types'
import { useAudioStore } from '@/stores/audioStore'
import { SongContextMenu } from '@/components/SongContextMenu'

interface GlobalMenuState {
  song: Song
  x: number
  y: number
}

export function GlobalSongContextMenu() {
  const [menu, setMenu] = useState<GlobalMenuState | null>(null)

  useEffect(() => {
    const onContextMenu = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      // 输入框内保留浏览器原生右键（复制/粘贴）
      if (target.closest('input, textarea, select, [contenteditable="true"]')) return
      // 仅覆盖音乐库空白处与侧栏；其余视图（播放页/歌单/封面/歌词）保留自有右键
      const inSidebar = target.closest('aside.sidebar')
      const inLibraryBlank = target.closest('.library-view-root')
      if (!inSidebar && !inLibraryBlank) return
      // 歌曲行已有专用右键菜单（按行目标歌曲操作）
      if (target.closest('[data-song-id]')) return
      const currentSong = useAudioStore.getState().currentSong
      if (!currentSong) return
      event.preventDefault()
      setMenu({ song: currentSong, x: event.clientX, y: event.clientY })
    }
    document.addEventListener('contextmenu', onContextMenu)
    return () => document.removeEventListener('contextmenu', onContextMenu)
  }, [])

  if (!menu) return null
  return (
    <SongContextMenu
      song={menu.song}
      x={menu.x}
      y={menu.y}
      onClose={() => setMenu(null)}
    />
  )
}
