/**
 * useDiaryAutoLog - 自动累积每日听歌记录
 *
 * 监听 audioStore 的播放态与当前曲目变化，全局只保留一个 1s 计时器：
 * - 播放中按「毫秒余额」结算：累计满 1 秒才写入 totalListenSeconds，残余毫秒留到下一秒。
 * - 订阅回调只在 isPlaying 或曲目 id 变化时动作；进度更新不会触发结算，避免重复计秒。
 * - 暂停 / 停止 / 卸载时结算整秒（未满 1 秒不计入）。
 * - 新曲目出现时登记去重快照并 playCount +1（0 秒登记，不影响收听时长）。
 * - 同步驱动 growthStore 的终身成长计数（收听秒数 / 有效播放 / 连续天数 / 日记数）。
 *
 * 该 hook 在 App 顶层调用一次。
 */

import { useEffect } from 'react'
import { useAudioStore } from '@/stores/audioStore'
import { useDiaryStore } from '@/stores/diaryStore'
import { useGrowthStore } from '@/stores/growthStore'
import { PluginManager } from '@/plugins/PluginManager'
import type { StatsPlugin } from '@/plugins/StatsPlugin'
import type { DiarySongRef, Song } from '@/types'

/** 有效播放阈值：单曲累计收听 ≥30 秒或 ≥ 时长 50% */
const VALID_PLAY_MIN_SECONDS = 30
const VALID_PLAY_MIN_RATIO = 0.5

/** 判定单曲累计收听是否达到有效播放阈值（纯函数，便于单测） */
export function isSongValidPlay(totalSeconds: number, duration: number): boolean {
  return totalSeconds >= VALID_PLAY_MIN_SECONDS
    || (duration > 0 && totalSeconds >= duration * VALID_PLAY_MIN_RATIO)
}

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
  /** 播放段结束（暂停 / 切曲 / 停止）时回调，传本段真实收听秒数 */
  onSegmentEnd?: (song: DiarySongRef, seconds: number) => void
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
  let lastSongRef: DiarySongRef | null = null
  let segmentSeconds = 0

  const settle = (at: number) => {
    if (segmentStart === null) return
    carryMs += Math.max(0, at - segmentStart)
    const whole = Math.floor(carryMs / 1000)
    if (whole > 0) {
      deps.addListenSeconds(whole)
      segmentSeconds += whole
      carryMs -= whole * 1000
    }
    segmentStart = at
  }

  /** 结算当前播放段并交回所属歌曲的收听秒数（不重复回调） */
  const finishSegment = () => {
    if (lastSongRef && segmentSeconds > 0) deps.onSegmentEnd?.(lastSongRef, segmentSeconds)
    segmentSeconds = 0
  }

  return {
    onAudioState({ isPlaying, currentSong }) {
      const songId = currentSong?.id ?? null
      if (songId !== lastSongId) {
        // 切歌前先结算旧曲剩余秒数，避免旧段时长串到新曲
        if (lastPlaying) settle(now())
        finishSegment()
        lastSongId = songId
        lastSongRef = currentSong ? toDiaryRef(currentSong) : null
        if (currentSong) deps.recordPlay(lastSongRef!)
      }
      if (isPlaying === lastPlaying) return
      lastPlaying = isPlaying
      if (isPlaying) {
        segmentStart = now()
        carryMs = 0
        deps.startTimer()
      } else {
        settle(now())
        finishSegment()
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
      finishSegment()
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
    /** 单曲跨播放段累计收听秒数（用于有效播放阈值判定） */
    const listenByPath = new Map<string, number>()
    const controller = createDiaryAutoLog({
      recordPlay: (song) => useDiaryStore.getState().recordPlayEnd(song, 0),
      addListenSeconds: (sec) => {
        useDiaryStore.getState().addListenSeconds(sec)
        const growth = useGrowthStore.getState()
        growth.addListenSeconds(sec)
        growth.recordDay()
      },
      onSegmentEnd: (song, sec) => {
        const total = (listenByPath.get(song.path) ?? 0) + sec
        listenByPath.set(song.path, total)
        const duration = song.duration ?? 0
        if (isSongValidPlay(total, duration)) {
          const growth = useGrowthStore.getState()
          growth.recordValidPlay(song.path)
          growth.recordDay()
          listenByPath.delete(song.path)
        }
      },
      startTimer: () => {
        if (timer !== null) return
        timer = setInterval(() => controller.tick(), 1000)
      },
      stopTimer,
    })
    const unsub = useAudioStore.subscribe((state) => {
      controller.onAudioState({ isPlaying: state.isPlaying, currentSong: state.currentSong })
    })
    // 日记发布同步到终身成长计数（避免 diaryStore ↔ growthStore 循环依赖）
    let lastPostCount = useDiaryStore.getState().posts.length
    const unsubPosts = useDiaryStore.subscribe((state) => {
      if (state.posts.length > lastPostCount) {
        const growth = useGrowthStore.getState()
        growth.recordPost()
        growth.recordDay()
      }
      lastPostCount = state.posts.length
    })
    // 老用户一次性迁移 StatsPlugin 累计数据（migrateFromStats 内部幂等）
    try {
      const pm = PluginManager.getInstance()
      if (pm.isEnabled('stats')) {
        const data = pm.getPlugin<StatsPlugin>('stats')?.getStats()
        if (data) useGrowthStore.getState().migrateFromStats(data.totalPlays, data.totalTime)
      }
    } catch { /* 插件未就绪：跳过迁移，后续启动再试 */ }
    return () => {
      unsub()
      unsubPosts()
      controller.dispose()
    }
  }, [])
}

export default useDiaryAutoLog
