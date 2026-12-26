/**
 * useGalleryData - 封面图库管理数据 Hook
 *
 * 管理模块专属的数据生命周期：封面列表 / 关联索引的并行加载、派生条目
 * （GalleryItem：基名 + 匹配歌曲 + 反向引用）、单歌曲模式数据。
 * 阅览模块（CoverViewer）不使用本 Hook —— 它只消费纯 props 图片列表。
 *
 * 性能优化（修复打开卡顿）：
 * - 模块级 stale-while-revalidate 缓存：首次打开异步加载并显示占位；
 *   后续打开先同步渲染缓存数据（loading=false，零首帧卡顿），后台刷新合并新数据。
 * - 打开时不再强制 loadLibrary()：legacy 种子合并只影响关联索引，缓存已覆盖；
 *   后台 refresh 仍走 loadLibrary 保证种子新鲜（不阻塞首帧）。
 * - 后台刷新使用 isAlive 守卫，避免组件卸载/切视图后 setState。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { useLibraryStore } from '@/stores/libraryStore'
import type { CoverAssociationEntry, CoverFileInfo, Song } from '@/types'
import { normalizeName, fetchGalleryData, fetchSongCovers, convergeSongCover } from './galleryService'
import { applyCoverDeletedLocally } from '@/utils/galleryDelta'

/** 关联状态筛选：全部 / 未关联 / 已关联（首页默认已关联） */
export type GalleryLinkFilter = 'all' | 'unlinked' | 'linked'

/** 网格条目：封面文件 + 关联推断结果 */
export interface GalleryItem extends CoverFileInfo {
  /** 文件名基名（去扩展名） */
  baseName: string
  /** 匹配到的歌曲：关联索引单引用（真值优先）> songId 直接匹配 > 基名同名归一化匹配 */
  matchedSong: Song | null
  /** 关联索引中引用该文件的歌曲 songId 列表（失效文件名已剔除） */
  refSongIds: string[]
  /** 关联状态：linked（索引真值）/ inferred（仅同名推断，待确认）/ unlinked（无关联） */
  linkState: 'linked' | 'inferred' | 'unlinked'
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
  /** 图库网格条目（已应用搜索 + 关联状态筛选） */
  items: GalleryItem[]
  /** 全量封面列表 */
  covers: CoverFileInfo[]
  /** 关联索引（songId → { order, primary }） */
  associations: Record<string, CoverAssociationEntry>
  loading: boolean
  refresh: () => Promise<void>
  /** 删除封面后的本地差量更新（同步更新缓存，不触发整表 IPC 重拉） */
  applyLocalDelete: (deletedPath: string) => ReturnType<typeof applyCoverDeletedLocally>
  /** 单歌曲模式关联封面（按展示顺序） */
  songCovers: CoverFileInfo[]
  songLoading: boolean
  /** 单歌曲模式数据加载（筛选变化与操作后刷新共用），并把 song.cover 收敛到当前主封面 */
  loadSongMode: (songId: string, isAlive?: () => boolean) => Promise<void>
  /** 按歌曲聚合的全部关联封面组（时间轴列表视图数据源：每首歌一组，组内封面按修改时间升序） */
  songGroups: SongGroup[]
  /** 各关联状态总数（不受搜索词影响，供三态筛选按钮显示计数） */
  linkCounts: { all: number; linked: number; unlinked: number }
}

/** 模块级缓存：跨组件挂载/卸载保留，打开页面即同步命中 */
let cachedCovers: CoverFileInfo[] = []
let cachedAssociations: Record<string, CoverAssociationEntry> = {}
/** 刷新合并调度：连续操作在 200ms 内只触发一次全量 IPC，避免抖动 */
let pendingRefreshTimer: ReturnType<typeof setTimeout> | null = null
let pendingRefreshResolvers: Array<() => void> = []
/** 当前活跃的 Hook 实例：抓取结果需同步给全部实例，不能只绑定首个调用者闭包 */
interface GalleryDataUpdater {
  isAlive: () => boolean
  apply: (covers: CoverFileInfo[], associations: Record<string, CoverAssociationEntry>) => void
  setLoading: (loading: boolean) => void
}
const activeUpdaters = new Set<GalleryDataUpdater>()

