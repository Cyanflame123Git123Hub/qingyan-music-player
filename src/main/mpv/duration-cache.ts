/**
 * mpv 时长探测缓存（主进程）
 *
 * 按「绝对路径 + mtime」缓存 mpv 探测到的时长，避免每次曲库补时长 / CUE 展开都
 * 重新为同一批文件启动短命 mpv 进程（单文件约 200ms+）。缓存持久化到
 * userData/mpv-duration-cache.json，应用重启后仍然生效。
 *
 * 失效策略：文件被修改 / 替换后 mtime 变化 → 缓存键失配自动重探；
 * stat 不到 mtime 的路径照常探测但不写缓存。
 * 容量上限：超过 maxEntries 丢弃最早写入的条目，防止无限增长。
 */

import { readFile, writeFile } from 'fs/promises'

export const DURATION_CACHE_VERSION = 1

/** 落盘结构（顶层带版本号，未来字段演进时按版本迁移/丢弃） */
interface DurationCacheFile {
  version: number
  entries: Record<string, number>
}

/** 依赖注入（单测替换文件系统） */
export interface MpvDurationCacheDeps {
  readFile?: (path: string) => Promise<string>
  writeFile?: (path: string, data: string) => Promise<void>
  /** 返回文件 mtime（毫秒）；读不到返回 null */
  statMtime?: (path: string) => Promise<number | null>
  /** 最大条目数（默认 8000；按 25 种格式 × 数万曲库规模估算，单文件 JSON 数 MB 内） */
  maxEntries?: number
}

/** 缓存键：绝对路径 + 按 ms 取整的 mtime（取整避免浮点尾部差异造成假失配） */
export function durationCacheKey(filePath: string, mtimeMs: number): string {
  return `${filePath}|${Math.round(mtimeMs)}`
}

export class MpvDurationCache {
  /** 插入序 Map：淘汰最早条目时按迭代顺序取头部 */
  private entries = new Map<string, number>()
  private loaded = false
  private loading: Promise<void> | null = null
  private readonly maxEntries: number
  private readonly readFileFn: (path: string) => Promise<string>
  private readonly writeFileFn: (path: string, data: string) => Promise<void>
  private readonly statMtimeFn: (path: string) => Promise<number | null>

  constructor(
    private readonly cachePath: string,
    deps: MpvDurationCacheDeps = {},
  ) {
    this.readFileFn = deps.readFile ?? ((p) => readFile(p, 'utf-8'))
    this.writeFileFn = deps.writeFile ?? ((p, data) => writeFile(p, data, 'utf-8'))
    this.statMtimeFn = deps.statMtime ?? (async (p) => {
      try {
        const { stat } = await import('fs/promises')
        const st = await stat(p)
        return st.isFile() ? st.mtimeMs : null
      } catch {
        return null
      }
    })
    this.maxEntries = Math.max(100, deps.maxEntries ?? 8000)
  }

  /** 确保已从磁盘加载；损坏 / 缺失文件静默回落空缓存，并发调用共享同一次加载 */
  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return
    if (!this.loading) {
      this.loading = (async () => {
        try {
          const raw = await this.readFileFn(this.cachePath)
          const parsed = JSON.parse(raw) as DurationCacheFile
          if (parsed && parsed.version === DURATION_CACHE_VERSION && parsed.entries) {
            for (const [key, value] of Object.entries(parsed.entries)) {
              if (Number.isFinite(value) && value > 0) this.entries.set(key, value)
            }
          }
        } catch {
          // 首次运行（文件不存在）或 JSON 损坏：空缓存起步
        }
        this.loaded = true
      })()
    }
    await this.loading
  }

  /**
   * 批量查询。返回：
   * - hits：缓存命中（path → 时长秒）
   * - misses：未命中列表，附带各自 mtime（stat 失败为 null，探测后不写缓存）
   */
  async lookup(paths: string[]): Promise<{
    hits: Record<string, number>
    misses: Array<{ path: string; mtimeMs: number | null }>
  }> {
    await this.ensureLoaded()
    const hits: Record<string, number> = {}
    const misses: Array<{ path: string; mtimeMs: number | null }> = []
    const seen = new Set<string>()
    for (const path of paths) {
      if (!path || seen.has(path)) continue
      seen.add(path)
      const mtimeMs = await this.statMtimeFn(path)
      if (mtimeMs === null) {
        misses.push({ path, mtimeMs: null })
        continue
      }
      const cached = this.entries.get(durationCacheKey(path, mtimeMs))
      if (typeof cached === 'number') {
        hits[path] = cached
      } else {
        misses.push({ path, mtimeMs })
      }
    }
    return { hits, misses }
  }

  /** 记录探测结果；mtime 未知或时长非法时不缓存。超出容量时淘汰最早条目 */
  store(filePath: string, mtimeMs: number | null, duration: number): void {
    if (mtimeMs === null || !Number.isFinite(duration) || duration <= 0) return
    while (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next()
      if (oldest.done) break
      this.entries.delete(oldest.value)
    }
    this.entries.set(durationCacheKey(filePath, mtimeMs), duration)
  }

  /** 持久化到磁盘；写失败静默忽略（缓存只是优化，不能阻塞探测主链路） */
  async flush(): Promise<void> {
    try {
      const payload: DurationCacheFile = {
        version: DURATION_CACHE_VERSION,
        entries: Object.fromEntries(this.entries),
      }
      await this.writeFileFn(this.cachePath, JSON.stringify(payload))
    } catch {
      // 目录不存在 / 磁盘只读等：放弃本次持久化，内存缓存仍然有效
    }
  }

  /** 诊断 / 测试用：当前缓存条目数 */
  size(): number {
    return this.entries.size
  }
}
