/**
 * 封面缩略图公共约定（主进程与单测共享的纯函数）
 *
 * local-media:// URL 通过 ?thumb=128|256|512 请求等比缩略图，
 * 由主进程用 Electron nativeImage 生成并做内存 LRU 缓存。
 */

/** 允许请求的缩略图边长白名单（像素） */
export const THUMB_SIZES = new Set([128, 256, 512])

/** 解析缩略图尺寸参数：仅 ?thumb=128|256|512 生效，其余返回 null */
export function thumbSizeFromUrl(rawUrl: string): number | null {
  try {
    const raw = new URL(rawUrl).searchParams.get('thumb')
    if (!raw) return null
    const size = Number(raw)
    return THUMB_SIZES.has(size) ? size : null
  } catch {
    return null
  }
}
