/**
 * 本地媒体自定义协议（local-media://）
 *
 * 背景：开发模式下渲染页面由 Vite dev server 提供（http://localhost:xxxx），
 * 而 Chromium 的 URL 安全校验禁止非 file: 来源加载 file:// 资源，
 * 播放本地歌曲时会报 "Not allowed to load local resource" /
 * "MEDIA_ELEMENT_ERROR: Media load rejected by URL safety check"。
 * 生产环境页面本身即 file://，不存在该限制，因此问题只在 dev 下暴露。
 *
 * 方案：注册 local-media:// 协议，由主进程按与其它 IPC 相同的白名单（path-auth）
 * 读取磁盘文件；渲染进程只拿到 URL，不直接接触 file://。dev 与生产行为一致。
 *
 * URL 形式：local-media://media/<逐段 percent-encode 的绝对路径>
 * 渲染侧构造见 src/renderer/utils/helpers.ts 的 toMediaUrl()，两处格式必须保持一致。
 */

import { nativeImage, protocol } from 'electron'
import { promises as fsPromises, createReadStream } from 'fs'
import { Readable } from 'stream'
import { extname } from 'path'
import { isPathInAllowedRootAsync } from './path-auth'
import { AUDIO_MIME } from '../shared/audio-formats'
import { thumbSizeFromUrl } from '../shared/thumbnail'
import { warn } from './runtime'

export { thumbSizeFromUrl }

export const LOCAL_MEDIA_SCHEME = 'local-media'
/** standard 协议要求 URL 具备 host 段，这里固定使用 media */
const LOCAL_MEDIA_HOST = 'media'
/** 缩略图内存 LRU 上限：100+ 张封面全量驻留仍只占数 MB */
const THUMB_CACHE_MAX = 256
const thumbCache = new Map<string, Buffer>()

/**
 * 缩略图 LRU 读取/生成：key 含 mtime，封面被覆盖后自动失效重建。
 * 使用 Electron 内置 nativeImage（零新增运行时依赖），等比缩放不超过目标边长。
 */
function getThumbnail(filePath: string, size: number, mtimeMs: number): Buffer | null {
  const key = `${filePath}|${size}|${mtimeMs}`
  const cached = thumbCache.get(key)
  if (cached) {
    // 命中即刷新 LRU 位置（Map 删除后重插）
    thumbCache.delete(key)
    thumbCache.set(key, cached)
    return cached
  }
  try {
    const image = nativeImage.createFromPath(filePath)
    if (image.isEmpty()) return null
    // Electron resize 同时给定宽/高时保持纵横比等比缩放至框内
    const png = image.resize({ width: size, height: size }).toPNG()
    if (!png.length) return null
    thumbCache.set(key, png)
    if (thumbCache.size > THUMB_CACHE_MAX) {
      const oldest = thumbCache.keys().next().value
      if (oldest !== undefined) thumbCache.delete(oldest)
    }
    return png
  } catch (e) {
    warn(`[Main] local-media thumbnail failed: ${filePath} (${e})`)
    return null
  }
}

/**
 * 图片 MIME 表：歌曲封面（userData/covers/）也走 local-media:// 加载，
 * 但本协议最初只为音频容器设计，未覆盖图片类型，导致封面返回
 * Content-Type: application/octet-stream，Chromium 可能拒绝解码或报
 * "MIME type mismatch"。封面与音频同属「已授权目录内」的媒体资源，
 * 故在此统一给出标准图片 MIME（与 ipc.ts 的 COVER_IMAGE_EXTS 保持一致）。
 */
const IMAGE_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
}

/**
 * 必须在 app ready 之前调用。
 *
 * standard：按标准 URL 解析（必须有 host，路径按 / 分段）；
 * secure：视为安全来源，避免被混合内容策略拦截；
 * stream：按流式媒体加载，否则 <audio> 拿不到 duration / range（无法拖动进度）。
 */
export function registerMediaScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: LOCAL_MEDIA_SCHEME,
      privileges: { standard: true, secure: true, stream: true },
    },
  ])
}

/** 从 local-media:// URL 还原绝对文件路径；格式非法时返回 null */
export function filePathFromMediaUrl(rawUrl: string): string | null {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return null
  }
  if (url.protocol !== `${LOCAL_MEDIA_SCHEME}:`) return null
  if (url.hostname !== LOCAL_MEDIA_HOST) return null

  let decoded: string
  try {
    decoded = decodeURIComponent(url.pathname)
  } catch {
    // 非法百分号编码：decodeURIComponent 会抛错，按非法请求处理
    return null
  }
  // Windows 下 pathname 形如 /E:/music/a.mp3，需去掉首个斜杠恢复盘符；
  // POSIX 下 /home/a.mp3 本身就是绝对路径，保持原样
  return /^\/[A-Za-z]:\//.test(decoded) ? decoded.slice(1) : decoded
}

