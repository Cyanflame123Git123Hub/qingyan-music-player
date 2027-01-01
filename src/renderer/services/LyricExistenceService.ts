/**
 * LyricExistenceService - 曲库级「歌词文件真实存在性」缓存
 *
 * L3：音乐库「有歌词 / 无歌词」筛选此前只看 song.lyricPath 字段（扫描时推断生成，
 * 文件被删 / 改名后仍残留），与歌词页按磁盘真实态探测的口径不一致。
 * 这里复用歌词页同款候选链（lyricCandidatesFor + statFiles 批量探测），
 * 以「候选路径 → 是否存在」路径级缓存为底，避免每次筛选 / 每批扫描入库都重探全库。
 *
 * 口径（与歌词页 LyricsLibraryList 一致）：
 * - has：任一候选（手动关联置顶，其后同名 / 变体 .lrc/.txt）在磁盘上存在
 * - missing：无候选存在，且全部候选均已完成探测
 * - unknown：无法推断候选（非受支持音频格式），或候选尚未探测完成 / stat 通道不可用
 */

import type { Song } from '@/types'
import { lyricCandidatesFor } from '@/utils/inferLyricPath'
import { isLyricFile } from '../../shared/lyric-formats'

export type LyricExistenceStatus = 'has' | 'missing' | 'unknown'

export interface LyricExistenceEntry {
  status: LyricExistenceStatus
  /** has 时为首个存在的候选路径 */
  path?: string
}

interface PathProbe {
  exists: boolean
  /** 大小写不敏感回退命中时的磁盘真实路径 */
  realPath?: string
}

export interface FileStatLike {
  exists?: boolean
  realPath?: string
}

export type StatFilesFn = (paths: string[]) => Promise<Map<string, FileStatLike>>

/** 候选路径 → 存在性（模块级缓存；文件监听 / 手动关联时按路径失效） */
const pathProbeCache = new Map<string, PathProbe>()

/** 清空全部路径探测缓存（测试 / 重置用） */
export function clearLyricExistenceCache(): void {
  pathProbeCache.clear()
}

/** 将路径归一化，便于前缀匹配（统一正斜杠，Windows 盘符小写） */
function normalizeKey(p: string): string {
  const n = p.replace(/\\/g, '/')
  return /^[a-zA-Z]:\//.test(n) ? n.toLowerCase() : n
}

/**
 * 失效缓存：文件监听收到变更 / 手动关联后调用。
 * - 无参：清空全部
 * - 传入路径：精确匹配或位于该目录（前缀）下的缓存条目失效，下次刷新重探
 */
export function invalidateLyricExistencePaths(paths?: string[]): void {
  if (!paths || paths.length === 0) {
    pathProbeCache.clear()
    return
  }
  const exact = new Set(paths.map(normalizeKey))
  const dirPrefixes = paths.map((p) => normalizeKey(p).replace(/\/+$/, '') + '/')
  for (const key of Array.from(pathProbeCache.keys())) {
    const nk = normalizeKey(key)
    if (exact.has(nk) || dirPrefixes.some((prefix) => nk.startsWith(prefix))) {
      pathProbeCache.delete(key)
    }
  }
}

/** 是否为歌词文件（M1：统一走共享歌词格式表） */
export function isLyricFilePath(p: string): boolean {
  return isLyricFile(p)
}

/**
 * 纯函数：按候选列表与路径探测缓存推导每首歌的歌词存在性。
 * 不发起 IPC，便于单测与缓存命中时零 I/O 重算。
 */
export function deriveLyricExistence(
  songs: Song[],
  cache: ReadonlyMap<string, PathProbe> = pathProbeCache,
): Map<string, LyricExistenceEntry> {
  const out = new Map<string, LyricExistenceEntry>()
  for (const song of songs) {
    const cands = lyricCandidatesFor(song.lyricPath, song.path)
    if (cands.length === 0) {
      out.set(song.id, { status: 'unknown' })
      continue
    }
    const hit = cands.find((p) => cache.get(p)?.exists === true)
    if (hit) {
      out.set(song.id, { status: 'has', path: cache.get(hit)?.realPath ?? hit })
      continue
    }
    const allProbed = cands.every((p) => cache.has(p))
    out.set(song.id, { status: allProbed ? 'missing' : 'unknown' })
  }
  return out
}

/**
 * 刷新一批歌曲的歌词存在性：只为缓存中缺失的候选发起一次批量 stat，
 * 已探测路径直接复用缓存（扫描入库增量 / 筛选切换不重探全库）。
 */
export async function refreshLyricExistence(
  songs: Song[],
  stat: StatFilesFn,
): Promise<Map<string, LyricExistenceEntry>> {
  const pending = new Set<string>()
  for (const song of songs) {
    for (const p of lyricCandidatesFor(song.lyricPath, song.path)) {
      if (!pathProbeCache.has(p)) pending.add(p)
    }
  }
  if (pending.size > 0) {
    try {
      const stats = await stat(Array.from(pending))
      for (const p of pending) {
        const entry = stats.get(p)
        // 未返回的路径也记入缓存（视为不存在），避免同一批反复请求不存在的路径
        pathProbeCache.set(p, {
          exists: entry?.exists === true,
          realPath: entry?.exists === true ? entry.realPath : undefined,
        })
      }
    } catch {
      // stat 通道不可用：不写缓存（保留 unknown），下次刷新重试
    }
  }
  return deriveLyricExistence(songs, pathProbeCache)
}
