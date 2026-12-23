import type { Song } from '@/types'
import { useAudioStore } from '@/stores/audioStore'
import { useQueueStore, MAX_INTERRUPT } from '@/stores/queueStore'
import { useUIStore } from '@/stores/uiStore'

/** 「下一首播放」入口动作：有当前曲时仅入队；无当前曲时走现有单曲播放路径 */
export function requestNextPlay(song: Song): void {
  const audio = useAudioStore.getState()
  if (!audio.currentSong) {
    audio.setSong(song)
    void audio.play()
    return
  }

  const queue = useQueueStore.getState()
  const currentId = (queue.activeInterrupt ?? queue.items[queue.currentIndex])?.song.id
  const alreadyQueued = song.id === currentId || queue.interrupt.some((item) => item.song.id === song.id)
  // 重复/当前曲优先于容量反馈：满额时再次点击已入队歌曲仍应说明它已存在
  const atCapacity = queue.interrupt.length >= MAX_INTERRUPT
  const queued = queue.enqueueNext(song)
  useUIStore.getState().pushInfoMessage(
    queued
      ? `已加入下一首播放：${song.title}`
      : alreadyQueued
        ? `已在下一首播放队列：${song.title}`
        : atCapacity
          ? `下一首播放队列已满（最多 ${MAX_INTERRUPT} 首）`
          : `已在下一首播放队列：${song.title}`,
  )
}
