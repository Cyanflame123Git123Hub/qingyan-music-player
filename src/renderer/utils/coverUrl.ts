/**
 * 封面 URL 解析与预加载（动态背景 / 列表封面共用）
 *
 * 封面来源抽象（Navidrome 等网络音源的适配点）：
 * - 本地绝对路径（userData/covers/...）→ local-media:// 协议 URL，
 *   由主进程白名单校验后读盘，dev 与生产行为一致；
 * - 远程 URL（http(s)/blob/data，如 Navidrome 的 /rest/getCoverArt 链接）→ 原样透传；
 * - 已构造好的 local-media:// URL → 原样透传（幂等）。
 * 与 AudioService 的 isRemote 判定保持同一思路：path/cover 字段既可以是
 * 本地路径也可以是远程 URL，加载层各自按此约定解析。
 */

import { toMediaUrl } from './helpers'

/** 已可直接加载的 URL 形态（远程或已构造的媒体协议） */
const READY_URL_RE = /^(https?|blob|data|local-media):/i

/**
 * 解析封面为可加载 URL；空值返回 null。
 * thumbSize 仅对 local-media:// 本地封面追加 ?thumb=N（主进程 nativeImage 缩略图缓存），
 * 远程 URL 不追加参数，避免破坏签名链接。
 */
export function resolveCoverUrl(cover: string | undefined | null, thumbSize?: number): string | null {
  if (!cover) return null
  const url = READY_URL_RE.test(cover) ? cover : toMediaUrl(cover)
  if (thumbSize && /^local-media:/i.test(url) && !/[?&]thumb=/.test(url)) {
    return `${url}?thumb=${thumbSize}`
  }
  return url
}

/**
 * 预加载封面（写入浏览器/Electron 图片缓存），消除切歌时背景图的首帧延迟。
 * 返回是否成功发起加载；URL 为空或环境无 Image 构造器时返回 false。
 */
export function preloadCover(cover: string | undefined | null): boolean {
  const url = resolveCoverUrl(cover)
  if (!url || typeof Image === 'undefined') return false
  const img = new Image()
  img.src = url
  return true
}

/**
 * 加载可绘制到 canvas 的封面图：远程 http(s) 源加 anonymous CORS 请求。
 * 未授权 CORS 的远程封面会在 onerror 阶段被丢弃（调用方回落到主题渐变），
 * 避免先画进 canvas 再于 toDataURL / captureStream 抛 SecurityError。
 * 返回清理函数（取消回调，避免组件卸载后 setState）。
 */
export function loadCoverImage(
  url: string,
  onLoad: (img: HTMLImageElement) => void,
  onError: () => void,
): () => void {
  let alive = true
  const img = new Image()
  if (/^https?:/i.test(url)) img.crossOrigin = 'anonymous'
  img.onload = () => { if (alive) onLoad(img) }
  img.onerror = () => { if (alive) onError() }
  img.src = url
  return () => {
    alive = false
    img.onload = null
    img.onerror = null
  }
}
