/**
 * StatsPlugin - 播放统计插件（v2.0）
 */

import { BasePlugin } from './PluginBase'
import type { Song } from '@/types'

interface StatsData {
  totalPlays: number
  totalTime: number
  songs: Array<{ path: string; title: string; artist: string; count: number; lastPlayed: number }>
  artists: Array<{ name: string; count: number }>
  mostPlayed: { song: string; artist: string; count: number } | null
  lastPlayed: { song: string; artist: string; timestamp: number } | null
}

type SongStat = { path: string; title: string; artist: string; count: number; lastPlayed: number }
type ArtistStat = { name: string; count: number }

export class StatsPlugin extends BasePlugin {
  private stats: Omit<StatsData, 'songs' | 'artists'> & {
    songs: Map<string, SongStat>
    artists: Map<string, ArtistStat>
  } = {
    totalPlays: 0,
    totalTime: 0,
    songs: new Map(),
    artists: new Map(),
    mostPlayed: null,
    lastPlayed: null,
  }
  private maxHistory = 50
  /** 已注册的音频事件退订函数：插件被禁用时不释放会累积，导致统计重复计数 */
  private _unsubscribes: Array<() => void> = []

  // B2：_save 节流（500ms），避免高频播放结束触发频繁 localStorage 写入
  private _saveTimer: number | null = null
  private static SAVE_THROTTLE_MS = 500

  constructor() {
    super({
      id: 'stats',
      name: '播放统计',
      version: '2.0.0',
      description: '统计播放次数、时长，生成聆听报告',
      author: 'Music Player Team',
      icon: '📊',
      permissions: ['read:audio'],
      capabilities: ['main.view'],
      configSchema: {
        maxHistoryItems: { type: 'number', default: 50, label: '历史记录最大条数' },
      },
    })
  }

  async onLoad(): Promise<void> {
    const saved = this.sandbox.storage.get<StatsData>('stats')
    if (saved) {
      this.stats.totalPlays = saved.totalPlays
      this.stats.totalTime = saved.totalTime
      this.stats.mostPlayed = saved.mostPlayed
      this.stats.lastPlayed = saved.lastPlayed
      // B1：Array → Map
      this.stats.songs = new Map(saved.songs.map((s) => [s.path, s]))
      this.stats.artists = new Map(saved.artists.map((a) => [a.name, a]))
    }
    this.maxHistory = this.getConfig<number>('maxHistoryItems', 50)
  }

  async onEnable(): Promise<void> {
    if (this._app?.audioService) {
      this._unsubscribes.push(this._app.audioService.onPlay(() => this._onSongPlay()))
      this._unsubscribes.push(this._app.audioService.onEnded((endedSong) => this._onSongEnded(endedSong)))
    }
  }

  async onDisable(): Promise<void> {
    // 先退订再落盘：AudioService 现在支持多订阅者，不退订的话再次启用会重复注册
    for (const unsubscribe of this._unsubscribes) unsubscribe()
    this._unsubscribes = []
    this._flushSave()
  }

  async onUninstall(): Promise<void> {
    await this.onDisable()
    this.sandbox.storage.clear()
  }

  private _onSongPlay(): void {
    const song = this._app?.audioService?.currentSong as Song | null
    if (!song) return
    this.stats.lastPlayed = { song: song.title, artist: song.artist, timestamp: Date.now() }
    this._save()
  }

