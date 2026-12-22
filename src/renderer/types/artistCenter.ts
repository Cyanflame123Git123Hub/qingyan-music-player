/**
 * 个人中心（艺术家主页）数据模型
 *
 * 语义约定：
 * - 一个「锁定艺术家」是一条名称锁定记录，专属目录内歌曲的 artist 会被改写成它的 name；
 * - 一个「专属目录」绑定到某个锁定艺术家，只有同时满足「目录已锁定 + 艺术家名称已锁定」
 *   才会改写歌曲 artist；
 * - 个人中心的统计只汇总「已锁定目录」内的歌曲，其它目录/其它艺术家一律不参与。
 */

/** 锁定艺术家 */
export interface LockedArtist {
  id: string
  /** 锁定艺术家名称：专属目录内歌曲的 artist 会被自动修正为该值 */
  name: string
  /** 展示名（艺术家主页使用；缺省回落 name） */
  displayName?: string
  /** 独家信息：艺术家简介 */
  bio?: string
  /** 艺术家名称锁定开关：关闭后不再改写歌曲 artist（统计仍汇总） */
  locked: boolean
  /** 锁定时间戳 */
  lockedAt: number
}

/** 专属歌曲目录（绑定到某个锁定艺术家） */
export interface ArtistDir {
  /** 目录绝对路径 */
  path: string
  /** 绑定的锁定艺术家 id */
  artistId: string
  /** 目录锁定开关：锁定后目录内歌曲归入该艺术家，并参与个人中心汇总 */
  locked: boolean
  /** 添加时间戳 */
  addedAt: number
}

/** 艺术家主页展示设置 */
export interface ArtistHomeSettings {
  /** 主页标题 */
  title: string
  /** 主页副标题 */
  subtitle: string
  /** 是否展示独家信息（简介） */
  showBio: boolean
  /** 是否展示数据汇总卡片 */
  showStats: boolean
  /** 是否展示热门歌曲 */
  showTopSongs: boolean
  /** 是否展示最近播放 */
  showRecent: boolean
  /** 是否展示专辑汇总 */
  showAlbums: boolean
}
