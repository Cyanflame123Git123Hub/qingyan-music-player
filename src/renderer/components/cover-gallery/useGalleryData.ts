/**
 * useGalleryData - 封面图库管理数据 Hook
 *
 * 管理模块专属的数据生命周期：封面列表 / 关联索引的并行加载、派生条目
 * （GalleryItem：基名 + 匹配歌曲 + 反向引用）、单歌曲模式数据。
 * 阅览模块（CoverViewer）不使用本 Hook —— 它只消费纯 props 图片列表。
 */

import { useEffect, useMemo, useState } from 'react'
import { useLibraryStore } from '@/stores/libraryStore'
import { useUIStore } from '@/stores/uiStore'
import type { CoverAssociationEntry, CoverFileInfo, Song } from '@/types'
import { normalizeName, fetchGalleryData, fetchSongCovers, convergeSongCover } from './galleryService'

/** 网格条目：封面文件 + 关联推断结果 */
export interface GalleryItem extends CoverFileInfo {
  /** 文件名基名（去扩展名） */
  baseName: string
  /** 匹配到的歌曲：关联索引单引用（真值优先）> songId 直接匹配 > 基名同名归一化匹配 */
  matchedSong: Song | null
  /** 关联索引中引用该文件的歌曲 songId 列表（失效文件名已剔除） */
  refSongIds: string[]
}

/** 按歌曲聚合的一组封面（一首歌 → 它的多张关联封面，时间轴排序） */
export interface SongGroup {
  songId: string
  /** 关联歌曲（磁盘缺失时可能为 null，仅保留 songId） */
  song: Song | null
  /** 该歌曲全部关联封面（按修改时间升序 = 时间轴；主封面以 primary 标记） */
  covers: CoverFileInfo[]
  /** 默认主封面文件名（primary） */
  primary: string
}

export interface GalleryData {
  /** 图库网格条目（已应用搜索 + 未关联筛选） */
  items: GalleryItem[]
  /** 全量封面列表 */
  covers: CoverFileInfo[]
  /** 关联索引（songId → { order, primary }） */
  associations: Record<string, CoverAssociationEntry>
  loading: boolean
  refresh: () => Promise<void>
  /** 单歌曲模式关联封面（按展示顺序） */
  songCovers: CoverFileInfo[]
  songLoading: boolean
  /** 单歌曲模式数据加载（筛选变化与操作后刷新共用），并把 song.cover 收敛到当前主封面 */
  loadSongMode: (songId: string, isAlive?: () => boolean) => Promise<void>
  /** 按歌曲聚合的全部关联封面组（时间轴列表视图数据源：每首歌一组，组内封面按修改时间升序） */
  songGroups: SongGroup[]
}

