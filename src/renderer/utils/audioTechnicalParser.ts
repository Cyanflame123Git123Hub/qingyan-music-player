/**
 * audioTechnicalParser - 音频容器技术参数惰性解析（纯函数）
 *
 * 仅由「歌曲详情分析」与「播放回填」触发，不进入曲库扫描链路（扫描 0 新增 I/O）。
 * 从文件头字节解析采样率 / 码率 / 声道；解不出时保持 undefined，UI 显示「—」，不填假值。
 */

import { skipLeadingId3v2ForFlac } from '../../shared/flac-metadata'

export interface AudioTechnicalParams {
  sampleRate?: number
  bitrate?: number
  channels?: number
}

/** 从 mpv `audio-params` 提取真实采样率（解码后值优先于头部解析） */
export function sampleRateFromMpvParams(params: Record<string, unknown> | null | undefined): number | undefined {
  const raw = params?.samplerate
  const hz = typeof raw === 'number' ? raw : Number(raw)
  return Number.isFinite(hz) && hz >= 8000 && hz <= 384000 ? Math.round(hz) : undefined
}

const COMMON_SAMPLE_RATES = new Set([
  8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100,
  48000, 64000, 88200, 96000, 176400, 192000,
])

const u16 = (d: Uint8Array, p: number) => d[p] | (d[p + 1] << 8)
const u32 = (d: Uint8Array, p: number) =>
  ((d[p] | (d[p + 1] << 8) | (d[p + 2] << 16) | (d[p + 3] << 24)) >>> 0)
/** 大端无符号 32 位（ISO BMFF / MP4 的 box size、mdhd 字段均为大端） */
const u32be = (d: Uint8Array, p: number) =>
  (((d[p] << 24) | (d[p + 1] << 16) | (d[p + 2] << 8) | d[p + 3]) >>> 0)
const fourCC = (d: Uint8Array, p: number) =>
  String.fromCharCode(d[p], d[p + 1], d[p + 2], d[p + 3])
/** 读取定长 ASCII 标识（用于 6 字符 vorbis / 8 字符 OpusHead 等） */
const asciiAt = (d: Uint8Array, p: number, len: number): string => {
  let out = ''
  for (let i = 0; i < len; i++) out += String.fromCharCode(d[p + i])
  return out
}

function estimateBitrate(fileSize: number, duration: number): number | undefined {
  if (fileSize > 0 && Number.isFinite(duration) && duration > 0) {
    return Math.round((fileSize * 8) / duration)
  }
  return undefined
}

/** WAV RIFF fmt chunk */
function parseWav(d: Uint8Array): AudioTechnicalParams {
  if (fourCC(d, 8) !== 'WAVE') return {}
  let pos = 12
  while (pos + 8 <= d.length) {
    const id = fourCC(d, pos)
    const size = u32(d, pos + 4)
    if (id === 'fmt ' && pos + 24 <= d.length && size >= 16) {
      const channels = u16(d, pos + 10)
      const sampleRate = u32(d, pos + 12)
      const byteRate = u32(d, pos + 16)
      return {
        sampleRate: sampleRate > 0 ? sampleRate : undefined,
        bitrate: byteRate > 0 ? byteRate * 8 : undefined,
        channels: channels > 0 ? channels : undefined,
      }
    }
    pos += 8 + size + (size % 2)
  }
  return {}
}

/** FLAC STREAMINFO（固定为首个 metadata block，type 0，长度 34） */
function parseFlac(d: Uint8Array, fileSize: number): AudioTechnicalParams {
  if (d.length < 34 || (d[4] & 0x7f) !== 0) return {}
  const sampleRate = (d[18] << 12) | (d[19] << 4) | (d[20] >> 4)
  const channels = ((d[20] >> 1) & 7) + 1
  // d[22] 必须用无符号乘法：>= 0x80 时 `<< 24` 会变成负数（约 13.5 小时 @44.1kHz 即触发）
  const totalSamples = ((d[21] & 0x0f) * 0x100000000) + (d[22] * 0x1000000) +
    (d[23] << 16) + (d[24] << 8) + d[25]
  const duration = sampleRate > 0 && totalSamples > 0 ? totalSamples / sampleRate : 0
  return {
    sampleRate: sampleRate > 0 ? sampleRate : undefined,
    bitrate: estimateBitrate(fileSize, duration),
    channels,
  }
}

const MP3_BITRATES: Record<string, number[]> = {
  // MPEG1 Layer1 / Layer2 / Layer3 (kbps)
  '1_1': [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448, 0],
  '1_2': [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 0],
  '1_3': [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0],
  // MPEG2 / MPEG2.5 Layer1 / Layer2+3
  '2_1': [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256, 0],
  '2_2': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0],
}
const MP3_SAMPLE_RATES: Record<number, number[]> = {
  3: [44100, 48000, 32000], // MPEG1
  2: [22050, 24000, 16000], // MPEG2
  0: [11025, 12000, 8000],  // MPEG2.5
}

