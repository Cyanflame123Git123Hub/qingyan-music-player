/**
 * lyricCardVideo - 歌词金句卡片的视频导出（实况图 / 短视频）
 *
 * 与 GIF 动图卡的差异（用户明确要求）：
 * - 动图卡（GIF）只支持 1:1 大字卡片，其他比例不提供该选项；
 * - 实况图 = 3 秒无声循环短视频，支持全部常用比例，可当作「会动的图片」发布；
 * - 短视频 = 10 秒带金句原始音频的短片，音频从被选中的金句时间点开始播放
 *   （依赖解析后的高精度歌词时间，而不是整首从头播放）。
 *
 * 实现：canvas.captureStream + MediaRecorder 直接录制，音轨来自 Web Audio 的
 * MediaStreamDestination（音频只进视频轨，不从扬声器外放）。产物为 WebM，
 * 与主进程 card:save 已支持的数据 URL 类型一致。
 */

import type { LyricLine } from '@/parsers/LyricParser'
import { parsePcmWav } from '@/utils/wavPcm'

/** 实况图时长（ms）：短到像一张会动的照片，又能无缝循环 */
export const LIVE_PHOTO_DURATION_MS = 3000
/** 金句短视频时长（ms） */
export const QUOTE_VIDEO_DURATION_MS = 10000

/**
 * 从候选 MIME 中挑第一个被当前环境支持的编码。
 *
 * 传入 isSupported 便于单测（真实环境用 MediaRecorder.isTypeSupported）。
 * 全部不支持时返回 null，调用方据此提示「当前环境不支持视频导出」。
 */
export function pickSupportedVideoMime(
  isSupported: (mime: string) => boolean,
): string | null {
  const candidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ]
  for (const mime of candidates) {
    if (isSupported(mime)) return mime
  }
  return null
}

/**
 * 金句起点秒数：取第一条被选中金句的时间戳（毫秒级解析，贴合原曲节奏）。
 *
 * 同一句歌词在 LRC 里可能出现多次（副歌重复），indexes 已按分析结果给出
 * 具体行号，因此这里按行号取值而不是按文本首次出现位置匹配。
 */
export function resolveQuoteStartSeconds(lines: LyricLine[], indexes: number[]): number {
  for (const index of indexes) {
    const time = lines[index]?.time
    if (typeof time === 'number' && Number.isFinite(time) && time >= 0) return time
  }
  return 0
}

export interface LyricCardVideoOptions {
  width: number
  height: number
  /** 视频时长（ms） */
  durationMs: number
  fps?: number
  /** 绘制某一时刻的画面（elapsedMs 为录制开始后的毫秒数） */
  draw: (ctx: CanvasRenderingContext2D, elapsedMs: number) => void
  /** 原始音频：从 startSec 起混入音轨；缺省时导出无声视频（实况图） */
  audio?: { bytes: ArrayBuffer; startSec: number }
  onProgress?: (ratio: number) => void
}

/** Blob → dataURL（保存通道 card:save 只接受 data URL） */
function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(reader.error ?? new Error('读取视频数据失败'))
    reader.readAsDataURL(blob)
  })
}

/**
 * 解码原始音频为可播缓冲；格式不支持 / 内存不足时返回 null（降级为无声视频）。
 *
 * 优先按 PCM WAV 自行解析（主进程 mpv 已解码重采样为 48kHz 立体声 16bit，
 * 覆盖 WMA / APE / DSD 等 Chromium 解不了的格式）；非 WAV 字节（旧链路
 * readAudioFile 读到的 MP3/FLAC 原文件）再回退 decodeAudioData。
 */
async function decodeAudioTrack(bytes: ArrayBuffer): Promise<{ ctx: AudioContext; buffer: AudioBuffer } | null> {
  let ctx: AudioContext | null = null
  try {
    ctx = new AudioContext()
    const wav = parsePcmWav(new Uint8Array(bytes))
    if (wav) {
      const buffer = ctx.createBuffer(wav.channels, wav.frameCount, wav.sampleRate)
      for (let c = 0; c < wav.channels; c++) buffer.getChannelData(c).set(wav.channelData[c])
      return { ctx, buffer }
    }
    // decodeAudioData 会转移（detach）入参的 ArrayBuffer：传副本避免调用方数据被清空
    const buffer = await ctx.decodeAudioData(bytes.slice(0))
    return { ctx, buffer }
  } catch {
    if (ctx) void ctx.close().catch(() => {})
    return null
  }
}

/**
 * 录制歌词卡片视频，返回 `data:video/webm;base64,...`；环境不支持时返回 null。
 *
 * MediaRecorder 按真实时间录制，因此这里以 rAF 推进画面并统计已录时长，
 * 进度回调供 UI 显示百分比。
 */
export async function buildLyricCardWebm(options: LyricCardVideoOptions): Promise<string | null> {
  const { width, height, durationMs, fps = 30, draw, audio, onProgress } = options
  if (typeof document === 'undefined') return null
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  const capture = (canvas as HTMLCanvasElement & { captureStream?: (fps: number) => MediaStream }).captureStream
  if (typeof capture !== 'function' || typeof MediaRecorder === 'undefined') return null

  const mime = pickSupportedVideoMime((m) => MediaRecorder.isTypeSupported(m))
  if (!mime) return null

  const stream = capture.call(canvas, fps)
  let audioCtx: AudioContext | null = null
  let source: AudioBufferSourceNode | null = null
  if (audio) {
    const decoded = await decodeAudioTrack(audio.bytes)
    if (decoded) {
      audioCtx = decoded.ctx
      const dest = audioCtx.createMediaStreamDestination()
      source = audioCtx.createBufferSource()
      source.buffer = decoded.buffer
      source.connect(dest)
      const track = dest.stream.getAudioTracks()[0]
      if (track) stream.addTrack(track)
    }
  }

  const chunks: Blob[] = []
  const recorder = new MediaRecorder(stream, {
    mimeType: mime,
    // 1080p 级别短片控制在 ~4Mbps，避免超过保存通道的体积上限
    videoBitsPerSecond: 4_000_000,
  })
  recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data) }
  const stopped = new Promise<void>((resolve) => { recorder.onstop = () => resolve() })

  recorder.start(200)
  if (source && audio) {
    // 只取金句起点之后的片段；时长与视频一致，超出音频尾部会自动静音
    try {
      source.start(0, audio.startSec, durationMs / 1000)
    } catch {
      // 起点超出音频长度等异常：放弃音轨，保持无声视频
    }
  }

  const startAt = performance.now()
  await new Promise<void>((resolve) => {
    const tick = () => {
      const elapsed = performance.now() - startAt
      draw(ctx, elapsed)
      onProgress?.(Math.min(1, elapsed / durationMs))
      if (elapsed >= durationMs) {
        resolve()
        return
      }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })

  recorder.stop()
  await stopped
  try { source?.stop() } catch { /* 已自然结束 */ }
  stream.getTracks().forEach((t) => t.stop())
  await audioCtx?.close().catch(() => {})

  if (chunks.length === 0) return null
  // card:save 用前缀识别类型，WebM 走 image/webm 分支
  const blob = new Blob(chunks, { type: 'video/webm' })
  const raw = await blobToDataUrl(blob)
  return raw.startsWith('data:video/webm') ? raw.replace('data:video/webm', 'data:image/webm') : raw
}
