/**
 * 从批量 stat 结果中取首个命中项的磁盘真实路径。
 *
 * 主进程 fs:stat-files 对大小写不敏感命中的候选会返回 `realPath`（磁盘真实大小写）。
 * 封面 / 歌词 / 音频候选链统一经此函数解析，保证 Linux 等大小写敏感环境下
 * 后续读取（local-media 协议、歌词文本读取、入库路径）使用真实存在的文件路径。
 */

export interface StatResultLike {
  exists?: boolean
  realPath?: string
}

export function firstExistingRealPath(
  candidates: readonly string[],
  stats: ReadonlyMap<string, StatResultLike>,
): string | undefined {
  for (const p of candidates) {
    const entry = stats.get(p)
    if (entry?.exists === true) return entry.realPath ?? p
  }
  return undefined
}