/** MP3 帧头（跳过 ID3v2 后搜索首个合法帧同步） */
function parseMp3(d: Uint8Array): AudioTechnicalParams {
  let start = 0
  if (d.length >= 10 && d[0] === 0x49 && d[1] === 0x44 && d[2] === 0x33) {
    const size = ((d[6] & 0x7f) << 21) | ((d[7] & 0x7f) << 14) | ((d[8] & 0x7f) << 7) | (d[9] & 0x7f)
    start = 10 + size
  }
  // 限制搜索窗口：16KB 足够覆盖 ID3v2 后紧邻首帧
  const limit = Math.min(d.length - 4, start + 16384)
  for (let i = start; i <= limit; i++) {
    if (d[i] !== 0xff || (d[i + 1] & 0xe0) !== 0xe0) continue
    const verBits = (d[i + 1] >> 3) & 3
    const layerBits = (d[i + 1] >> 1) & 3
    const brIdx = (d[i + 2] >> 4) & 0x0f
    const srIdx = (d[i + 2] >> 2) & 0x03
    if (verBits === 1 || layerBits === 0 || brIdx === 0 || brIdx === 15 || srIdx === 3) continue
    const srTable = MP3_SAMPLE_RATES[verBits]
    const sampleRate = srTable?.[srIdx]
    const group = verBits === 3 ? '1' : '2'
    const layer = layerBits === 3 ? '1' : '2'
    const bitrateKbps = MP3_BITRATES[`${group}_${layer}`]?.[brIdx]
    if (!sampleRate || !bitrateKbps) continue
    return { sampleRate, bitrate: bitrateKbps * 1000, channels: (d[i + 3] & 0xc0) === 0xc0 ? 1 : 2 }
  }
  return {}
}

/** MP4/M4A：递归遍历 moov 下的 mdhd 取 timescale（音频轨常见采样率），按文件大小/时长估码率 */
function parseMp4(d: Uint8Array, fileSize: number): AudioTechnicalParams {
  let found: AudioTechnicalParams = {}
  const walk = (start: number, end: number, depth: number) => {
    if (depth > 6) return
    let pos = start
    while (pos + 8 <= end) {
      let size = u32be(d, pos)
      let header = 8
      if (size === 1) {
        if (pos + 16 > end) return
        const hi = u32be(d, pos + 8)
        size = hi * 0x100000000 + u32be(d, pos + 12)
        header = 16
      } else if (size === 0) {
        size = end - pos
      }
      if (size < header || pos + size > end) return
      const type = fourCC(d, pos + 4)
      const body = pos + header
      const bodyEnd = pos + size
      if (type === 'mdhd' && bodyEnd - body >= 24) {
        const version = d[body]
        const bodyLen = bodyEnd - body
        const timescale = version === 1 ? (bodyLen >= 32 ? u32be(d, body + 20) : 0) : u32be(d, body + 12)
        const dur = version === 1
          ? (bodyLen >= 32 ? u32be(d, body + 24) * 0x100000000 + u32be(d, body + 28) : 0)
          : u32be(d, body + 16)
        if (COMMON_SAMPLE_RATES.has(timescale)) {
          const seconds = timescale > 0 && dur > 0 && dur < 0x7fffffff ? dur / timescale : 0
          found = { sampleRate: timescale, bitrate: estimateBitrate(fileSize, seconds) }
        }
      } else if (type === 'moov' || type === 'trak' || type === 'mdia') {
        walk(body, bodyEnd, depth + 1)
      }
      pos += size
    }
  }
  walk(0, d.length, 0)
  return found
}

/** OGG Vorbis / Opus 识别头 */
function parseOgg(d: Uint8Array, fileSize: number, duration: number): AudioTechnicalParams {
  if (d.length < 36 || fourCC(d, 0) !== 'OggS') return {}
  const payload = 28
  if (d[payload] === 1 && asciiAt(d, payload + 1, 6) === 'vorbis') {
    const channels = d[payload + 11]
    const sampleRate = u32(d, payload + 12)
    const bitrateNominal = u32(d, payload + 20)
    return {
      sampleRate: sampleRate > 0 ? sampleRate : undefined,
      bitrate: bitrateNominal > 0 ? bitrateNominal : estimateBitrate(fileSize, duration),
      channels: channels > 0 ? channels : undefined,
    }
  }
  // OpusHead 位于 Ogg 页 payload 起始；Opus 解码输出采样率固定 48kHz
  if (d.length >= payload + 19 && asciiAt(d, payload, 8) === 'OpusHead') {
    const channels = d[payload + 9]
    return {
      sampleRate: 48000,
      bitrate: estimateBitrate(fileSize, duration),
      channels: channels > 0 ? channels : undefined,
    }
  }
  return {}
}

/**
 * 从文件头部字节解析音频技术参数。
 * @param head 文件头（详情分析为头 2MB，降级为 16KB）
 * @param fileSize 文件总字节数（用于估算 CBR/容器平均码率）
 * @param duration 已知时长（秒，可为 0）
 * @param filePath 路径（按扩展名兜底分发）
 */
export function parseAudioTechnical(
  rawHead: Uint8Array,
  fileSize: number,
  duration: number,
  filePath: string,
): AudioTechnicalParams {
  if (rawHead.length < 12) return {}
  // ID3v2 前缀 FLAC：先跳过前缀再判魔数
  const head = skipLeadingId3v2ForFlac(rawHead)
  const ext = filePath.toLowerCase().split('.').pop() ?? ''
  if (fourCC(head, 0) === 'RIFF') return parseWav(head)
  if (fourCC(head, 0) === 'fLaC') return parseFlac(head, fileSize)
  if (fourCC(head, 0) === 'OggS') return parseOgg(head, fileSize, duration)
  if (head[0] === 0x00 && head[1] === 0x00 && head[2] === 0x00 && fourCC(head, 4) === 'ftyp') {
    return parseMp4(head, fileSize)
  }
  if (fourCC(head, 0) === 'ID3' || head[0] === 0xff) return parseMp3(head)
  switch (ext) {
    case 'mp3': return parseMp3(head)
    case 'flac': return parseFlac(head, fileSize)
    case 'm4a': case 'm4b': case 'mp4': case 'm4p': return parseMp4(head, fileSize)
    case 'ogg': case 'oga': case 'opus': return parseOgg(head, fileSize, duration)
    default: return {}
  }
}
