/**
 * useDiaryAutoLog - 自动累积每日听歌记录
 *
 * 监听 audioStore 的播放态与当前曲目变化，全局只保留一个 1s 计时器：
 * - 播放中按「毫秒余额」结算：累计满 1 秒才写入 totalListenSeconds，残余毫秒留到下一秒。
 * - 订阅回调只在 isPlaying 或曲目 id 变化时动作；进度更新不会触发结算，避免重复计秒。
 * - 暂停 / 停止 / 卸载时结算整秒（未满 1 秒不计入）。
 * - 新曲目出现时登记去重快照并 playCount +1（0 秒登记，不影响收听时长）。
 *
 * 该 hook 在 App 顶层调用一次。
 */

import { useEffect } from 'react'
import { useAudioStore } from '@/stores/audioStore'
import { useDiaryStore } from '@/stores/diaryStore'
import type { DiarySongRef, Song } from '@/types'

/** 把 Song 收敛为日记去重快照 */
function toDiaryRef(song: Song): DiarySongRef {
  return {
    path: song.path,
    title: song.title,
    artist: song.artist,
    album: song.album,
    duration: song.duration,
  }
}

export interface DiaryAutoLogController {
  /** 响应 audioStore 状态变化；仅播放态翻转或曲目切换时动作 */
  onAudioState: (state: { isPlaying: boolean; currentSong: Song | null }) => void
  /** 1s 计时回调：结算已满整秒的收听时长 */
  tick: (at?: number) => void
  /** 卸载 / 停止时结算残余整秒并停止计时 */
  dispose: (at?: number) => void
}

export interface DiaryAutoLogDeps {
  /** 登记一次播放（0 秒，用于 playCount 与去重快照） */
  recordPlay: (song: DiarySongRef) => void
  /** 累加真实收听秒数 */
  addListenSeconds: (seconds: number) => void
  /** 播放开始时启动 1s 计时器（幂等） */
  startTimer: () => void
  /** 暂停 / 停止时销毁计时器（幂等） */
  stopTimer: () => void
  /** 时钟源（测试可注入） */
  now?: () => number
}

/**
 * 纯逻辑控制器：毫秒余额结算，保证同一播放段只按真实流逝时间计秒，
 * 不因高频状态更新重复累加。
 */
export function createDiaryAutoLog(deps: DiaryAutoLogDeps): DiaryAutoLogController {
  const now = deps.now ?? Date.now
  let segmentStart: number | null = null
  let carryMs = 0
  let lastSongId: string | null = null
  let lastPlaying = false

  const settle = (at: number) => {
    if (segmentStart === null) return
    carryMs += Math.max(0, at - segmentStart)
    const whole = Math.floor(carryMs / 1000)
    if (whole > 0) {
      deps.addListenSeconds(whole)
      carryMs -= whole * 1000
    }
    segmentStart = at
  }

  return {
    onAudioState({ isPlaying, currentSong }) {
      const songId = currentSong?.id ?? null
      if (songId !== lastSongId) {
        lastSongId = songId
        if (currentSong) deps.recordPlay(toDiaryRef(currentSong))
      }
      if (isPlaying === lastPlaying) return
      lastPlaying = isPlaying
      if (isPlaying) {
        segmentStart = now()
        carryMs = 0
        deps.startTimer()
      } else {
        settle(now())
        segmentStart = null
        carryMs = 0
        deps.stopTimer()
      }
    },
    tick(at = now()) {
      if (lastPlaying) settle(at)
    },
    dispose(at = now()) {
      settle(at)
      segmentStart = null
      carryMs = 0
      lastPlaying = false
      deps.stopTimer()
    },
  }
}

export function useDiaryAutoLog(): void {
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null
    const stopTimer = () => {
      if (timer !== null) {
        clearInterval(timer)
        timer = null
      }
    }
    const controller = createDiaryAutoLog({
      recordPlay: (song) => useDiaryStore.getState().recordPlayEnd(song, 0),
      addListenSeconds: (sec) => useDiaryStore.getState().addListenSeconds(sec),
      startTimer: () => {
        if (timer !== null) return
        timer = setInterval(() => controller.tick(), 1000)
      },
      stopTimer,
    })
    const unsub = useAudioStore.subscribe((state) => {
      controller.onAudioState({ isPlaying: state.isPlaying, currentSong: state.currentSong })
    })
    return () => {
      unsub()
      controller.dispose()
    }
  }, [])
}

export default useDiaryAutoLog
