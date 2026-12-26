/**
 * galleryDetailTargets - 封面卡片「直达歌曲详情」目标解析（纯函数）
 *
 * - linked 单引用：直接打开该歌曲详情
 * - linked 多引用：展示候选供选择（按 song.id 区分）
 * - inferred：仅同名推断，未确认真关联，给出确认提示
 * - unlinked：无目标
 */

import type { Song } from '@/types'
import type { GalleryItem } from '@/components/cover-gallery/useGalleryData'

export type DetailTargetKind = 'single' | 'multiple' | 'inferred' | 'none'

export interface DetailTargets {
  kind: DetailTargetKind
  songs: Song[]
}

export function resolveDetailTargets(item: GalleryItem, songs: Song[]): DetailTargets {
  const byId = new Map(songs.map((s) => [s.id, s]))
  const linked = item.refSongIds
    .map((id) => byId.get(id))
    .filter((s): s is Song => Boolean(s))
  if (linked.length > 1) return { kind: 'multiple', songs: linked }
  if (linked.length === 1) return { kind: 'single', songs: linked }
  if (item.linkState === 'inferred' && item.matchedSong) {
    return { kind: 'inferred', songs: [item.matchedSong] }
  }
  return { kind: 'none', songs: [] }
}
