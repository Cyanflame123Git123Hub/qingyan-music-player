/**
 * songFilterCandidates - 封面图库「按歌曲筛选」模糊候选（纯函数，可单测）
 *
 * 以 song.id 为唯一标识返回候选，避免用拼接字符串「歌名 - 歌手」反查导致：
 * - 无歌手歌曲尾随空格难以精确匹配
 * - 同名同歌手多首歌恒取第一首，无法区分
 * 按匹配位置打分排序（标题前缀 > 标题包含 > 完整标签 > 歌手包含），上限默认 30 条。
 */

import type { Song } from '@/types'

export const SONG_FILTER_CANDIDATE_LIMIT = 30

export function filterSongCandidates(
  songs: Song[],
  query: string,
  limit = SONG_FILTER_CANDIDATE_LIMIT,
): Song[] {
  const q = query.trim().toLowerCase()
  if (!q) return []
  const matched: Array<{ song: Song; score: number }> = []
  for (const song of songs) {
    const title = song.title.toLowerCase()
    const artist = (song.artist ?? '').toLowerCase()
    const label = `${song.title} - ${song.artist ?? ''}`.toLowerCase()
    if (title.startsWith(q)) matched.push({ song, score: 0 })
    else if (title.includes(q)) matched.push({ song, score: 1 })
    else if (label.includes(q)) matched.push({ song, score: 2 })
    else if (artist.includes(q)) matched.push({ song, score: 3 })
  }
  matched.sort((a, b) => a.score - b.score)
  return matched.slice(0, Math.max(0, limit)).map((m) => m.song)
}