/** 图库网格条目派生 + 搜索 + 关联状态筛选（纯函数，可单测） */
export function deriveGalleryItems(
  covers: CoverFileInfo[],
  associations: Record<string, CoverAssociationEntry>,
  songs: Song[],
  query: string,
  linkFilter: GalleryLinkFilter,
): GalleryItem[] {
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
    const linkState: GalleryItem['linkState'] = refSongIds.length > 0 ? 'linked' : matchedSong ? 'inferred' : 'unlinked'
    return { ...c, baseName, matchedSong, refSongIds, linkState }
  })
  const q = query.trim().toLowerCase()
  const searched = q
    ? result.filter((it) => {
        const hay = [
          it.baseName,
          it.name,
          it.matchedSong?.title,
          it.matchedSong?.artist,
          ...it.refSongIds.flatMap((id) => {
            const s = byId.get(id)
            return s ? [s.title, s.artist] : []
          }),
        ]
        return hay.some((v) => v && v.toLowerCase().includes(q))
      })
    : result
  return searched.filter((it) =>
    linkFilter === 'all' ||
    (linkFilter === 'linked' && it.linkState === 'linked') ||
    (linkFilter === 'unlinked' && it.linkState === 'unlinked'),
  )
}

/** 时间轴分组搜索 + 关联筛选（时间轴仅含真关联歌曲，未关联态恒为空） */
export function filterSongGroups(
  groups: SongGroup[],
  query: string,
  linkFilter: GalleryLinkFilter,
): SongGroup[] {
  if (linkFilter === 'unlinked') return []
  const q = query.trim().toLowerCase()
  if (!q) return groups
  return groups.filter((g) => {
    const hay = [
      g.song?.title,
      g.song?.artist,
      ...g.covers.map((c) => c.name),
    ]
    return hay.some((v) => v && v.toLowerCase().includes(q))
  })
}