export function useGalleryData(
  updateSong: (id: string, updates: Partial<Song>) => Promise<void>,
  filterUnlinked: boolean,
): GalleryData {
  const songsMap = useLibraryStore((s) => s.songs)
  const searchQuery = useUIStore((s) => s.searchQuery)
  const [covers, setCovers] = useState<CoverFileInfo[]>([])
  /** 关联索引（songId → { order, primary }），文件基名均为 covers 目录内文件名 */
  const [associations, setAssociations] = useState<Record<string, CoverAssociationEntry>>({})
  const [loading, setLoading] = useState(true)
  /** 单歌曲模式的关联封面（按展示顺序，主进程已剔除缺失文件） */
  const [songCovers, setSongCovers] = useState<CoverFileInfo[]>([])
  /** 单歌曲模式数据是否加载中 */
  const [songLoading, setSongLoading] = useState(false)

  const songs = useMemo(() => Array.from(songsMap.values()), [songsMap])

  /** 图库数据加载：并行拉取封面列表与关联索引 */
  const refresh = async () => {
    setLoading(true)
    try {
      const [list, assoc] = await fetchGalleryData()
      setCovers(list)
      setAssociations(assoc)
    } finally {
      setLoading(false)
    }
  }

  /** 单歌曲模式数据加载（筛选变化与操作后刷新共用），并把 song.cover 收敛到当前主封面 */
  const loadSongMode = async (songId: string, isAlive?: () => boolean) => {
    setSongLoading(true)
    try {
      const [list, assoc] = await fetchSongCovers(songId)
      if (isAlive && !isAlive()) return
      setAssociations(assoc)
      setSongCovers(list)
      await convergeSongCover(songId, assoc, list, updateSong)
    } finally {
      if (!isAlive || isAlive()) setSongLoading(false)
    }
  }

  useEffect(() => {
    // setTimeout 宏任务延迟：避免在 effect 体内同步 setState（react-hooks/set-state-in-effect）
    const id = setTimeout(() => {
      // 先加载曲库再拉取图库：legacy 种子（songId → 旧封面基名）构造依赖 songs
      void useLibraryStore.getState().loadLibrary().then(() => refresh())
    }, 0)
    return () => clearTimeout(id)
  }, [])

  // 自动关联推断：关联索引反向映射 / songId 直接匹配 / 基名与歌曲标题同名归一化匹配
  const items = useMemo<GalleryItem[]>(() => {
    const coverNames = new Set(covers.map((c) => c.name))
    // 关联映射：文件基名 → 引用歌曲 id 列表；order 中不在 covers 列表的文件名视为失效剔除
    const refsByFile = new Map<string, string[]>()
    for (const [songId, entry] of Object.entries(associations)) {
      for (const f of entry.order) {
        if (!coverNames.has(f)) continue
        const list = refsByFile.get(f)
        if (list) list.push(songId)
        else refsByFile.set(f, [songId])
      }
    }
    const byId = new Map(songs.map((s) => [s.id, s]))
    const normalizedTitles = new Map<string, Song>()
    for (const s of songs) normalizedTitles.set(normalizeName(s.title), s)
    const result = covers.map((c) => {
      const dot = c.name.lastIndexOf('.')
      const baseName = dot > 0 ? c.name.slice(0, dot) : c.name
      const refSongIds = refsByFile.get(c.name) ?? []
      // 匹配优先级：关联索引单引用（真值）> songId 直接匹配 > 基名同名归一化匹配
      const inferred = byId.get(baseName) ?? normalizedTitles.get(normalizeName(baseName)) ?? null
      const matchedSong = refSongIds.length === 1 ? (byId.get(refSongIds[0]) ?? inferred) : inferred
      return { ...c, baseName, matchedSong, refSongIds }
    })
    const q = searchQuery.trim().toLowerCase()
    const filtered = q ? result.filter((it) => it.baseName.toLowerCase().includes(q) || it.matchedSong?.title.toLowerCase().includes(q)) : result
    // 仅看未关联：无匹配歌曲且关联索引中无任何歌曲引用
    return filterUnlinked ? filtered.filter((it) => !it.matchedSong && it.refSongIds.length === 0) : filtered
  }, [covers, associations, songs, searchQuery, filterUnlinked])

  /** 按歌曲聚合：遍历关联索引，把每首歌的全部关联封面归为一组（时间轴列表视图的默认数据）。
   *  仅保留在 covers 列表中真实存在的文件（磁盘缺失剔除）；无有效封面的歌曲组不出现。 */
  const songGroups = useMemo<SongGroup[]>(() => {
    const coversByName = new Map(covers.map((c) => [c.name, c]))
    const byId = new Map(songs.map((s) => [s.id, s]))
    const groups = Object.entries(associations)
      .map(([songId, entry]) => {
        const songCovers = entry.order
          .map((f) => coversByName.get(f))
          .filter((c): c is CoverFileInfo => !!c)
          .sort((a, b) => a.mtime - b.mtime)
        return { songId, song: byId.get(songId) ?? null, covers: songCovers, primary: entry.primary }
      })
      .filter((g) => g.covers.length > 0)
    // 时间轴：按每组最早封面修改时间升序（最早关联的歌曲在上）；同时间按歌名兜底
    return groups.sort((a, b) => {
      const at = a.covers[0]?.mtime ?? 0
      const bt = b.covers[0]?.mtime ?? 0
      if (at !== bt) return at - bt
      return (a.song?.title ?? a.songId).localeCompare(b.song?.title ?? b.songId, 'zh')
    })
  }, [covers, associations, songs])

  return {
    items, covers, associations, loading, refresh,
    songCovers, songLoading, loadSongMode,
    songGroups,
  }
}