  /**
   * 歌曲播放结束回调。
   * @param endedSong 「刚结束」的歌曲（由 AudioService 携带参数传入）。
   *   不使用 this._app.audioService.currentSong：store.onEnded 分发后会同步切到下一首，
   *   再读 currentSong 会拿到下一首导致统计错位（S1）。
   */
  private _onSongEnded(endedSong: Song): void {
    const song = endedSong
    if (!song) return

    // M7：duration=0 表示 probe 未完成，跳过 totalPlays/totalTime 累加，
    // 避免未 probe 的歌被当作"0 秒歌"污染统计（totalPlays 虚高、totalTime 偏低）。
    const duration = song.duration || 0
    if (duration > 0) {
      this.stats.totalPlays++
      this.stats.totalTime += duration
    }

    // B1：Map 更新歌曲计数（O(1) 替代 Array.find O(n)）
    const existingSong = this.stats.songs.get(song.path)
    if (existingSong) {
      existingSong.count++
      existingSong.lastPlayed = Date.now()
    } else {
      this.stats.songs.set(song.path, {
        path: song.path,
        title: song.title,
        artist: song.artist,
        count: 1,
        lastPlayed: Date.now(),
      })
    }

    // B1：Map 更新艺术家计数（O(1) 替代 Array.find O(n)）
    const existingArtist = this.stats.artists.get(song.artist)
    if (existingArtist) {
      existingArtist.count++
    } else {
      this.stats.artists.set(song.artist, { name: song.artist, count: 1 })
    }

    // 截断：保留最新的 maxHistory 条（Map 遍历序即插入序，slice 前 maxHistory 保留最早）
    // 注意：Map 保留插入序（最早插入在前），与 Array.unshift 的"最新在前"语义相反。
    // 为兼容公开 API 的"最新在前"语义，截断时删除最旧的（超出 maxHistory 的尾部）。
    if (this.stats.songs.size > this.maxHistory) {
      for (const key of this.stats.songs.keys()) {
        if (this.stats.songs.size <= this.maxHistory) break
        this.stats.songs.delete(key)
      }
    }
    if (this.stats.artists.size > this.maxHistory) {
      for (const key of this.stats.artists.keys()) {
        if (this.stats.artists.size <= this.maxHistory) break
        this.stats.artists.delete(key)
      }
    }

    // 最常播放：按播放次数最多取歌（H1 修复：原实现取 songs[0] 即"最近播放"）
    if (this.stats.songs.size > 0) {
      let top: SongStat | null = null
      for (const s of this.stats.songs.values()) {
        if (!top || s.count > top.count) top = s
      }
      if (top) {
        this.stats.mostPlayed = { song: top.title, artist: top.artist, count: top.count }
      }
    }

    this._save()
  }

  /** B2：节流落盘——500ms 内多次调用只触发一次实际写入 */
  private _save(): void {
    if (this._saveTimer !== null) return
    this._saveTimer = this.sandbox.timers.setTimeout(() => {
      this._saveTimer = null
      this._writeToStorage()
    }, StatsPlugin.SAVE_THROTTLE_MS)
  }

  /** B2：立即落盘（onDisable / onUninstall / resetStats 时调用） */
  private _flushSave(): void {
    if (this._saveTimer !== null) {
      this.sandbox.timers.clearTimeout(this._saveTimer)
      this._saveTimer = null
    }
    this._writeToStorage()
  }

  /** 实际写入 localStorage（Map → Array 序列化） */
  private _writeToStorage(): void {
    const data: StatsData = {
      totalPlays: this.stats.totalPlays,
      totalTime: this.stats.totalTime,
      songs: [...this.stats.songs.values()],
      artists: [...this.stats.artists.values()],
      mostPlayed: this.stats.mostPlayed,
      lastPlayed: this.stats.lastPlayed,
    }
    this.sandbox.storage.set('stats', data)
  }

  // Public API
  /** M8：返回深拷贝，调用方修改 songs/artists 等嵌套数组不会污染插件内部状态 */
  getStats(): StatsData {
    return {
      totalPlays: this.stats.totalPlays,
      totalTime: this.stats.totalTime,
      songs: [...this.stats.songs.values()].map((s) => ({ ...s })),
      artists: [...this.stats.artists.values()].map((a) => ({ ...a })),
      mostPlayed: this.stats.mostPlayed ? { ...this.stats.mostPlayed } : null,
      lastPlayed: this.stats.lastPlayed ? { ...this.stats.lastPlayed } : null,
    }
  }
  getFormattedTotalTime(): string {
    const hours = Math.floor(this.stats.totalTime / 3600)
    const mins = Math.floor((this.stats.totalTime % 3600) / 60)
    return hours > 0 ? `${hours}小时${mins}分钟` : `${mins}分钟`
  }
  getTopSongs(n = 10): StatsData['songs'] {
    // 按播放次数降序取前 n 条（"热门歌曲"语义）
    return [...this.stats.songs.values()].sort((a, b) => b.count - a.count).slice(0, n).map((s) => ({ ...s }))
  }
  getTopArtists(n = 10): StatsData['artists'] {
    return [...this.stats.artists.values()].slice(0, n).map((a) => ({ ...a }))
  }
  resetStats(): void {
    this.stats.totalPlays = 0
    this.stats.totalTime = 0
    this.stats.songs = new Map()
    this.stats.artists = new Map()
    this.stats.mostPlayed = null
    this.stats.lastPlayed = null
    this._flushSave()
  }
}
