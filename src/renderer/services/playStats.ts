/**
 * playStats - 播放统计核心服务
 *
 * 为什么收回核心：
 * - 艺人中心 / 歌曲详情 / 播放统计面板 / 智能播放列表 / 日记成长迁移 共 6 处核心模块依赖统计数据；
 *   此前数据由「可停用的 StatsPlugin」产生，用户一旦停用插件，这些模块会静默降级为 0/空。
 * - 现在统计由本服务负责计数与持久化，随应用生命周期存在，不依赖任何插件开关；
 *   `StatsPlugin` 只保留展示 / 扩展 API（薄壳委托），因此统计不再断链。
 *
 * 存储兼容：
 * - 沿用 `plugin:stats.stats` 键与既有 JSON 结构（totalPlays / totalTime / songs / artists /
 *   mostPlayed / lastPlayed），老用户数据无需迁移；
 * - 数据治理的清理 / 快照回滚直接读写同一键，故本服务提供 `reloadPlayStatsFromStorage()`，
 *   供治理在外部改写后同步内存，避免"清理掉的记录又被内存写回"。
 */

import type { IAudioService } from './IAudioService'
import type { Song } from '@/types'
import { syncPluginStorageKey } from '@/utils/pluginStorageIndex'

/** 持久化键：沿用插件时代的键名，保证既有数据与治理规则继续生效 */
export const PLAY_STATS_STORAGE_KEY = 'plugin:stats.stats'
/** 单曲 / 艺人明细上限（超出按最早插入淘汰） */
export const PLAY_STATS_MAX_ITEMS = 50
/** 写盘节流：播放结束高频触发，500ms 内合并为一次写入 */
const SAVE_THROTTLE_MS = 500

export interface PlayStatSong {
  path: string
  title: string
  artist: string
  count: number
  lastPlayed: number
}

export interface PlayStatArtist {
  name: string
  count: number
}

export interface PlayStatsData {
  totalPlays: number
  totalTime: number
  songs: PlayStatSong[]
  artists: PlayStatArtist[]
  mostPlayed: { song: string; artist: string; count: number } | null
  lastPlayed: { song: string; artist: string; timestamp: number } | null
}

interface InternalState {
  totalPlays: number
  totalTime: number
  songs: Map<string, PlayStatSong>
  artists: Map<string, PlayStatArtist>
  mostPlayed: PlayStatsData['mostPlayed']
  lastPlayed: PlayStatsData['lastPlayed']
}

function emptyState(): InternalState {
  return {
    totalPlays: 0,
    totalTime: 0,
    songs: new Map(),
    artists: new Map(),
    mostPlayed: null,
    lastPlayed: null,
  }
}

let state: InternalState = emptyState()
let loaded = false
let saveTimer: ReturnType<typeof setTimeout> | null = null
let detach: (() => void) | null = null
const listeners = new Set<() => void>()
/** 版本号：每次状态变化递增，供 UI 以 useSyncExternalStore 订阅（避免每次返回新对象快照） */
let version = 0

function notify(): void {
  version++
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch {
      // 订阅方（UI）异常不影响统计写入
    }
  }
}

/** 从 localStorage 载入（容错：结构异常时保留空状态） */
function loadFromStorage(): void {
  try {
    const raw = localStorage.getItem(PLAY_STATS_STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as Partial<PlayStatsData> | null
    if (!parsed || typeof parsed !== 'object') return
    state = emptyState()
    state.totalPlays = typeof parsed.totalPlays === 'number' ? parsed.totalPlays : 0
    state.totalTime = typeof parsed.totalTime === 'number' ? parsed.totalTime : 0
    state.mostPlayed = parsed.mostPlayed ?? null
    state.lastPlayed = parsed.lastPlayed ?? null
    for (const entry of Array.isArray(parsed.songs) ? parsed.songs : []) {
      if (entry && typeof entry.path === 'string') state.songs.set(entry.path, entry)
    }
    for (const entry of Array.isArray(parsed.artists) ? parsed.artists : []) {
      if (entry && typeof entry.name === 'string') state.artists.set(entry.name, entry)
    }
  } catch {
    // 损坏数据：保持空状态，下次写入覆盖
  }
}

function serialize(): PlayStatsData {
  return {
    totalPlays: state.totalPlays,
    totalTime: state.totalTime,
    songs: [...state.songs.values()].map((s) => ({ ...s })),
    artists: [...state.artists.values()].map((a) => ({ ...a })),
    mostPlayed: state.mostPlayed ? { ...state.mostPlayed } : null,
    lastPlayed: state.lastPlayed ? { ...state.lastPlayed } : null,
  }
}

function writeToStorage(): void {
  try {
    localStorage.setItem(PLAY_STATS_STORAGE_KEY, JSON.stringify(serialize()))
    // 绕过 PluginStorage 直接写 plugin:* 键：登记到前缀索引，保证 keys() / 插件数据导出可见
    syncPluginStorageKey(PLAY_STATS_STORAGE_KEY)
  } catch {
    // 配额不足 / 隐私模式：统计降级为内存态，不影响播放
  }
}

function save(): void {
  if (saveTimer !== null) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    writeToStorage()
  }, SAVE_THROTTLE_MS)
}