/** 解析 Range 请求头，返回本次应发送的字节区间；不合法时返回 null 表示应回 416 */
function resolveRange(rangeHeader: string | null, size: number): { start: number; end: number } | null {
  if (!rangeHeader) return { start: 0, end: size - 1 }
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim())
  if (!match || (match[1] === '' && match[2] === '')) return null

  let start: number
  let end: number
  if (match[1] === '') {
    // bytes=-N：末尾 N 字节
    const suffix = Number(match[2])
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(match[1])
    end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1)
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return null
  return { start, end }
}

/**
 * CORS 响应头（P-无声/无频谱 辅助方案，仅作兜底保留）。
 *
 * 真正的根因修复在渲染侧：本地文件改走 Blob objectURL（同源），不再依赖
 * local-media:// 的跨源 CORS。本 CORS 头保留用于 <audio> 直接加载
 * local-media:// 时的兜底（readAudioFile 失败的回退路径）。
 * 注：Chromium 不支持自定义协议的 crossOrigin='anonymous' 媒体加载，
 * 故此头对 Web Audio taint 的解除无效，仅对未来标准协议场景保留。
 */
function corsHeaders(): Record<string, string> {
  return { 'Access-Control-Allow-Origin': '*' }
}

/** app ready 之后调用：注册协议处理器 */
export function registerMediaProtocolHandler(): void {
  protocol.handle(LOCAL_MEDIA_SCHEME, async (request) => {
    const filePath = filePathFromMediaUrl(request.url)
    // 与其它 IPC 一致：只允许读取白名单（音乐库 / 封面缓存 / 系统音乐目录）内的文件
    if (!filePath || !(await isPathInAllowedRootAsync(filePath))) {
      warn(`[Main] local-media rejected: ${request.url}`)
      return new Response('Forbidden', { status: 403, headers: corsHeaders() })
    }

    try {
      const { size, mtimeMs } = await fsPromises.stat(filePath)
      // 缩略图请求：白名单校验已完成，命中内存 LRU 直接返回；失败回退原图流
      const thumbSize = thumbSizeFromUrl(request.url)
      if (thumbSize !== null) {
        const png = getThumbnail(filePath, thumbSize, mtimeMs)
        if (png) {
          return new Response(new Uint8Array(png), {
            status: 200,
            headers: {
              'Content-Type': 'image/png',
              'Content-Length': String(png.length),
              'Cache-Control': 'no-store',
              ...corsHeaders(),
            },
          })
        }
      }
      const rangeHeader = request.headers.get('range')
      const range = resolveRange(rangeHeader, size)
      if (!range) {
        return new Response('Range Not Satisfiable', {
          status: 416,
          headers: { 'Content-Range': `bytes */${size}`, ...corsHeaders() },
        })
      }

      const { start, end } = range
      const partial = rangeHeader !== null
      const extKey = extname(filePath).toLowerCase()
      const headers: Record<string, string> = {
        // 封面优先于音频：同一文件不会同时是音频又是图片，但显式优先级避免遗漏
        'Content-Type': IMAGE_MIME[extKey] ?? AUDIO_MIME[extKey] ?? 'application/octet-stream',
        'Content-Length': String(end - start + 1),
        // 必须显式声明支持分片：Chromium 媒体栈靠它决定能否拖动进度
        'Accept-Ranges': 'bytes',
        // 允许 Web Audio 图读取本地音频（见 corsHeaders 注释）
        ...corsHeaders(),
      }
      if (partial) headers['Content-Range'] = `bytes ${start}-${end}/${size}`

      // 自行处理 Range：Electron 的 file: 加载器不返回 206/Content-Range，
      // 直接转交 net.fetch 会让拖动进度时的响应不符合媒体栈预期
      const stream = Readable.toWeb(createReadStream(filePath, { start, end }))
      return new Response(stream as ReadableStream<Uint8Array>, {
        status: partial ? 206 : 200,
        headers,
      })
    } catch (e) {
      warn(`[Main] local-media read failed: ${filePath} (${e})`)
      return new Response('Not Found', { status: 404, headers: corsHeaders() })
    }
  })
}