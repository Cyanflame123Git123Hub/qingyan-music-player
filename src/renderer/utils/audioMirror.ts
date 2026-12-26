/**
 * audioMirror - 主窗口 → 迷你窗口的播放状态快照
 *
 * 迷你窗口是纯镜像窗口（不持有 AudioService），曲目 / 进度 / 邻曲全靠主窗口广播。
 * 把广播内容抽成独立模块，让「主窗口状态变化」与「迷你窗口请求快照」共用同一份
 * 序列化口径：迷你窗口刚创建 / 重新显示时主动请求一次，避免镜像停留在持久化的
 * 上次播放状态（表现为「没在播却显示上次的歌与进度」）。
 */

import { useAudioStore } from '@/stores/audioStore'
import { useQueueStore } from '@/stores/queueStore'
import type { MiniQueuePeekItem } from '@/types'

/** 队列项 → 邻曲展示条目（只取 id/标题/艺术家） */
function toPeekItem(item: { song: { id: string; title: string; artist: string } } | null): MiniQueuePeekItem | null {
  if (!item) return null
  return { id: item.song.id, title: item.song.title, artist: item.song.artist }
}

/** 当前应广播给迷你窗口的完整快照 */
export function buildAudioMirrorSnapshot() {
  const { currentTime, duration, isPlaying, volume, isMuted, currentSong } = useAudioStore.getState()
  const queue = useQueueStore.getState()
  return {
    currentTime,
    duration,
    isPlaying,
    volume,
    isMuted,
    song: currentSong,
    // 三首临时列表（上一首 / 正在播 / 下一首）的邻曲数据
    prev: toPeekItem(queue.peekPrev()),
    next: toPeekItem(queue.peekNext()),
    // 播放模式（迷你窗切换后与主窗口共用单一真源）
    playMode: queue.mode,
  }
}

/** 立即向迷你窗口推送一次快照（无桥环境静默跳过） */
export function pushAudioMirrorSnapshot(): void {
  window.electronAPI?.sendToMiniWindow('audio-state:update', buildAudioMirrorSnapshot())
}

/** 订阅播放模式变化并推送快照：主窗口暂停/空闲时切模式也能同步到迷你窗口 */
export function subscribeQueueModeMirror(): () => void {
  return useQueueStore.subscribe((state, prev) => {
    if (state.mode === prev.mode) return
    pushAudioMirrorSnapshot()
  })
}

/** 向迷你窗口推送可行动加载失败提示（如库外未授权文件；通道在主进程白名单内） */
export function pushAudioMirrorError(reason: string): void {
  window.electronAPI?.sendToMiniWindow('audio-state:error', { reason })
}