function flush(): void {
  if (saveTimer !== null) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  writeToStorage()
}

function ensureLoaded(): void {
  if (loaded) return
  loaded = true
  loadFromStorage()
}

/** 截断明细：Map 保持插入序（最旧在前），超出上限时从头部淘汰 */
function truncate(map: Map<string, PlayStatSong | PlayStatArtist>): void {
  if (map.size <= PLAY_STATS_MAX_ITEMS) return
  const excess = map.size - PLAY_STATS_MAX_ITEMS
  let removed = 0
  for (const key of map.keys()) {
    if (removed >= excess) break
    map.delete(key)
    removed++
  }
}

function onSongPlay(service: IAudioService): void {
  const song = service.currentSong
  if (!song) return
  state.lastPlayed = { song: song.title, artist: song.artist, timestamp: Date.now() }
  save()
  notify()
}

/**
 * 播放结束累计。
 * 使用回调携带的「刚结束」歌曲，而非读当前快照：onEnded 分发后播放器会切到下一首。
 */
function onSongEnded(song: Song): void {
  if (!song) return
  const duration = song.duration || 0
  // duration=0 说明 probe 未完成，跳过累计，避免污染总时长
  if (duration > 0) {
    state.totalPlays++
    state.totalTime += duration
  }

  const existing = state.songs.get(song.path)
  if (existing) {
    existing.count++
    existing.lastPlayed = Date.now()
  } else {
    state.songs.set(song.path, {
      path: song.path,
      title: song.title,
      artist: song.artist,
      count: 1,
      lastPlayed: Date.now(),
    })
  }

  const artist = state.artists.get(song.artist)
  if (artist) artist.count++
  else state.artists.set(song.artist, { name: song.artist, count: 1 })

  truncate(state.songs)
  truncate(state.artists)

  if (state.songs.size > 0) {
    let top: PlayStatSong | null = null
    for (const item of state.songs.values()) {
      if (!top || item.count > top.count) top = item
    }
    if (top) state.mostPlayed = { song: top.title, artist: top.artist, count: top.count }
  }

  save()
  notify()
}

/**
 * 绑定播放核心并载入持久化数据（幂等）。
 * 返回解除绑定的函数：仅在应用销毁时调用；重复调用不会重复注册监听。
 */
export function initPlayStats(service: IAudioService): () => void {
  ensureLoaded()
  if (detach) return detach

  const offPlay = service.onPlay(() => onSongPlay(service))
  const offEnded = service.onEnded((song) => onSongEnded(song))
  detach = () => {
    offPlay()
    offEnded()
    flush()
    detach = null
  }
  return detach
}

/** 读取完整统计（深拷贝，调用方修改不污染内部状态） */
export function getPlayStats(): PlayStatsData {
  ensureLoaded()
  return serialize()
}

export function getTopPlayedSongs(n = 10): PlayStatSong[] {
  ensureLoaded()
  return [...state.songs.values()].sort((a, b) => b.count - a.count).slice(0, n).map((s) => ({ ...s }))
}

export function getTopPlayedArtists(n = 10): PlayStatArtist[] {
  ensureLoaded()
  return [...state.artists.values()].sort((a, b) => b.count - a.count).slice(0, n).map((a) => ({ ...a }))
}

/** 累计时长格式化：小时 + 分钟 */
export function formatPlayTime(totalSeconds = state.totalTime): string {
  const hours = Math.floor(totalSeconds / 3600)
  const mins = Math.floor((totalSeconds % 3600) / 60)
  return hours > 0 ? `${hours}小时${mins}分钟` : `${mins}分钟`
}

export function getFormattedPlayTime(): string {
  ensureLoaded()
  return formatPlayTime(state.totalTime)
}

export function resetPlayStats(): void {
  state = emptyState()
  flush()
  notify()
}

/** 外部（数据治理清理 / 快照回滚）改写持久化后重新载入，避免内存旧值覆盖 */
export function reloadPlayStatsFromStorage(): void {
  loaded = false
  ensureLoaded()
  notify()
}

/** 订阅统计变化（播放 / 结束 / 重置 / 外部重载），返回退订函数 */
export function subscribePlayStats(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** 当前统计版本号（配合 React useSyncExternalStore 触发重渲染） */
export function getPlayStatsVersion(): number {
  return version
}

/** 仅供测试：清空内存状态与订阅 */
export function __resetPlayStatsForTest(): void {
  if (saveTimer !== null) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  detach = null
  state = emptyState()
  loaded = false
  listeners.clear()
  version++
}
