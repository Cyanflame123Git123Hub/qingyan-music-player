/**
 * hostEvents - 宿主事件 → 插件事件总线桥
 *
 * 将播放 / 队列 / 曲库 / 设置 / 听歌日记的宿主状态变化，统一转换为 SystemEvent
 * 广播到插件事件总线（sourceId = 'host'）：
 * - 仅在存在订阅者时才构造并广播负载（hasSubscribers 短路），无插件监听时零额外开销；
 * - 低层音频高频事件（timeUpdate / ended / buffering / error）由 AudioBridge 订阅回调提供，
 *   不走状态广播，避免高频 setState 触发额外遍历；
 * - 返回清理函数，宿主卸载时解除全部 store 订阅。
 */

import { PluginManager } from './PluginManager'
import { SystemEvent } from './interfaces'
import { useAudioStore } from '@/stores/audioStore'
import { useQueueStore } from '@/stores/queueStore'
import { useLibraryStore } from '@/stores/libraryStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useDiaryStore, todayKey } from '@/stores/diaryStore'

/**
 * 连接宿主事件桥，返回解除函数。
 * @param pm 目标插件管理器（默认单例，便于测试注入）
 */
export function connectPluginHostEvents(pm: PluginManager = PluginManager.getInstance()): () => void {
  const emit = (event: SystemEvent, data?: unknown): void => {
    if (!pm.hasSubscribers(event)) return
    pm.broadcast('host', event, data)
  }
  const unsubscribes: Array<() => void> = []

  // 播放态：播放/暂停 + 切歌（播放进度不走事件总线，由 AudioBridge.onTimeUpdate 提供）
  unsubscribes.push(useAudioStore.subscribe((state, prev) => {
    const song = state.currentSong
    if (state.isPlaying !== prev.isPlaying) {
      emit(state.isPlaying ? SystemEvent.AUDIO_PLAY : SystemEvent.AUDIO_PAUSE, {
        song: song ? { path: song.path, title: song.title, artist: song.artist } : null,
      })
    }
    if (song && song.path !== prev.currentSong?.path) {
      emit(SystemEvent.AUDIO_SONG_CHANGED, {
        song: {
          path: song.path,
          title: song.title,
          artist: song.artist,
          album: song.album,
          duration: song.duration,
        },
      })
    }
  }))

  // 队列：列表或当前索引变化
  unsubscribes.push(useQueueStore.subscribe((state, prev) => {
    if (state.items !== prev.items || state.currentIndex !== prev.currentIndex) {
      emit(SystemEvent.QUEUE_CHANGED, {
        count: state.items.length,
        currentIndex: state.currentIndex,
      })
    }
  }))

  // 曲库：歌曲 Map 被替换（扫描 / 入库 / 编辑 / 清理）
  unsubscribes.push(useLibraryStore.subscribe((state, prev) => {
    if (state.songs !== prev.songs) {
      emit(SystemEvent.LIBRARY_UPDATED, { count: state.songs.size })
    }
  }))

  // 设置：列出发生变化的字段名（不广播值，避免泄露敏感配置）
  unsubscribes.push(useSettingsStore.subscribe((state, prev) => {
    const keys: string[] = []
    const cur = state as unknown as Record<string, unknown>
    const old = prev as unknown as Record<string, unknown>
    for (const key of Object.keys(cur)) {
      if (typeof cur[key] === 'function') continue
      if (cur[key] !== old[key]) keys.push(key)
    }
    if (keys.length > 0) emit(SystemEvent.SETTINGS_CHANGED, { keys })
  }))

  // 听歌日记：手动日记新增/编辑/删除 + 每日听歌记录更新
  unsubscribes.push(useDiaryStore.subscribe((state, prev) => {
    if (state.posts !== prev.posts) {
      const latest = state.posts[0]
      emit(SystemEvent.DIARY_POST_SAVED, {
        count: state.posts.length,
        date: latest?.date ?? null,
        mood: latest?.mood ?? null,
      })
    }
    if (state.dailyRecords !== prev.dailyRecords) {
      const today = state.dailyRecords[todayKey()]
      emit(SystemEvent.DIARY_RECORDED, {
        date: today?.date ?? null,
        playCount: today?.playCount ?? 0,
        totalListenSeconds: today?.totalListenSeconds ?? 0,
      })
    }
  }))

  return () => {
    for (const unsub of unsubscribes) unsub()
  }
}
