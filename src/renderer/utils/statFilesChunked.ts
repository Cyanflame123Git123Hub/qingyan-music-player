/**
 * 分批批量 stat 工具（扫描 / 校验 / 清理共用）
 *
 * 主进程 fs:stat-files 单次处理上万路径会长时间占用其事件循环（UI 表现为未响应），
 * 按 STAT_CHUNK_SIZE 分批请求，并在每批之间提供进度与取消检查点。
 */

import type { FileStatEntry } from '@/types'

/** 单次 stat 请求上限 */
export const STAT_CHUNK_SIZE = 500

/**
 * 分批调用 window.electronAPI.statFiles 并合并结果。
 * 某一批失败时跳过（调用方按「无法判定」保守处理），不阻断其余批次。
 * @param shouldCancel 可选取消检查点：置位后不再发起后续批次，已取回结果保留
 */
export async function statFilesChunked(
  paths: string[],
  onProgress?: (done: number, total: number) => void,
  shouldCancel?: () => boolean,
): Promise<Map<string, FileStatEntry>> {
  const merged = new Map<string, FileStatEntry>()
  for (let i = 0; i < paths.length; i += STAT_CHUNK_SIZE) {
    if (shouldCancel?.()) break
    try {
      const part = await window.electronAPI.statFiles(paths.slice(i, i + STAT_CHUNK_SIZE))
      for (const [key, value] of part) merged.set(key, value)
    } catch {
      // stat 通道不可用：退化为纯路径增量，不阻断调用方
    }
    onProgress?.(Math.min(i + STAT_CHUNK_SIZE, paths.length), paths.length)
  }
  return merged
}
