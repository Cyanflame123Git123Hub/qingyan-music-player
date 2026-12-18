/**
 * useDiaryAutoLog - 自动累积每日听歌记录
 *
 * 监听 audioStore 的 isPlaying 翻转与 currentSong 变化：
 * - 播放中每 1s 调一次 diaryStore.addListenSeconds(1)，实时累积当日真实收听秒数
 * - 歌曲切换（currentSong 变化）或暂停/结束时，按本段播放起点结算真实收听时长，
 *   未听完的部分不计入 totalListenSeconds（与 StatsPlugin 口径一致：只统计真实收听）
 * - 新歌曲播放时登记去重快照（recordPlayEnd 的 songs 合并语义由 addListenSeconds 不触发，
 *   这里用 recordPlayEnd(song, 0) 仅作去重登记 + playCount +1，0 秒不影响收听统计）
 *
 * 该 hook 在 App 顶层调用一次（与 useAppBootstrap / useAppEventListeners 同层），
 * 全局只建一个 1s 计时器，暂停/停止时销毁。
 */

import { useEffect } from 'react'
import { useAudioStore } from '@/stores/audioStore'
import { useDiaryStore } from '@/stores/diaryStore'
import type { Song } from '@/types'

/** 把 Song 收敛为日记去重快照 */
function toDiaryRef(song: Song) {
  return {
    path: song.path,
    title: song.title,
    artist: song.artist,
    album: song.album,
    duration: song.duration,
  }
}

export function useDiaryAutoLog(): void {
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null
    // 当前播放段起点时间戳（用于结算本段真实收听秒数）
    let segmentStart: number | null = null
    // 上一首歌曲 id（用于检测切换）
    let lastSongId: string | null = null

    const stopTimer = () => {
      if (timer !== null) {
        clearInterval(timer)
        timer = null
      }
    }

    const flushSegment = () => {
      // 结算本段真实收听时长（秒），仅计入真实播放区间
      if (segmentStart !== null) {
        const listened = Math.round((Date.now() - segmentStart) / 1000)
        if (listened > 0) useDiaryStore.getState().addListenSeconds(listened)
        segmentStart = null
      }
    }

    const startTimer = () => {
      if (timer !== null) return
      timer = setInterval(() => {
        // 1s 粒度累积（与结算互不干扰：结算段会先 flushSegment 再重置）
        useDiaryStore.getState().addListenSeconds(1)
      }, 1000)
    }

    // 订阅 audioStore：isPlaying 翻转驱动计时器启停
    const unsub = useAudioStore.subscribe((state) => {
      const { isPlaying, currentSong } = state
      const store = useDiaryStore.getState()

      // 歌曲切换检测：新歌曲登记去重快照 + playCount
      const songId = currentSong?.id ?? null
      if (songId !== lastSongId) {
        lastSongId = songId
        if (currentSong) {
          // 0 秒登记：触发 recordPlayEnd 的 songs 去重合并与 playCount +1（不计收听时长）
          store.recordPlayEnd(toDiaryRef(currentSong), 0)
        }
      }

      if (isPlaying) {
        // 进入播放：结算上一段（若有），开启新计时段
        flushSegment()
        segmentStart = Date.now()
        startTimer()
      } else {
        // 暂停 / 停止：结算本段并停止计时
        flushSegment()
        stopTimer()
      }
    })

    return () => {
      // 组件卸载前结算未完成的播放段，避免丢失最后一段收听时长
      flushSegment()
      stopTimer()
      unsub()
    }
  }, [])
}

export default useDiaryAutoLog
