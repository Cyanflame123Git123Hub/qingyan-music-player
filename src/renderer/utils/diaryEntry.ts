/**
 * diaryEntry - 听歌日记输入校验与图片处理工具
 *
 * 职责：
 * 1. 日记表单校验（标题 / 感想为必填，图片与嵌入歌曲为可选但受数量/格式约束）
 * 2. 插入图片压缩为 dataURL（长边缩放 + JPEG 重编码），控制 localStorage 体积
 * 3. 曲库歌曲快照 → 日记嵌入歌曲（按 path 去重）
 *
 * 纯前端本地处理，不上传；压缩失败时返回明确错误供界面提示。
 */

import type { DiarySongRef, Song } from '@/types'

/** 心情预设（可选标签，非必填） */
export const DIARY_MOODS = ['开心', '平静', '怀旧', '感动', '专注', '疲惫'] as const

/** 单篇日记上限 */
export const DIARY_LIMITS = {
  titleMax: 60,
  contentMax: 5000,
  imagesMax: 6,
  /** 单张图片压缩后最大字节（约 200KB） */
  imageMaxBytes: 200 * 1024,
  /** 整篇日记图片总字节上限（约 1.2MB，避免 localStorage 5MB 配额被单篇撑爆） */
  totalImageBytes: 1200 * 1024,
  imageMaxEdge: 960,
  songsMax: 10,
} as const

export interface DiaryEntryInput {
  title: string
  content: string
  mood?: string
  images?: string[]
  songs?: DiarySongRef[]
}

export type DiaryFieldErrors = Partial<Record<'title' | 'content' | 'images' | 'songs', string>>

/** 图片 dataURL 正则（仅允许 image/png、image/jpeg、image/webp、image/gif） */
const IMAGE_DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i

/** 估算 dataURL 解码后字节数 */
export function dataUrlBytes(dataUrl: string): number {
  const idx = dataUrl.indexOf(',')
  if (idx < 0) return 0
  const b64 = dataUrl.slice(idx + 1)
  return Math.floor((b64.length * 3) / 4)
}

/** 校验日记表单，返回字段级错误（空对象 = 通过） */
export function validateDiaryEntry(input: DiaryEntryInput): DiaryFieldErrors {
  const errors: DiaryFieldErrors = {}
  const title = input.title?.trim() ?? ''
  const content = input.content?.trim() ?? ''

  if (!title) errors.title = '请填写日记标题'
  else if (title.length > DIARY_LIMITS.titleMax) errors.title = `标题最多 ${DIARY_LIMITS.titleMax} 字`

  if (!content) errors.content = '请填写听歌感想'
  else if (content.length > DIARY_LIMITS.contentMax) errors.content = `感想最多 ${DIARY_LIMITS.contentMax} 字`

  const images = input.images ?? []
  if (images.length > DIARY_LIMITS.imagesMax) {
    errors.images = `最多插入 ${DIARY_LIMITS.imagesMax} 张图片`
  } else if (images.some((src) => !IMAGE_DATA_URL_RE.test(src))) {
    errors.images = '图片格式无效'
  } else if (images.some((src) => dataUrlBytes(src) > DIARY_LIMITS.imageMaxBytes)) {
    errors.images = '单张图片过大，请重新插入'
  } else if (images.reduce((sum, src) => sum + dataUrlBytes(src), 0) > DIARY_LIMITS.totalImageBytes) {
    errors.images = '图片总大小超出限制，请减少图片'
  }

  const songs = input.songs ?? []
  if (songs.length > DIARY_LIMITS.songsMax) {
    errors.songs = `最多嵌入 ${DIARY_LIMITS.songsMax} 首歌曲`
  } else if (songs.some((s) => !s.path || !s.title)) {
    errors.songs = '嵌入歌曲信息不完整'
  }

  return errors
}

/** 从 File 读取并压缩为 JPEG dataURL；返回 { dataUrl, error } */
export async function compressDiaryImage(file: File): Promise<{ dataUrl?: string; error?: string }> {
  if (!file.type.startsWith('image/')) {
    return { error: '仅支持图片文件' }
  }
  if (file.size > 15 * 1024 * 1024) {
    return { error: '原图超过 15MB，请选择更小的图片' }
  }
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return { error: '当前环境不支持图片处理' }
  }

  try {
    const rawUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(new Error('读取图片失败'))
      reader.readAsDataURL(file)
    })
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('图片解码失败'))
      el.src = rawUrl
    })
    const w = img.naturalWidth || img.width
    const h = img.naturalHeight || img.height
    if (w <= 0 || h <= 0) return { error: '图片尺寸无效' }
    const scale = Math.min(1, DIARY_LIMITS.imageMaxEdge / Math.max(w, h))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(w * scale))
    canvas.height = Math.max(1, Math.round(h * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return { error: '图片处理失败' }
    // JPEG 无透明通道：铺白底避免透明 PNG 变黑
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    const dataUrl = canvas.toDataURL('image/jpeg', 0.72)
    if (dataUrlBytes(dataUrl) > DIARY_LIMITS.imageMaxBytes) {
      return { error: '压缩后仍过大，请换一张图片' }
    }
    return { dataUrl }
  } catch (e) {
    return { error: (e as Error).message || '图片读取失败' }
  }
}

/** 曲库 Song → 日记嵌入歌曲快照（仅保留播放与展示所需字段） */
export function toDiarySongRef(song: Song): DiarySongRef {
  return {
    path: song.path,
    title: song.title,
    artist: song.artist,
    album: song.album,
    duration: song.duration,
    cover: song.cover,
  }
}

/** 曲库关键词搜索（标题 / 歌手 / 专辑，大小写不敏感） */
export function searchLibrarySongs(songs: Song[], query: string): Song[] {
  const q = query.trim().toLowerCase()
  if (!q) return songs
  return songs.filter((s) =>
    s.title.toLowerCase().includes(q) ||
    s.artist.toLowerCase().includes(q) ||
    s.album.toLowerCase().includes(q)
  )
}
