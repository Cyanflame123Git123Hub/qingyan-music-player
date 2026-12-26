/**
 * galleryService - 封面图库统一数据接口层
 *
 * 管理模块（ManageGalleryPanel）与阅览模块（CoverViewer）解耦的边界：
 * - 管理模块的全部 electronAPI / store 交互收敛于此，UI 组件不直接触达 IPC
 * - 阅览模块完全纯props（ViewerImage[] + 回调），零 IPC / store 依赖，可独立嵌入
 *   任意业务场景（图库页、歌曲详情、播放器等）
 *
 * 修改时间排序与主进程一致（mtime 降序）；阅览模块的时间轴模式自行按 mtime 升序分组。
 */

import { useLibraryStore } from '@/stores/libraryStore'
import { useAudioStore } from '@/stores/audioStore'
import type { CoverAssociationEntry, CoverFileInfo, Song } from '@/types'

/** 文件名基名归一化（同名自动关联）：小写、去空白与常见分隔符 */
export function normalizeName(s: string): string {
  return s.toLowerCase().replace(/[\s\-_.（）()【】[\]]+/g, '')
}

/** 远程封面 URL（http/blob/data/local-media）不属于本地 covers 索引管理范畴 */
const REMOTE_URL_RE = /^(https?|blob|data|local-media):/i

/** 从 song.cover 提取 covers 目录内文件基名（含扩展名）；远程 URL / 空值返回空串 */
export function localCoverBaseName(cover: string | undefined): string {
  if (!cover || REMOTE_URL_RE.test(cover)) return ''
  return cover.split(/[\\/]/).pop() ?? ''
}

/** 更新歌曲并同步当前播放中的 currentSong.cover（动态背景即刻换肤） */
export async function updateSongCover(
  songId: string,
  cover: string | undefined,
  updateSong: (id: string, updates: Partial<Song>) => Promise<void>,
): Promise<void> {
  await updateSong(songId, { cover, updatedAt: Date.now() })
  const audio = useAudioStore.getState()
  if (audio.currentSong?.id === songId) {
    useAudioStore.setState({ currentSong: { ...audio.currentSong, cover } })
  }
}

/**
 * 把 song.cover 收敛为关联索引中的当前主封面绝对路径（关联清空时置 undefined）。
 * 远程封面且无本地关联时不参与收敛（不属于 covers 索引管理范畴）。
 */
export async function convergeSongCover(
  songId: string,
  assoc: Record<string, CoverAssociationEntry>,
  songCovers: CoverFileInfo[],
  updateSong: (id: string, updates: Partial<Song>) => Promise<void>,
): Promise<void> {
  const song = useLibraryStore.getState().songs.get(songId)
  if (!song) return
  const primaryName = assoc[songId]?.primary
  const primaryItem = primaryName ? songCovers.find((c) => c.name === primaryName) : undefined
  const nextCover = primaryItem?.path
  // 无主封面且当前封面不是本地 covers 路径（远程 URL 或空）时不参与收敛
  const isLocalCover = song.cover ? !REMOTE_URL_RE.test(song.cover) : false
  if (!primaryItem && !isLocalCover) return
  if (song.cover === nextCover) return
  await updateSongCover(songId, nextCover, updateSong)
}

/**
 * 删除封面文件后：主进程已级联清理关联，把原先引用该文件的歌曲收敛到
 * 各自剩余的主封面（无剩余则清空；含当前播放歌曲同步）。
 */
export async function convergeOwnersAfterDelete(
  deletedPath: string,
  updateSong: (id: string, updates: Partial<Song>) => Promise<void>,
  localDelta?: { associations: Record<string, CoverAssociationEntry>; covers: CoverFileInfo[] },
): Promise<void> {
  const owners = Array.from(useLibraryStore.getState().songs.values()).filter(
    (s) => s.cover === deletedPath,
  )
  if (owners.length === 0) return
  // 有本地差量结果时直接复用，避免删除后额外两次全量 IPC 引发重拉抖动
  const [assoc, freshCovers] = localDelta
    ? [localDelta.associations, localDelta.covers]
    : await Promise.all([
        window.electronAPI.getCoverAssociations().catch(() => ({}) as Record<string, CoverAssociationEntry>),
        window.electronAPI.listCovers().catch(() => [] as CoverFileInfo[]),
      ])
  for (const owner of owners) {
    const primaryName = assoc[owner.id]?.primary
    const nextCover = primaryName ? freshCovers.find((c) => c.name === primaryName)?.path : undefined
    if (owner.cover === nextCover) continue
    await updateSongCover(owner.id, nextCover, updateSong)
  }
}

/** 单歌曲模式数据拉取（列表 + 关联索引并行） */
export function fetchSongCovers(
  songId: string,
): Promise<[CoverFileInfo[], Record<string, CoverAssociationEntry>]> {
  return Promise.all([
    window.electronAPI.listCoversBySong(songId),
    window.electronAPI.getCoverAssociations(),
  ]) as Promise<[CoverFileInfo[], Record<string, CoverAssociationEntry>]>
}

/** 图库数据拉取（legacy 种子合并），返回 [封面列表, 关联索引] */
export async function fetchGalleryData(): Promise<[CoverFileInfo[], Record<string, CoverAssociationEntry>]> {
  // legacy 种子：song.cover 指向 covers 内文件（取 basename 比对）→ songId → 基名。
  // 主进程按 covers 目录实际文件存在性过滤后合并（失效基名自然被拒）。
  const legacy: Record<string, string> = {}
  for (const s of useLibraryStore.getState().songs.values()) {
    const base = localCoverBaseName(s.cover)
    if (base) legacy[s.id] = base
  }
  const [list, assoc] = await Promise.all([
    window.electronAPI.listCovers(),
    window.electronAPI.getCoverAssociations(legacy),
  ])
  return [list, assoc]
}

/** 管理模块可触达的接口集合（阅览模块不使用其中任何一项） */
export const galleryApi = {
  uploadToGallery: (p: string) => window.electronAPI.uploadCoverToGallery(p),
  renameCover: (path: string, next: string) => window.electronAPI.renameCover('gallery', path, next),
  deleteCover: (path: string) => window.electronAPI.deleteCover(path),
  associateCover: (path: string, songId: string) => window.electronAPI.associateCover(path, songId),
  /** 图库 → 歌曲：关联已有封面文件（共享引用，不复制；与歌曲编辑「从图库选择」同一链路） */
  linkCoversToSong: (songId: string, files: string[]) => window.electronAPI.linkCoversToSong(songId, files),
  setPrimary: (songId: string, file: string) => window.electronAPI.setPrimaryCover(songId, file),
  reorder: (songId: string, names: string[]) => window.electronAPI.reorderSongCovers(songId, names),
  removeFromSong: (songId: string, file: string) => window.electronAPI.removeCoverFromSong(songId, file),
  addCoversToSong: (songId: string, paths: string[]) => window.electronAPI.addCoversToSong(songId, paths),
  openImageFiles: () => window.electronAPI.openFiles(undefined, {
    '图片': ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif'],
  }),
} as const
