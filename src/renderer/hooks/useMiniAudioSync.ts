/**
 * useMiniAudioSync - 迷你播放器音频状态同步
 *
 * 从 MiniPlayerApp 抽出：
 * - 监听主窗口广播的音频状态更新（替代伪造的 setInterval）
 * - 进度轮播兜底（仅在播放且无 IPC 推送时推进进度）
 *
 * isPlaying / duration 由调用方传入（沿用其已有的 store 订阅），避免重复订阅。
 */

import { useEffect, useRef } from 'react'
import { useAudioStore } from '@/stores/audioStore'
import { useQueueStore } from '@/stores/queueStore'
import { isPlayMode, type MiniQueuePeekItem } from '@/types'

/** 迷你窗口三首临时列表的邻曲（上一首 / 下一首） */
export interface MiniNeighbors {
  prev: MiniQueuePeekItem | null
  next: MiniQueuePeekItem | null
}

/** IPC 推送超过此时长视为停摆，启动本地轮播推进进度（P2-11：窗口收紧） */
export const STALE_AFTER_MS = 1200
/** 停摆检测间隔 */
export const STALE_CHECK_MS = 400
/** 轮播推进间隔 */
export const INTERP_TICK_MS = 250

/**
 * 基于「锚点 + 墙钟」投影进度（纯函数，便于单测）。
 *
 * 主窗口掉线（崩溃/休眠/IPC 中断）时，迷你窗口无法再收到 timeupdate 推送，
 * 以最近一次 IPC 快照（anchor.time @ anchor.at）为锚点，按墙钟线性外推当前进度，
 * 并夹紧到 [0, duration]，避免进度条冻结或跳帧。
 */
export function projectProgress(anchor: { time: number; at: number }, now: number, duration: number): number {
  const elapsed = (now - anchor.at) / 1e3
  const projected = anchor.time + elapsed
  return duration > 0 ? Math.min(projected, duration) : projected
}

export function useMiniAudioSync(
  isPlaying: boolean,
  duration: number,
  onNeighbors?: (neighbors: MiniNeighbors) => void,
): void {
  // ── 监听主窗口广播的音频状态更新（替代伪造的 setInterval） ──
  const lastIPCUpdateRef = useRef(0)
  const anchorRef = useRef({ time: 0, at: 0 })
  // 回调存 ref：避免父组件每次渲染传入新函数导致 IPC 监听反复重建（漏事件）
  const neighborsRef = useRef(onNeighbors)
  useEffect(() => {
    neighborsRef.current = onNeighbors
  }, [onNeighbors])
  useEffect(() => {
    const cleanup = window.electronAPI.onAudioStateUpdate((data) => {
      const now = Date.now()
      lastIPCUpdateRef.current = now
      const { currentTime: curTime, duration: curDur, isPlaying: curPlay, volume: curVol, isMuted: curMuted, song } = data
      const store = useAudioStore.getState()
      // 三首临时列表的邻曲随每次广播更新（无字段时按空处理，兼容旧主窗口）
      neighborsRef.current?.({ prev: data.prev ?? null, next: data.next ?? null })
      // 播放模式镜像：与主窗口共用 queueStore.mode 单一真源
      if (data.playMode && isPlayMode(data.playMode) && useQueueStore.getState().mode !== data.playMode) {
        useQueueStore.setState({ mode: data.playMode })
      }
      // 音量/静音以主窗口为准（无论是否有曲目都先对齐）
      if (curVol !== store.volume || curMuted !== store.isMuted) {
        useAudioStore.setState({ volume: curVol, isMuted: curMuted })
      }
      // 主窗口清空当前歌曲（删库/清空队列等）时必须同步清空镜像：
      // 旧实现只在 song 非空时同步，迷你窗口会残留已移除的曲目；此时点击播放/拖动进度
      // 会在镜像 store 上乐观翻转出「正在播放」幽灵态，而主窗口无歌可播不会广播纠正。
      if (!song) {
        if (store.currentSong) store.setSong(null)
        useAudioStore.setState({ isPlaying: false, currentTime: 0, duration: 0 })
        anchorRef.current = { time: 0, at: now }
        return
      }
      // 歌曲切换时同步完整元数据
      if (song.id !== store.currentSong?.id) {
        // 迷你窗口只做镜像展示，不持有可播放路径：置空 path 后 AudioService 无法加载，
        // 避免 store.play() 在迷你窗口内重复播放同一首歌（与主窗口形成双重声音）
        store.setSong({ ...song, path: '' })
        store.onTimeUpdate(0, 0)
      } else if (store.currentSong && (song.updatedAt ?? 0) !== (store.currentSong.updatedAt ?? 0)) {
        // T23：同歌被编辑元数据（改标题/艺术家等，主窗口 currentSong 已刷新）——
        // id 相同不会触发上面的切歌分支，须按 updatedAt 变化单独刷新，否则迷你窗口残留旧标题。
        // 仅刷新元数据，进度/播放态保持不变（不调 onTimeUpdate，避免进度回跳）。
        store.setSong({ ...store.currentSong, ...song, path: '' })
      }
      // 同步进度/播放态（取最新快照：上面 setSong 后旧快照的 currentSong 仍是切歌前的值，
      // 旧写法在切歌那次广播里会跳过进度与播放态同步，要等下一次广播才纠正）
      const latest = useAudioStore.getState()
      if (latest.currentSong?.id === song.id) {
        latest.onTimeUpdate(curTime, curDur)
        // 记录锚点：主窗口掉线后轮播据此按墙钟外推
        anchorRef.current = { time: curTime, at: now }
        if (curPlay !== latest.isPlaying) {
          useAudioStore.setState({ isPlaying: curPlay })
        }
      }
    })
    return cleanup
  }, [])

  // ── 进度轮播（仅在播放且无 IPC 推送时作为备用；基于锚点墙钟外推，避免跳帧） ──
  useEffect(() => {
    if (!isPlaying || duration <= 0) return
    let interval: ReturnType<typeof setInterval> | null = null
    const stop = () => {
      if (interval) {
        clearInterval(interval)
        interval = null
      }
    }
    const tick = () => {
      const state = useAudioStore.getState()
      state.onTimeUpdate(projectProgress(anchorRef.current, Date.now(), state.duration), state.duration)
    }
    const checkStale = () => {
      if (Date.now() - lastIPCUpdateRef.current > STALE_AFTER_MS) {
        if (!interval) interval = setInterval(tick, INTERP_TICK_MS)
      } else {
        stop()
      }
    }
    checkStale()
    const guard = setInterval(checkStale, STALE_CHECK_MS)
    return () => {
      clearInterval(guard)
      stop()
    }
  }, [isPlaying, duration])
}
