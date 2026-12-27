/**
 * albumGroups - 专辑聚合纯函数（供 AlbumView 封面墙使用）
 *
 * 按 `Song.album` 字符串分组；空 / 未填专辑归「未知专辑」桶。
 * 每组取该专辑下任一首有 `cover` 的歌曲作为专辑封面；首数 = 该专辑歌曲数。
 * 排序：专辑名 zh 字典序，「未知专辑」桶恒排末尾。
 */

import type { Song } from '@/types'

export const UNKNOWN_ALBUM_KEY = '__unknown_album__'

export interface AlbumGroup {
  /** 分组键：专辑名 trim 后小写；未知桶为 UNKNOWN_ALBUM_KEY */
  key: string
  /** 展示用专辑名（未知桶显示「未知专辑」） */
  name: string
  /** 专辑封面绝对路径（该专辑下任一首有 cover 的歌）；无则 undefined */
  cover?: string
  /** 该专辑下歌曲总数 */
  count: number
  /** 未知桶标记（UI 据此弱化样式 / 排末尾） */
  unknown: boolean
}

export function groupSongsByAlbum(songs: Song[]): AlbumGroup[] {
  const map = new Map<string, { name: string; unknown: boolean; covers: string; songs: Song[] }>()
  for (const s of songs) {
    const raw = (s.album ?? '').trim()
    const key = raw ? raw.toLowerCase() : UNKNOWN_ALBUM_KEY
    const entry = map.get(key) ?? {
      name: raw || '未知专辑',
      unknown: !raw,
      covers: '',
      songs: [],
    }
    entry.songs.push(s)
    if (s.cover && !entry.covers) entry.covers = s.cover
    map.set(key, entry)
  }
  const groups: AlbumGroup[] = Array.from(map.values()).map((e) => ({
    key: e.name === '未知专辑' ? UNKNOWN_ALBUM_KEY : e.name.toLowerCase(),
    name: e.name,
    cover: e.covers || undefined,
    count: e.songs.length,
    unknown: e.unknown,
  }))
  // 已知专辑按名排序，未知桶末尾
  groups.sort((a, b) => {
    if (a.unknown !== b.unknown) return a.unknown ? 1 : -1
    return a.name.localeCompare(b.name, 'zh')
  })
  return groups
}

/** 某专辑分组下的歌曲列表（保持原数组顺序） */
export function songsInAlbum(songs: Song[], album: string): Song[] {
  if (!album || album === UNKNOWN_ALBUM_KEY || album.toLowerCase() === UNKNOWN_ALBUM_KEY) return []
  const needle = album.toLowerCase()
  return songs.filter((s) => (s.album ?? '').trim().toLowerCase() === needle)
}
