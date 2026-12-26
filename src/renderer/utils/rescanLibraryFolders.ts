/**
 * 音乐文件夹重扫统一流程（L5 重扫入口收敛到设置页）
 *
 * 与旧重扫入口保持一致：无论是否有文件夹扫描失败，都在重扫后清理
 * 已确认失效（stat 明确 missing）的条目；失败目录的未知状态由 prune 保守保留。
 */

export interface RescanFailedFolder {
  folder: string
  reason: string
}

export interface RescanLibraryStore {
  rescanAllFolders: (folders: string[]) => Promise<{ failed: RescanFailedFolder[] }>
  setError: (error: null) => void
  pruneStaleSongs: () => Promise<unknown>
}

export async function rescanLibraryFolders(
  store: RescanLibraryStore,
  folders: string[],
): Promise<{ failed: RescanFailedFolder[] }> {
  const { failed } = await store.rescanAllFolders(folders)
  store.setError(null)
  await store.pruneStaleSongs()
  return { failed }
}
