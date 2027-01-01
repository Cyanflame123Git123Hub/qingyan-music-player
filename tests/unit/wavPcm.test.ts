/**
 * PCM WAV 解析测试
 *
 * 判别力：歌词短视频的原声改由 mpv 输出 PCM WAV 后自行解析；
 * 若扩展格式（WAVE_FORMAT_EXTENSIBLE）或 chunk 对齐处理错误，
 * 解析会失败或样本值错位 → 导出视频无声 / 爆音。
 */
import { describe, it, expect } from 'vitest'
import { parsePcmWav } from '@/utils/wavPcm'

function writeU32LE(arr: Uint8Array, off: number, v: number): void {
  arr[off] = v & 0xff
  arr[off + 1] = (v >>> 8) & 0xff
  arr[off + 2] = (v >>> 16) & 0xff
  arr[off + 3] = (v >>> 24) & 0xff
}
function writeU16LE(arr: Uint8Array, off: number, v: number): void {
  arr[off] = v & 0xff
  arr[off + 1] = (v >>> 8) & 0xff
}
function writeAscii(arr: Uint8Array, off: number, s: string): void {
  for (let i = 0; i < s.length; i++) arr[off + i] = s.charCodeAt(i)
}

/** 构造 16bit PCM WAV；extensible=true 时模拟 mpv 的 40 字节 fmt 扩展格式 */
function makeWav(
  channels: number,
  sampleRate: number,
  interleaved: Int16Array,
  options: { extensible?: boolean } = {},
): Uint8Array {
  const dataBytes = interleaved.length * 2
  const fmtSize = options.extensible ? 40 : 16
  const dataOff = 12 + 8 + fmtSize + 8
  const total = dataOff + dataBytes
  const out = new Uint8Array(total)
  writeAscii(out, 0, 'RIFF')
  writeU32LE(out, 4, total - 8)
  writeAscii(out, 8, 'WAVE')
  writeAscii(out, 12, 'fmt ')
  writeU32LE(out, 16, fmtSize)
  writeU16LE(out, 20, options.extensible ? 0xfffe : 1)
  writeU16LE(out, 22, channels)
  writeU32LE(out, 24, sampleRate)
  writeU32LE(out, 28, sampleRate * channels * 2)
  writeU16LE(out, 32, channels * 2)
  writeU16LE(out, 34, 16)
  if (options.extensible) {
    writeU16LE(out, 36, 22) // cbSize
    writeU16LE(out, 38, 16) // 有效位数
    writeU32LE(out, 40, 3) // channel mask
    writeU16LE(out, 44, 1) // 子格式 GUID 前 2 字节：PCM
    writeAscii(out, 48, 'GUID-REMAINDER')
  }
  writeAscii(out, dataOff - 8, 'data')
  writeU32LE(out, dataOff - 4, dataBytes)
  for (let i = 0; i < interleaved.length; i++) {
    writeU16LE(out, dataOff + i * 2, interleaved[i] & 0xffff)
  }
  return out
}

describe('parsePcmWav', () => {
  it('解析标准 16bit 立体声 PCM：通道分离且样本归一化正确', () => {
    const wav = makeWav(2, 48000, new Int16Array([32767, -32768, 16384, -16384]))
    const parsed = parsePcmWav(wav)
    expect(parsed).not.toBeNull()
    expect(parsed!.sampleRate).toBe(48000)
    expect(parsed!.channels).toBe(2)
    expect(parsed!.frameCount).toBe(2)
    expect(parsed!.channelData[0][0]).toBeCloseTo(32767 / 32768, 6)
    expect(parsed!.channelData[1][0]).toBe(-1)
    expect(parsed!.channelData[0][1]).toBeCloseTo(0.5, 6)
    expect(parsed!.channelData[1][1]).toBeCloseTo(-0.5, 6)
  })

  it('支持 mpv 输出的 WAVE_FORMAT_EXTENSIBLE 扩展格式', () => {
    const wav = makeWav(2, 48000, new Int16Array([100, -100]), { extensible: true })
    const parsed = parsePcmWav(wav)
    expect(parsed).not.toBeNull()
    expect(parsed!.sampleRate).toBe(48000)
    expect(parsed!.channelData[0][0]).toBeCloseTo(100 / 32768, 6)
    expect(parsed!.channelData[1][0]).toBeCloseTo(-100 / 32768, 6)
  })

  it('跳过 fmt 与 data 之间的未知 chunk（偶数字节对齐）', () => {
    const raw = makeWav(1, 44100, new Int16Array([1234]))
    // 在 fmt 后插入一个奇数长度的 LIST chunk（含 1 字节对齐填充）
    const fmtEnd = 12 + 8 + 16
    const list = new Uint8Array(8 + 5 + 1)
    writeAscii(list, 0, 'LIST')
    writeU32LE(list, 4, 5)
    writeAscii(list, 8, 'INFOx')
    const merged = new Uint8Array(raw.length + list.length)
    merged.set(raw.subarray(0, fmtEnd), 0)
    merged.set(list, fmtEnd)
    merged.set(raw.subarray(fmtEnd), fmtEnd + list.length)
    // 修正 RIFF 长度
    writeU32LE(merged, 4, merged.length - 8)
    const parsed = parsePcmWav(merged)
    expect(parsed).not.toBeNull()
    expect(parsed!.frameCount).toBe(1)
    expect(parsed!.channelData[0][0]).toBeCloseTo(1234 / 32768, 6)
  })

  it('data 长度字段超出实际字节时按实际剩余数据截断', () => {
    const wav = makeWav(1, 44100, new Int16Array([1, 2, 3]))
    // 篡改 data size 为 9999：解析应按实际剩余字节截断而不是越界读取
    const pos = String.fromCharCode(...wav).indexOf('data')
    writeU32LE(wav, pos + 4, 9999)
    const parsed = parsePcmWav(wav)
    expect(parsed).not.toBeNull()
    expect(parsed!.frameCount).toBe(3)
  })

  it('非 WAV / 压缩格式 / 截断头 / 非法通道数 返回 null', () => {
    expect(parsePcmWav(new Uint8Array(10))).toBeNull()
    const mp3 = new Uint8Array(100)
    writeAscii(mp3, 0, 'ID3\x03')
    expect(parsePcmWav(mp3)).toBeNull()
    const adpcm = makeWav(1, 44100, new Int16Array([1]))
    writeU16LE(adpcm, 20, 2) // 格式标签改为 ADPCM
    expect(parsePcmWav(adpcm)).toBeNull()
    const badChannels = makeWav(1, 44100, new Int16Array([1]))
    writeU16LE(badChannels, 22, 0)
    expect(parsePcmWav(badChannels)).toBeNull()
  })

  it('超过 maxFrames 上限返回 null（防止畸形长度撑爆内存）', () => {
    const wav = makeWav(1, 44100, new Int16Array([1, 2, 3, 4]))
    expect(parsePcmWav(wav, 3)).toBeNull()
    expect(parsePcmWav(wav, 4)).not.toBeNull()
  })
})
