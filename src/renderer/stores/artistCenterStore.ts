/**
 * artistCenterStore - 个人中心（锁定艺术家 / 专属目录 / 主页设置）
 *
 * 职责：
 * 1. 维护「锁定艺术家」列表与每个艺术家的独家信息（展示名 / 简介 / 名称锁定开关）；
 * 2. 维护「专属歌曲目录」列表（目录绑定艺术家 + 目录锁定开关）；
 * 3. 提供路径 → 锁定艺术家的匹配与歌曲 artist 改写（扫描 / 导入 / 文件监听共用）；
 * 4. 持久化主页展示设置。
 *
 * 与曲库的关系：本 store 不直接读写曲库，只输出「某路径应属于哪个艺术家」的判定；
 * libraryStore 在入库链路调用 applyLockedArtistToSong 完成实际改写，
 * 「立即应用到现有曲库」由 libraryStore.applyArtistLocks 执行。
 */

import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { ArtistDir, ArtistHomeSettings, LockedArtist, Song } from '@/types'
import { generateId } from '@/utils/helpers'

/** 主页默认展示设置（resetHome 回到此值） */
export const DEFAULT_ARTIST_HOME: ArtistHomeSettings = {
  title: '艺术家主页',
  subtitle: '锁定艺术家的独家信息与数据汇总',
  showBio: true,
  showStats: true,
  showTopSongs: true,
  showRecent: true,
  showAlbums: true,
}

/**
 * 统一路径分隔符并归一大小写（Windows 盘符路径大小写不敏感）。
 * 与 libraryStore 的路径归一保持一致，保证目录前缀匹配稳定。
 */
export function normalizeFsPath(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  return /^[a-zA-Z]:\//.test(normalized) ? normalized.toLowerCase() : normalized
}

/** 判断文件路径是否位于指定目录内（带分隔符前缀匹配，避免 /music 误匹配 /music2） */
export function dirContainsPath(dirPath: string, filePath: string): boolean {
  if (!dirPath || !filePath) return false
  const dir = normalizeFsPath(dirPath).replace(/\/+$/, '')
  const file = normalizeFsPath(filePath)
  if (!dir) return false
  return file === dir || file.startsWith(`${dir}/`)
}

/** 路径命中的锁定目录与艺术家 */
export interface LockedArtistMatch {
  artist: LockedArtist
  dir: ArtistDir
}

/**
 * 查询路径命中的「已锁定专属目录」。
 *
 * @param requireArtistLock 为 true（默认）时还要求艺术家名称锁定开关开启；
 *   统计汇总只需命中目录（传 false），改写歌曲名则两者都要满足。
 */
export function matchLockedDir(
  filePath: string,
  artists: LockedArtist[],
  dirs: ArtistDir[],
  requireArtistLock = true,
): LockedArtistMatch | null {
  for (const dir of dirs) {
    if (!dir.locked) continue
    if (!dirContainsPath(dir.path, filePath)) continue
    const artist = artists.find((a) => a.id === dir.artistId)
    if (!artist) continue
    if (requireArtistLock && !artist.locked) continue
    return { artist, dir }
  }
  return null
}

/** 路径 → 应被修正成的艺术家名（无命中返回 null） */
export function lockedArtistNameForPath(filePath: string): string | null {
  const { artists, dirs } = useArtistCenterStore.getState()
  return matchLockedDir(filePath, artists, dirs)?.artist.name ?? null
}

/**
 * 按当前锁定配置原地修正单曲的 artist（并重算 searchKey）。
 * 只处理命中「已锁定目录 + 已锁定名称」的歌曲，其它目录一律不动。
 *
 * @returns 是否发生了改写
 */
export function applyLockedArtistToSong(song: Song): boolean {
  const target = lockedArtistNameForPath(song.path)
  if (!target || song.artist === target) return false
  song.artist = target
  // 检索键与库内格式保持一致：`标题 艺术家 专辑` 小写
  song.searchKey = `${song.title} ${target} ${song.album}`.toLowerCase().trim()
  return true
}

interface ArtistCenterStore {
  // State
  artists: LockedArtist[]
  dirs: ArtistDir[]
  home: ArtistHomeSettings
  /** 当前查看的艺术家（艺术家主页） */
  activeArtistId: string | null

  // Actions
  /** 新增锁定艺术家（同名已存在时直接返回已有条目）；空名返回 null */
  addArtist: (name: string) => LockedArtist | null
  updateArtist: (id: string, patch: Partial<Omit<LockedArtist, 'id' | 'lockedAt'>>) => void
  /** 移除艺术家（同时解绑其专属目录） */
  removeArtist: (id: string) => void
  /** 新增/更新专属目录绑定（同一路径只保留一条）；空路径返回 false */
  addDir: (path: string, artistId: string, locked?: boolean) => boolean
  removeDir: (path: string) => void
  setDirLocked: (path: string, locked: boolean) => void
  setDirArtist: (path: string, artistId: string) => void
  setActiveArtist: (id: string | null) => void
  updateHome: (patch: Partial<ArtistHomeSettings>) => void
  resetHome: () => void
}

