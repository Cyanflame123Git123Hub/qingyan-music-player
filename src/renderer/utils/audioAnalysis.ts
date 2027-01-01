/**
 * audioAnalysis - 歌曲全量标签分析（歌曲详情页「自动分析全部数据」）
 *
 * 与曲库扫描仅取 16KB 头部不同，这里通过主进程分段读取（头 2MB + 尾 128KB）
 * 覆盖大 ID3v2 标签、尾部 ID3v1 / APEv2 与 moov 后置的 M4A；
 * 解析结果包含规范字段、全部原始标签（含自定义标签）与容器技术信息。
 */

import {
  parseAudioHeaderDetailed,
  parseAudioTailDetailed,
  estimateDurationFromHeader,
  type AudioTagEntry,
} from '@/parsers/Id3Parser'
import type { Song } from '@/types'
import { parseAudioTechnical, type AudioTechnicalParams } from '@/utils/audioTechnicalParser'

export interface AudioTechnicalItem {
  label: string
  value: string
}

export interface SongAudioAnalysis {
  /** 容器格式（MP3 / FLAC / M4A / OGG / WAV…） */
  format: string
  /** 命中的标签来源说明 */
  method: string
  /** 全部解析出的标签明细（含自定义标签） */
  tags: AudioTagEntry[]
  /** 规范字段字典（可与曲库元数据比对） */
  fields: Record<string, string | number>
  /** 文件与流技术信息 */
  technical: AudioTechnicalItem[]
  /** 从头部解析出的真实技术参数（可惰性回填曲库；解不出时字段缺省） */
  technicalParams: AudioTechnicalParams
  analyzedAt: number
  error?: string
}

/** 字节数格式化 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

/** 采样率格式化 */
export function formatSampleRate(hz?: number): string {
  return hz && hz > 0 ? `${(hz / 1000).toFixed(1)} kHz` : '—'
}

/** 码率格式化 */
export function formatBitrate(bps?: number): string {
  return bps && bps > 0 ? `${Math.round(bps / 1000)} kbps` : '—'
}

/** 时长格式化（秒 → mm:ss） */
export function formatDuration(seconds?: number): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return '--:--'
  const total = Math.round(seconds)
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

/**
 * 对单首歌曲执行全量标签分析。
 * 首选分段 IPC；旧环境 / 浏览器模式回退到 readAudioHeader(16KB)。
 */
export async function analyzeSongAudio(song: Song): Promise<SongAudioAnalysis> {
  const analyzedAt = Date.now()
  const technical: AudioTechnicalItem[] = []
  let read: {
    head: ArrayBuffer | null
    tail: ArrayBuffer | null
    fileSize: number
    mtimeMs: number
    method: string
  }

  try {
    const regions = await window.electronAPI?.readAudioTagRegions?.(song.path)
    read = regions
      ? {
          head: regions.head,
          tail: regions.tail,
          fileSize: regions.size,
          mtimeMs: regions.mtimeMs,
          method: '头 2MB + 尾 128KB 分段扫描',
        }
      : {
          head: await window.electronAPI?.readAudioHeader?.(song.path, 16384) ?? null,
          tail: null,
          fileSize: song.fileSize ?? 0,
          mtimeMs: song.fileMtime ?? 0,
          method: '头部 16KB 降级扫描',
        }
  } catch {
    return {
      format: '—', method: '头 2MB + 尾 128KB 分段扫描', tags: [], fields: {}, technical: [], technicalParams: {}, analyzedAt,
      error: '无法读取音频文件（文件不可读或超出授权目录）',
    }
  }

  const { head, tail, fileSize, mtimeMs, method } = read
  if (!head || head.byteLength === 0) {
    return {
      format: '—', method, tags: [], fields: {}, technical: [], technicalParams: {}, analyzedAt,
      error: '无法读取音频标签（文件不可读或超出授权目录）',
    }
  }

  const headBytes = new Uint8Array(head)
  const tailBytes = tail && tail.byteLength > 0 ? new Uint8Array(tail) : headBytes
  const headResult = parseAudioHeaderDetailed(headBytes, song.path)
  // 与扫描侧同口径：DSF / DFF / AIFF 的 ID3v2 在文件尾部，WAV / MKA 的标签也可能在尾部
  const tailResult = parseAudioTailDetailed(tailBytes, { searchId3v2: true, filePath: song.path })

  // 头部标签优先；尾部标签仅补足头部未解析出的字段
  const tags: AudioTagEntry[] = [...headResult.entries]
  const fields: Record<string, string | number> = { ...headResult.fields }
  for (const entry of tailResult.entries) {
    tags.push(entry)
    if (!(entry.field in fields)) fields[entry.field] = entry.value
  }

  const sources = Array.from(new Set(tags.map((t) => t.source)))
  const estimated = estimateDurationFromHeader(headBytes)
  const duration = song.duration > 0 ? song.duration : estimated ?? 0
  // 头部解析真实技术参数（不进入扫描链路；解不出时保留 undefined，UI 显示「—」）
  const technicalParams = parseAudioTechnical(headBytes, fileSize, duration, song.path)
  const bitrate = song.bitrate ?? technicalParams.bitrate
  const sampleRate = song.sampleRate ?? technicalParams.sampleRate

  technical.push(
    { label: '容器格式', value: headResult.format },
    { label: '分析范围', value: method },
    { label: '标签来源', value: sources.length > 0 ? sources.join(' + ') : '未发现标签' },
    { label: '文件大小', value: formatBytes(fileSize) },
    { label: '时长', value: formatDuration(duration) },
    { label: '码率', value: formatBitrate(bitrate) },
    { label: '采样率', value: formatSampleRate(sampleRate) },
    { label: '修改时间', value: mtimeMs > 0 ? new Date(mtimeMs).toLocaleString('zh-CN') : '—' },
  )

  return {
    format: headResult.format,
    method,
    tags,
    fields,
    technical,
    technicalParams,
    analyzedAt,
  }
}
