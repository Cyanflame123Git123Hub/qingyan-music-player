/**
 * galleryDelta - 封面图库删除后的本地差量更新（纯函数）
 *
 * 删除单张封面后不再整表重新拉取 listCovers / getCoverAssociations，
 * 直接在当前缓存上做一帧内差量收敛，避免网格重排抖动与重复 IPC。
 */

import type { CoverAssociationEntry, CoverFileInfo } from '@/types'

export interface CoverDeleteDelta {
  covers: CoverFileInfo[]
  associations: Record<string, CoverAssociationEntry>
  /** 原先把该封面作为主封面的歌曲 ID（供 song.cover 收敛） */
  affectedSongIds: string[]
}

/** 差量移除一个封面文件及其在所有歌曲关联中的引用 */
export function applyCoverDeletedLocally(
  covers: CoverFileInfo[],
  associations: Record<string, CoverAssociationEntry>,
  deletedPath: string,
): CoverDeleteDelta {
  const deletedName = deletedPath.split(/[\\/]/).pop() ?? ''
  const nextCovers = covers.filter((c) => c.path !== deletedPath)
  const nextAssociations: Record<string, CoverAssociationEntry> = {}
  const affectedSongIds: string[] = []

  for (const [songId, entry] of Object.entries(associations)) {
    const order = entry.order.filter((name) => name !== deletedName)
    if (entry.primary === deletedName) affectedSongIds.push(songId)
    const primary = order.includes(entry.primary) ? entry.primary : order[0] ?? ''
    nextAssociations[songId] = { ...entry, order, primary }
  }
  return { covers: nextCovers, associations: nextAssociations, affectedSongIds }
}

/** 合并同一批删除的差量结果（连续删除时一次收敛） */
export function mergeCoverDeleteDeltas(
  baseCovers: CoverFileInfo[],
  baseAssociations: Record<string, CoverAssociationEntry>,
  deletedPaths: string[],
): CoverDeleteDelta {
  let delta: CoverDeleteDelta = {
    covers: baseCovers,
    associations: baseAssociations,
    affectedSongIds: [],
  }
  const affected = new Set<string>()
  for (const path of deletedPaths) {
    delta = applyCoverDeletedLocally(delta.covers, delta.associations, path)
    for (const id of delta.affectedSongIds) affected.add(id)
  }
  return { ...delta, affectedSongIds: Array.from(affected) }
}
