/**
 * E0.3 / F4 · 频谱支路单测
 *
 * 纯逻辑验证 FFT 频点映射、30fps 帧契约、time-pos 同步重对齐与关闭零开销，
 * 不依赖本机 mpv 二进制（真机实测见 scripts/mpv-e03-spike.cjs）。
 * F4 起解码由 mpv 编码模式（--of=s16le）承担，不再依赖随包 ffmpeg。
 */

import { describe, it, expect, vi } from 'vitest'
import { EventEmitter } from 'events'
import { SpectrumBridge, analyzePcmFrame, type SpectrumFrame } from '@main/mpv/SpectrumBridge'

class FakeStdout extends EventEmitter {
  paused = false
  pause(): void {
    this.paused = true
  }
  resume(): void {
    this.paused = false
  }
  isPaused(): boolean {
    return this.paused
  }
  pushPcm(samples: Int16Array): void {
    const buf = Buffer.alloc(samples.length * 2)
    samples.forEach((v, i) => buf.writeInt16LE(v, i * 2))
    this.emit('data', buf)
  }
}

class FakeDecoder extends EventEmitter {
  stdout = new FakeStdout()
  killed = false
  kill(): boolean {
    this.killed = true
    return true
  }
}

type SpawnFn = typeof import('child_process').spawn

function makeHarness() {
  const decoders: FakeDecoder[] = []
  let tickFn: (() => void) | null = null
  let timerCount = 0
  let clock = 100000
  const spawn = vi.fn((_bin: string, _args: string[]) => {
    const decoder = new FakeDecoder()
    decoders.push(decoder)
    return decoder as unknown as ReturnType<SpawnFn>
  })
  const bridge = new SpectrumBridge({
    mpvPath: 'mpv-stub',
    sampleRate: 22050,
    fps: 30,
    now: () => clock,
    spawn: spawn as unknown as SpawnFn,
    scheduleFn: (fn) => {
      tickFn = fn
      timerCount = 1
      return 1 as unknown as ReturnType<typeof setTimeout>
    },
    cancelFn: () => {
      timerCount = 0
    },
  })
  const tick = () => {
    if (!tickFn) throw new Error('定时器未启动')
    tickFn()
  }
  return {
    bridge,
    decoders,
    spawn,
    tick,
    getTimerCount: () => timerCount,
    advanceClock: (ms: number) => {
      clock += ms
    },
  }
}

function sinePcm(freq: number, sampleRate: number, count: number, amp = 0.4): Int16Array {
  const out = new Int16Array(count)
  for (let i = 0; i < count; i++) {
    out[i] = Math.round(Math.sin((2 * Math.PI * freq * i) / sampleRate) * amp * 32767)
  }
  return out
}

describe('analyzePcmFrame', () => {
  it('440Hz 正弦波在 22050Hz/256 下于 bin 5 附近出现峰值，输出契约 128/256', () => {
    const samples = sinePcm(440, 22050, 735)
    const { frequency, waveform } = analyzePcmFrame(samples, 256)
    expect(frequency).toBeInstanceOf(Uint8Array)
    expect(frequency.length).toBe(128)
    expect(waveform.length).toBe(256)
    let peak = 0
    for (let i = 1; i < frequency.length; i++) if (frequency[i] > frequency[peak]) peak = i
    expect(peak).toBeGreaterThanOrEqual(4)
    expect(peak).toBeLessThanOrEqual(6)
    expect(frequency[peak]).toBeGreaterThan(180)
    expect(Math.min(...waveform)).toBeLessThan(128)
    expect(Math.max(...waveform)).toBeGreaterThan(128)
  })

  it('静音输入不产生虚假频谱峰值', () => {
    const { frequency, waveform } = analyzePcmFrame(new Int16Array(735), 256)
    expect(Math.max(...frequency)).toBe(0)
    expect([...waveform].every((v) => v === 128)).toBe(true)
  })
})

describe('SpectrumBridge（按需频谱支路）', () => {
  it('启动 mpv 解码支路并按 30fps 输出帧，stop 后进程与定时器清零', () => {
    const h = makeHarness()
    const frames: SpectrumFrame[] = []
    let time = 1.25
    h.bridge.onFrame((f) => frames.push(f))
    h.bridge.start('/allowed/a.wav', () => time)

    const [bin, args] = h.spawn.mock.calls[0]
    expect(bin).toBe('mpv-stub')
    // F4：mpv 编码模式输出裸 s16le PCM 到 stdout，参数与旧 ffmpeg 支路同口径
    expect(args).toContain('--start=1.250')
    expect(args).toContain('--of=s16le')
    expect(args).toContain('--oac=pcm_s16le')
    expect(args).toContain('--o=-')
    expect(args).toContain('--audio-samplerate=22050')
    expect(args).toContain('--audio-channels=1')
    expect(args[args.length - 1]).toBe('/allowed/a.wav')
    expect(args.join(' ')).not.toContain('ffmpeg')
    expect(h.getTimerCount()).toBe(1)

    // 缓冲不足时发 inactive 帧，尺寸仍对齐契约
    time += 1 / 30
    h.advanceClock(33)
    h.tick()
    expect(frames[0].active).toBe(false)
    expect(frames[0].frequency.length).toBe(128)
    expect(frames[0].waveform.length).toBe(256)

    h.decoders[0].stdout.pushPcm(sinePcm(440, 22050, 735))
    time += 1 / 30
    h.advanceClock(33)
    h.tick()
    expect(frames[1].active).toBe(true)
    expect(Math.max(...frames[1].frequency)).toBeGreaterThan(180)
    expect(frames[1].time).toBeCloseTo(1.3167, 3)

    h.bridge.stop()
    expect(h.decoders[0].killed).toBe(true)
    expect(h.getTimerCount()).toBe(0)
    expect(h.bridge.isRunning).toBe(false)
  })

  it('与主实例 time-pos 偏差超阈值时重启支路重对齐，并杀掉旧解码器', () => {
    const h = makeHarness()
    let time = 10
    h.bridge.start('/allowed/b.wav', () => time)
    h.decoders[0].stdout.pushPcm(sinePcm(440, 22050, 735))
    h.tick() // 消费 735 样本，预期位置 ≈ 10.033

    time = 25 // 主实例 seek 到 25s
    h.tick()
    h.tick()
    expect(h.spawn).toHaveBeenCalledTimes(2)
    expect(h.decoders[0].killed).toBe(true)
    expect(h.spawn.mock.calls[1][1]).toContain('--start=25.000')
    h.bridge.stop()
  })

  it('暂停（time-pos 停滞）时发 inactive 帧且不重启解码支路', () => {
    const h = makeHarness()
    h.bridge.start('/allowed/c.wav', () => 3)
    h.decoders[0].stdout.pushPcm(sinePcm(440, 22050, 735 * 20))
    for (let i = 0; i < 20; i++) {
      h.advanceClock(33)
      h.tick()
    }
    expect(h.spawn).toHaveBeenCalledTimes(1)
    expect(h.decoders[0].killed).toBe(false)
    h.bridge.stop()
  })
})