export function useGalleryData(
  updateSong: (id: string, updates: Partial<Song>) => Promise<void>,
  linkFilter: GalleryLinkFilter,
  query: string,
): GalleryData {
  const songsMap = useLibraryStore((s) => s.songs)

  // 初始化即取缓存（同步，零首帧等待）；无缓存时为空 + loading
  const [covers, setCovers] = useState<CoverFileInfo[]>(cachedCovers)
  const [associations, setAssociations] = useState<Record<string, CoverAssociationEntry>>(cachedAssociations)
  const [loading, setLoading] = useState(cachedCovers.length === 0 && Object.keys(cachedAssociations).length === 0)

  /** 单歌曲模式的关联封面（按展示顺序，主进程已剔除缺失文件） */
  const [songCovers, setSongCovers] = useState<CoverFileInfo[]>([])
  /** 单歌曲模式数据是否加载中 */
  const [songLoading, setSongLoading] = useState(false)

  const songs = useMemo(() => Array.from(songsMap.values()), [songsMap])

  // 守卫：后台刷新时组件可能已卸载（切走视图）；卸载后停止 setState 并移出刷新广播集合
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    const updater: GalleryDataUpdater = {
      isAlive: () => mountedRef.current,
      apply: (list, assoc) => {
        setCovers(list)
        setAssociations(assoc)
      },
      setLoading: (next) => setLoading(next),
    }
    activeUpdaters.add(updater)
    return () => {
      mountedRef.current = false
      activeUpdaters.delete(updater)
    }
  }, [])

  const isAlive = () => mountedRef.current

  /** 图库数据加载：200ms 合并连续刷新；并行拉取封面列表与关联索引，结果写入模块级缓存并同步全部活跃实例（SWR） */
  const refresh = (): Promise<void> => new Promise((resolve) => {
    pendingRefreshResolvers.push(resolve)
    if (pendingRefreshTimer !== null) return
    // 无缓存时才显示加载态（有缓存 → 立即展示旧数据，后台静默更新，消除卡顿）
    const hadCache = cachedCovers.length > 0 || Object.keys(cachedAssociations).length > 0
    if (!hadCache) {
      for (const updater of activeUpdaters) {
        if (updater.isAlive()) updater.setLoading(true)
      }
    }
    pendingRefreshTimer = setTimeout(() => {
      pendingRefreshTimer = null
      const resolvers = pendingRefreshResolvers
      pendingRefreshResolvers = []
      void fetchGalleryData()
        .then(([list, assoc]) => {
          cachedCovers = list
          cachedAssociations = assoc
          for (const updater of activeUpdaters) {
            if (updater.isAlive()) updater.apply(list, assoc)
          }
        })
        .catch(() => {})
        .finally(() => {
          for (const updater of activeUpdaters) {
            if (updater.isAlive()) updater.setLoading(false)
          }
          for (const done of resolvers) done()
        })
    }, 200)
  })

  /** 删除封面后的本地差量更新：同步移除卡片与关联引用，不整表重拉 */
  const applyLocalDelete = (deletedPath: string) => {
    const delta = applyCoverDeletedLocally(cachedCovers, cachedAssociations, deletedPath)
    cachedCovers = delta.covers
    cachedAssociations = delta.associations
    setCovers(delta.covers)
    setAssociations(delta.associations)
    return delta
  }

  /** 单歌曲模式数据加载（筛选变化与操作后刷新共用），并把 song.cover 收敛到当前主封面 */
  const loadSongMode = async (songId: string, alive?: () => boolean): Promise<void> => {
    setSongLoading(true)
    try {
      const [list, assoc] = await fetchSongCovers(songId)
      const stillAlive = alive ?? isAlive
      if (!stillAlive()) return
      cachedAssociations = assoc
      setAssociations(assoc)
      setSongCovers(list)
      await convergeSongCover(songId, assoc, list, updateSong)
    } finally {
      if ((alive ?? isAlive)()) setSongLoading(false)
    }
  }

  // 首次打开：有缓存则立即渲染（loading 初值已 false），后台刷新取最新；
  // 无缓存则同步进入加载态并拉取。后续打开永远命中缓存，零卡顿。
  useEffect(() => {
    const hasCache = cachedCovers.length > 0 || Object.keys(cachedAssociations).length > 0
    const id = setTimeout(() => {
      if (!hasCache) {
        // 仅无缓存时先 loadLibrary（保证 legacy 种子完整）再拉取；有缓存时直接后台刷新
        void useLibraryStore.getState().loadLibrary().then(() => refresh()).catch(() => {})
      } else {
        void refresh().catch(() => {})
      }
    }, 0)
    return () => clearTimeout(id)
    // 仅挂载时拉取一次：refresh 每次渲染重建，纳入依赖会导致重复刷新
  }, [])

  // 自动关联推断：关联索引反向映射 / songId 直接匹配 / 基名与歌曲标题同名归一化匹配
  const items = useMemo<GalleryItem[]>(
    () => deriveGalleryItems(covers, associations, songs, query, linkFilter),
    [covers, associations, songs, query, linkFilter],
  )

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
    const sorted = groups.sort((a, b) => {
      const at = a.covers[0]?.mtime ?? 0
      const bt = b.covers[0]?.mtime ?? 0
      if (at !== bt) return at - bt
      return (a.song?.title ?? a.songId).localeCompare(b.song?.title ?? b.songId, 'zh')
    })
    return filterSongGroups(sorted, query, linkFilter)
  }, [covers, associations, songs, query, linkFilter])

  const linkCounts = useMemo(() => {
    const all = deriveGalleryItems(covers, associations, songs, '', 'all')
    return {
      all: all.length,
      linked: all.filter((it) => it.linkState === 'linked').length,
      unlinked: all.filter((it) => it.linkState === 'unlinked').length,
    }
  }, [covers, associations, songs])

  return {
    items, covers, associations, loading, refresh, applyLocalDelete,
    songCovers, songLoading, loadSongMode,
    songGroups, linkCounts,
  }
}
