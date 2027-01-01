/**
 * PCM WAV 解析（渲染层纯函数，无 DOM 依赖，单测可直接跑）
 *
 * 用途：主进程用 mpv 把任意受支持格式（WMA / APE / DSD / FLAC…）解码为
 * 48kHz 立体声 16bit PCM WAV 后，渲染层不经 decodeAudioData（Chromium 解不了
 * 部分容器）直接解析成 AudioBuffer 通道数据。
 *
 * 只支持本应用自产的 PCM WAV：fmt chunk（PCM / WAVE_FORMAT_EXTENSIBLE）+
 * data chunk；不支持压缩 WAV（ADPCM 等返回 null）。
 */

export interface PcmWavData {
  sampleRate: number
  channels: number
  /** 每声道采样帧数 */
  frameCount: number
  /** 每声道归一化到 [-1, 1] 的浮点样本（长度等于 frameCount） */
  channelData: Float32Array[]
}

const FMT_PCM = 1
const FMT_EXTENSIBLE = 0xfffe

function readU32LE(buf: Uint8Array, off: number): number {
  return (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0
}

function readU16LE(buf: Uint8Array, off: number): number {
  return buf[off] | (buf[off + 1] << 8)
}

function fourCC(buf: Uint8Array, off: number): string {
  return String.fromCharCode(buf[off], buf[off + 1], buf[off + 2], buf[off + 3])
}

/**
 * 解析 PCM WAV 字节为浮点通道数据；非 PCM / 结构异常 / 过大返回 null。
 * @param maxFrames 帧数上限（默认 30 分钟 @48kHz，防止畸形文件撑爆内存）
 */
export function parsePcmWav(bytes: Uint8Array, maxFrames = 48_000 * 60 * 30): PcmWavData | null {
  if (bytes.length < 44) return null
  if (fourCC(bytes, 0) !== 'RIFF' || fourCC(bytes, 8) !== 'WAVE') return null

  let fmtOff = -1
  let fmtSize = 0
  let dataOff = -1
  let dataSize = 0
  let off = 12
  while (off + 8 <= bytes.length) {
    const id = fourCC(bytes, off)
    const size = readU32LE(bytes, off + 4)
    const body = off + 8
    if (id === 'fmt ') {
      fmtOff = body
      fmtSize = size
    } else if (id === 'data') {
      dataOff = body
      // 截断的 data chunk（长度字段大于实际字节）按实际剩余数据取
      dataSize = Math.min(size, bytes.length - body)
      break
    }
    // chunk 按偶数字节对齐
    const next = body + size + (size & 1)
    if (next <= off) break
    off = next
  }
  if (fmtOff < 0 || dataOff < 0 || fmtSize < 16) return null

  let formatTag = readU16LE(bytes, fmtOff)
  const channels = readU16LE(bytes, fmtOff + 2)
  const sampleRate = readU32LE(bytes, fmtOff + 4)
  const blockAlign = readU16LE(bytes, fmtOff + 12)
  const bitsPerSample = readU16LE(bytes, fmtOff + 14)
  if (formatTag === FMT_EXTENSIBLE) {
    // 扩展格式：前 2 字节是子格式 GUID 的前 2 字节（1 = PCM）
    if (fmtSize >= 40) formatTag = readU16LE(bytes, fmtOff + 24)
  }
  if (formatTag !== FMT_PCM) return null
  if (channels < 1 || channels > 8) return null
  if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 384_000) return null
  if (bitsPerSample !== 16 && bitsPerSample !== 24 && bitsPerSample !== 32) return null
  if (blockAlign !== channels * (bitsPerSample / 8)) return null

  const frameCount = Math.floor(dataSize / blockAlign)
  if (frameCount <= 0 || frameCount > maxFrames) return null

  const channelData: Float32Array[] = []
  for (let c = 0; c < channels; c++) channelData.push(new Float32Array(frameCount))
  const bytesPerSample = bitsPerSample / 8

  for (let i = 0; i < frameCount; i++) {
    const framePos = dataOff + i * blockAlign
    for (let c = 0; c < channels; c++) {
      const p = framePos + c * bytesPerSample
      let sample: number
      if (bitsPerSample === 16) {
        // 有符号 16bit 小端
        const v = (bytes[p] | (bytes[p + 1] << 8)) << 16 >> 16
        sample = v / 32768
      } else if (bitsPerSample === 24) {
        const v = (bytes[p] | (bytes[p + 1] << 8) | (bytes[p + 2] << 16)) << 8 >> 8
        sample = v / 8388608
      } else {
        const v = (bytes[p] | (bytes[p + 1] << 8) | (bytes[p + 2] << 16) | (bytes[p + 3] << 24)) | 0
        sample = v / 2147483648
      }
      channelData[c][i] = sample
    }
  }
  return { sampleRate, channels, frameCount, channelData }
}
