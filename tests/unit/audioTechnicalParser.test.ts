/**
 * L8：音频容器技术参数惰性解析单测（WAV / FLAC / MP3 / MP4 / OGG + mpv 参数）
 */
import { describe, it, expect } from 'vitest'
import { parseAudioTechnical, sampleRateFromMpvParams } from '@/utils/audioTechnicalParser'

const u32le = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff]
const u32be = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]
const str = (s: string) => Array.from(s, (c) => c.charCodeAt(0))

function wavFixture(): Uint8Array {
  return new Uint8Array([
    ...str('RIFF'), ...u32le(400), ...str('WAVE'),
    ...str('fmt '), ...u32le(16),
    1, 0, 2, 0, ...u32le(44100), ...u32le(176400), 4, 0, 16, 0,
  ])
}

function flacFixture(): Uint8Array {
  const d = new Uint8Array(42)
  d.set(str('fLaC'), 0)
  d[4] = 0x00; d[5] = 0; d[6] = 0; d[7] = 34
  const rate = 44100
  d[18] = (rate >> 12) & 0xff
  d[19] = (rate >> 4) & 0xff
  d[20] = ((rate & 0x0f) << 4) | ((2 - 1) << 1)
  d[21] = 0x02 // totalSamples 高位（88200 = 0x15870）
  d[22] = 0x00; d[23] = 0x01; d[24] = 0x58; d[25] = 0x70
  return d
}

function mp3Fixture(): Uint8Array {
  // MPEG1 Layer III / 128kbps（bitrate index=8）/ 44.1kHz；入口要求头部至少 12 字节，帧头后补零占位
  return new Uint8Array([0xff, 0xfb, 0x80, 0x00, 0, 0, 0, 0, 0, 0, 0, 0])
}

function mp4Fixture(): Uint8Array {
  // ISO BMFF 全部字段为大端；mdhd v0 body = 24 字节（含 language + pre_defined）
  const mdhd = new Uint8Array([
    ...u32be(32), ...str('mdhd'),
    0, 0, 0, 0, // version + flags
    0, 0, 0, 0, // creation_time
    0, 0, 0, 0, // modification_time
    ...u32be(48000), ...u32be(96000), // timescale / duration
    0, 0, 0, 0, // language + pre_defined
  ])
  const box = (name: string, children: Uint8Array) => {
    const out = new Uint8Array(8 + children.length)
    out.set(u32be(out.length), 0)
    out.set(str(name), 4)
    out.set(children, 8)
    return out
  }
  const ftyp = new Uint8Array([...u32be(16), ...str('ftyp'), ...str('M4A '), 0, 0, 0, 0])
  const moov = box('moov', box('trak', box('mdia', mdhd)))
  const out = new Uint8Array(ftyp.length + moov.length)
  out.set(ftyp, 0)
  out.set(moov, ftyp.length)
  return out
}

function oggFixture(): Uint8Array {
  const payload = new Uint8Array(30)
  payload[0] = 1
  payload.set(str('vorbis'), 1)
  payload[11] = 2 // channels
  payload.set(u32le(48000), 12)
  payload.set(u32le(0), 16)
  payload.set(u32le(192000), 20) // bitrate nominal
  const d = new Uint8Array(28 + payload.length)
  d.set(str('OggS'), 0)
  d[26] = 1
  d[27] = payload.length
  d.set(payload, 28)
  return d
}

function opusFixture(): Uint8Array {
  const payload = new Uint8Array(19)
  payload.set(str('OpusHead'), 0)
  payload[8] = 1 // version
  payload[9] = 2 // channels
  payload.set(u32le(48000), 12) // input sample rate（输出固定 48kHz）
  const d = new Uint8Array(28 + payload.length)
  d.set(str('OggS'), 0)
  d[26] = 1
  d[27] = payload.length
  d.set(payload, 28)
  return d
}

describe('parseAudioTechnical', () => {
  it('WAV fmt 解析采样率、码率与声道', () => {
    expect(parseAudioTechnical(wavFixture(), 1764000, 10, 'a.wav')).toEqual({
      sampleRate: 44100, bitrate: 176400 * 8, channels: 2,
    })
  })

  it('FLAC STREAMINFO 解析并按文件时长估算码率', () => {
    const r = parseAudioTechnical(flacFixture(), 882000, 0, 'a.flac')
    expect(r.sampleRate).toBe(44100)
    expect(r.channels).toBe(2)
    expect(r.bitrate).toBeGreaterThan(0)
  })

  it('MP3 帧头解析 128kbps / 44.1kHz', () => {
    expect(parseAudioTechnical(mp3Fixture(), 160000, 10, 'a.mp3')).toEqual({
      sampleRate: 44100, bitrate: 128000, channels: 2,
    })
  })

  it('MP4 mdhd timescale 解析采样率并按文件大小估算码率', () => {
    const r = parseAudioTechnical(mp4Fixture(), 192000, 0, 'a.m4a')
    expect(r.sampleRate).toBe(48000)
    expect(r.bitrate).toBe(768000) // 192000*8/2
  })

  it('Ogg Vorbis 识别头解析采样率与标称码率', () => {
    const r = parseAudioTechnical(oggFixture(), 240000, 10, 'a.ogg')
    expect(r.sampleRate).toBe(48000)
    expect(r.bitrate).toBe(192000)
    expect(r.channels).toBe(2)
  })

  it('Ogg Opus 识别头解析声道并按文件时长估算码率', () => {
    const r = parseAudioTechnical(opusFixture(), 240000, 10, 'a.opus')
    expect(r.sampleRate).toBe(48000)
    expect(r.channels).toBe(2)
    expect(r.bitrate).toBe(192000)
  })

  it('未知/截断头部不填假值', () => {
    expect(parseAudioTechnical(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]), 100, 1, 'a.mp3'))
      .toEqual({})
  })
})

describe('sampleRateFromMpvParams', () => {
  it('提取合法采样率并过滤异常值', () => {
    expect(sampleRateFromMpvParams({ samplerate: 48000 })).toBe(48000)
    expect(sampleRateFromMpvParams({ samplerate: '44100' })).toBe(44100)
    expect(sampleRateFromMpvParams({ samplerate: 0 })).toBeUndefined()
    expect(sampleRateFromMpvParams({ samplerate: 999999 })).toBeUndefined()
    expect(sampleRateFromMpvParams(null)).toBeUndefined()
  })
})

describe('FLAC 技术参数边界', () => {
  it('总采样数超过 2^31（d[22] >= 0x80）时码率仍为正数而非有符号位移负值', () => {
    const flac = flacFixture()
    flac[22] = 0x80 // 36 位总采样数高位越过 31 位符号边界
    const r = parseAudioTechnical(flac, 500 * 1024 * 1024, 0, 'long.flac')
    expect(r.sampleRate).toBe(44100)
    expect(r.channels).toBe(2)
    expect(r.bitrate).toBeGreaterThan(0)
  })

  it('ID3v2 前缀 FLAC 跳过前缀后仍能解析采样率/声道/码率', () => {
    const id3 = new Uint8Array(30)
    id3.set(str('ID3'), 0)
    id3[3] = 3
    id3[6] = 0; id3[7] = 0; id3[8] = 0; id3[9] = 20 // syncsafe tagSize = 20
    const data = new Uint8Array(id3.length + flacFixture().length)
    data.set(id3, 0)
    data.set(flacFixture(), id3.length)
    const r = parseAudioTechnical(data, 1000000, 0, 'prefixed.flac')
    expect(r.sampleRate).toBe(44100)
    expect(r.channels).toBe(2)
    expect(r.bitrate).toBeGreaterThan(0)
  })
})