export const useArtistCenterStore = create<ArtistCenterStore>()(
  persist(
    (set, get) => ({
      artists: [],
      dirs: [],
      home: { ...DEFAULT_ARTIST_HOME },
      activeArtistId: null,

      addArtist: (name) => {
        const trimmed = name.trim()
        if (!trimmed) return null
        const existing = get().artists.find((a) => a.name === trimmed)
        if (existing) {
          set({ activeArtistId: existing.id })
          return existing
        }
        const artist: LockedArtist = {
          id: generateId(),
          name: trimmed,
          locked: true,
          lockedAt: Date.now(),
        }
        set((s) => ({ artists: [...s.artists, artist], activeArtistId: artist.id }))
        return artist
      },

      updateArtist: (id, patch) =>
        set((s) => ({
          artists: s.artists.map((a) => {
            if (a.id !== id) return a
            const next = { ...a, ...patch }
            // 名称不允许被清空：空串回落原名称
            if (patch.name !== undefined) next.name = patch.name.trim() || a.name
            if (patch.displayName !== undefined) next.displayName = patch.displayName.trim() || undefined
            if (patch.bio !== undefined) next.bio = patch.bio.trim() || undefined
            return next
          }),
        })),

      removeArtist: (id) =>
        set((s) => ({
          artists: s.artists.filter((a) => a.id !== id),
          dirs: s.dirs.filter((d) => d.artistId !== id),
          activeArtistId: s.activeArtistId === id ? null : s.activeArtistId,
        })),

      addDir: (path, artistId, locked = true) => {
        const trimmed = path.trim()
        if (!trimmed) return false
        set((s) => {
          const hit = s.dirs.find((d) => normalizeFsPath(d.path) === normalizeFsPath(trimmed))
          if (hit) {
            return {
              dirs: s.dirs.map((d) =>
                d === hit ? { ...d, artistId, locked } : d,
              ),
            }
          }
          return {
            dirs: [...s.dirs, { path: trimmed, artistId, locked, addedAt: Date.now() }],
          }
        })
        return true
      },

      removeDir: (path) =>
        set((s) => ({
          dirs: s.dirs.filter((d) => normalizeFsPath(d.path) !== normalizeFsPath(path)),
        })),

      setDirLocked: (path, locked) =>
        set((s) => ({
          dirs: s.dirs.map((d) =>
            normalizeFsPath(d.path) === normalizeFsPath(path) ? { ...d, locked } : d,
          ),
        })),

      setDirArtist: (path, artistId) =>
        set((s) => ({
          dirs: s.dirs.map((d) =>
            normalizeFsPath(d.path) === normalizeFsPath(path) ? { ...d, artistId } : d,
          ),
        })),

      setActiveArtist: (activeArtistId) => set({ activeArtistId }),

      updateHome: (patch) => set((s) => ({ home: { ...s.home, ...patch } })),

      resetHome: () => set({ home: { ...DEFAULT_ARTIST_HOME } }),
    }),
    {
      name: 'qingyan-artist-center',
      version: 1,
      partialize: (s) => ({
        artists: s.artists,
        dirs: s.dirs,
        home: s.home,
        activeArtistId: s.activeArtistId,
      }),
      // 旧数据 / 手改数据兜底：补齐缺失字段、丢弃非法条目、目录按路径去重
      merge: (persisted, current) => {
        const raw = (persisted ?? {}) as Partial<ArtistCenterStore>
        const artists = Array.isArray(raw.artists)
          ? raw.artists
              .filter((a): a is LockedArtist => Boolean(a && typeof a.id === 'string' && typeof a.name === 'string'))
              .map((a) => ({
                ...a,
                name: a.name.trim(),
                locked: a.locked !== false,
                lockedAt: typeof a.lockedAt === 'number' ? a.lockedAt : Date.now(),
              }))
              .filter((a) => a.name.length > 0)
          : []
        const artistIds = new Set(artists.map((a) => a.id))
        const seen = new Set<string>()
        const dirs: ArtistDir[] = []
        for (const d of Array.isArray(raw.dirs) ? raw.dirs : []) {
          if (!d || typeof d.path !== 'string' || !d.path.trim()) continue
          if (!artistIds.has(d.artistId)) continue
          const key = normalizeFsPath(d.path)
          if (seen.has(key)) continue
          seen.add(key)
          dirs.push({
            path: d.path,
            artistId: d.artistId,
            locked: d.locked !== false,
            addedAt: typeof d.addedAt === 'number' ? d.addedAt : Date.now(),
          })
        }
        const home = { ...DEFAULT_ARTIST_HOME, ...(raw.home ?? {}) }
        const activeArtistId =
          typeof raw.activeArtistId === 'string' && artistIds.has(raw.activeArtistId)
            ? raw.activeArtistId
            : null
        return { ...current, artists, dirs, home, activeArtistId }
      },
    },
  ),
)
