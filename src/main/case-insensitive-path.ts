/**
 * 大小写不敏感路径解析（跨平台 existence 探测共用）
 *
 * 背景：Windows/macOS 默认文件系统大小写不敏感，Linux 大小写敏感。
 * 封面候选（cover.jpg / Cover.JPG）、歌词候选（Song.lrc / Song.LRC）、
 * CUE 的 FILE 引用常与磁盘实际大小写不一致；若直接 `stat(推断路径)`，
 * 在 Linux 上会误判为缺失。
 *
 * 这里按目录实际条目做大小写不敏感匹配，始终返回磁盘上的真实路径，
 * 让后续读取（local-media 协议、歌词文本读取）也能拿到可用路径。
 * 目录条目按「目录路径 + 目录 mtimeMs」缓存，避免批量 stat 时重复 readdir；
 * 目录发生增删/改名会更新 mtime，缓存自动失效。
 */

import { readdirSync, statSync } from 'fs'
import { basename, dirname, join } from 'path'

export interface CaseInsensitiveDeps {
  /** 获取目录 mtime（用于缓存失效），失败返回 null */
  statDir?: (dir: string) => { mtimeMs: number } | null
  /** 列出目录条目名 */
  readdir?: (dir: string) => string[]
}

interface DirCacheEntry {
  mtimeMs: number
  entries: string[]
}

const MAX_CACHED_DIRS = 256
const dirCache = new Map<string, DirCacheEntry>()

/** 清空目录条目缓存（测试 / 目录监听重置用） */
export function clearCaseInsensitiveDirCache(): void {
  dirCache.clear()
}

function cacheKey(dir: string): string {
  return process.platform === 'win32' ? dir.toLowerCase() : dir
}

function defaultStatDir(dir: string): { mtimeMs: number } | null {
  try {
    return statSync(dir)
  } catch {
    return null
  }
}

function defaultReaddir(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

/**
 * 按目录条目大小写不敏感匹配 fullPath，返回磁盘上的真实路径。
 * 精确大小写命中时直接返回 fullPath（无需 readdir）；无匹配返回 null。
 * 只做路径匹配，调用方仍需对返回值 stat 以确认存在。
 */
export function findActualCasePath(fullPath: string, deps: CaseInsensitiveDeps = {}): string | null {
  const statDir = deps.statDir ?? defaultStatDir
  const readdir = deps.readdir ?? defaultReaddir
  const dir = dirname(fullPath)
  const base = basename(fullPath)
  const key = cacheKey(dir)
  const dirStat = statDir(dir)
  if (!dirStat) return null

  const cached = dirCache.get(key)
  let entries: string[]
  if (cached && cached.mtimeMs === dirStat.mtimeMs) {
    entries = cached.entries
  } else {
    entries = readdir(dir)
    if (dirCache.has(key)) dirCache.delete(key)
    dirCache.set(key, { mtimeMs: dirStat.mtimeMs, entries })
    while (dirCache.size > MAX_CACHED_DIRS) {
      const oldest = dirCache.keys().next().value
      if (oldest === undefined) break
      dirCache.delete(oldest)
    }
  }

  if (entries.includes(base)) return fullPath
  const lower = base.toLowerCase()
  const match = entries.find((e) => e.toLowerCase() === lower)
  return match ? join(dir, match) : null
}
