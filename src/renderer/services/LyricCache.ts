/**
 * LyricCache - 歌词文件内容缓存（LRU）+ 失效通知
 *
 * 把原先内嵌在 LyricsView 里的模块级 LRU 抽成独立 service：
 * - 正在显示的歌词视图 与 全库歌词管理列表 共享同一份缓存，避免同一首歌
 *   在两个视图间来回切换时重复发起 IPC 读盘；
 * - 歌词被「编辑保存」后调用 invalidateLyricText(path)，让下一次读取重新
 *   走盘，保证编辑结果立即可见；
 * - loadLyricText 统一封装「缓存命中 → 命中直接用 / 未命中 → readLyricFile」。
 *
 * 旧版本把缓存与 LyricsView 耦合，全库列表无法复用；抽离后两视图共享。
 */

import { err } from '@/utils/helpers'

/** 单条歌词可达几十 KB，不设上限会在长会话中随播放曲目数持续堆积 */
const LYRIC_CACHE_LIMIT = 30

/** 歌词文本缓存（Map 迭代顺序 = 插入顺序，配合「先删后插」做接近 LRU 的淘汰） */
const lyricCache = new Map<string, string>()

/** 歌词内容更新订阅者（保存/关联后刷新） */
type LyricUpdateListener = () => void
const updateListeners = new Set<LyricUpdateListener>()

/** 写入缓存并把条目移到队尾（接近 LRU） */
function cacheLyric(path: string, text: string): void {
  lyricCache.delete(path)
  lyricCache.set(path, text)
  if (lyricCache.size > LYRIC_CACHE_LIMIT) {
    const oldest = lyricCache.keys().next().value
    if (oldest !== undefined) lyricCache.delete(oldest)
  }
}

/** 读缓存并刷新其使用顺序 */
export function getCachedLyric(path: string): string | undefined {
  const text = lyricCache.get(path)
  if (text !== undefined) cacheLyric(path, text)
  return text
}

/**
 * 使某条歌词缓存失效（编辑保存 / 手动关联后调用）。
 * 同时通知订阅者：正在显示该歌歌词的视图可据此重新拉取并刷新。
 */
export function invalidateLyricText(path: string | null | undefined): void {
  if (path !== undefined && path !== null && lyricCache.delete(path)) {
    // 有缓存条目被移除才需要通知，空转的 invalidate 不打扰订阅者
    for (const l of updateListeners) l()
  }
}

/**
 * 载入歌词文本：优先命中缓存，未命中才读盘并回填。
 * 读盘失败返回 null（与 readLyricFile 语义一致），不写入缓存。
 */
export async function loadLyricText(path: string): Promise<string | null> {
  const cached = getCachedLyric(path)
  if (cached !== undefined) return cached
  try {
    const text = await window.electronAPI.readLyricFile(path)
    if (!text) return null
    cacheLyric(path, text)
    return text
  } catch (e) {
    err('[LyricCache] loadLyricText failed:', e)
    return null
  }
}

/**
 * 订阅歌词更新（保存/关联后触发），返回取消订阅函数。
 * 用于让正在显示的歌词视图在外部保存后自动刷新。
 */
export function onLyricUpdated(listener: LyricUpdateListener): () => void {
  updateListeners.add(listener)
  return () => {
    updateListeners.delete(listener)
  }
}

/**
 * 清空全部歌词缓存（设置 → 数据维护「清除旧缓存」用）。
 * 与 invalidateLyricText 不同：无差别丢弃全部条目并通知订阅者，
 * 使歌词视图在下一次读取时重新走盘。LRU 本身会随 LRU 淘汰自动释放，
 * 此函数用于用户显式「清旧缓存」场景，使行为即时可感知。
 */
export function clearLyricCache(): number {
  const n = lyricCache.size
  lyricCache.clear()
  if (n > 0) {
    for (const l of updateListeners) l()
  }
  return n
}
