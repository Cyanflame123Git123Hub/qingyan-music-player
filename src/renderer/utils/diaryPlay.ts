/**
 * diaryPlay - 日记嵌入歌曲的播放入口
 *
 * 优先用完整曲库起播（保持「下一首/上一首」队列语义，与 LibraryView 一致）；
 * 若曲库中已移除该曲，则用日记里的歌曲快照构造单曲队列兜底播放。
 */

import type { DiarySongRef, Song } from '@/types'
import { useLibraryStore } from '@/stores/libraryStore'
import { useQueueStore } from '@/stores/queueStore'
import { useAudioStore } from '@/stores/audioStore'

export function playDiarySong(ref: DiarySongRef): void {
  const allSongs = Array.from(useLibraryStore.getState().songs.values())
  const idx = allSongs.findIndex((s) => s.path === ref.path)
  if (idx >= 0) {
    const queue = allSongs
    useQueueStore.getState().setQueue(queue, idx)
    useAudioStore.getState().setSong(queue[idx])
    void useAudioStore.getState().play()
    return
  }

  const now = Date.now()
  const fallback: Song = {
    id: `diary_${ref.path}`,
    path: ref.path,
    title: ref.title,
    artist: ref.artist || '',
    album: ref.album || '',
    duration: ref.duration || 0,
    addedAt: now,
    updatedAt: now,
    cover: ref.cover,
  }
  useQueueStore.getState().setQueue([fallback], 0)
  useAudioStore.getState().setSong(fallback)
  void useAudioStore.getState().play()
}
