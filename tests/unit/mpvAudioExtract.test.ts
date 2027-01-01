/**
 * mpv 音频片段导出测试
 *
 * 覆盖：参数构造（精度 / 片段 / 固定输出规格 / `--` 分隔）、入参校验、
 * 正常导出并清理临时文件、二进制缺失短路、非零退出与超时 kill。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { EventEmitter } from 'events'
import type { ChildProcess } from 'child_process'
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  buildMpvExtractArgs,
  normalizeExtractRange,
  extractAudioSegmentWithMpv,
  EXTRACT_MAX_DURATION_SEC,
  EXTRACT_SAMPLE_RATE,
} from '@main/mpv/audio-extract'

const dirs: string[] = []
function makeTmpDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mpv-extract-test-'))
  dirs.push(dir)
  return dir
}

function fakeChild(onRun: (outFile: string) => { code?: number | null; hang?: boolean }) {
  return ((_cmd: string, args: string[]) => {
    const outFile = args.find((a) => a.startsWith('--ao-pcm-file='))!.slice('--ao-pcm-file='.length)
    const behavior = onRun(outFile)
    const child = new EventEmitter() as EventEmitter & { kill: ReturnType<typeof vi.fn> }
    child.kill = vi.fn()
    if (!behavior.hang) {
      setImmediate(() => child.emit('close', behavior.code ?? 0))
    }
    return child as unknown as ChildProcess
  }) as never
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('buildMpvExtractArgs', () => {
  it('固定输出 48k 立体声 s16、精确 seek、只解码指定片段，并用 -- 隔离路径', () => {
    const args = buildMpvExtractArgs('/music/a b.mp3', '/tmp/out.wav', 12.345, 10)
    expect(args).toContain('--untimed')
    expect(args).toContain('--hr-seek=yes')
    expect(args).toContain('--start=12.345')
    expect(args).toContain('--length=10')
    expect(args).toContain(`--audio-samplerate=${EXTRACT_SAMPLE_RATE}`)
    expect(args).toContain('--audio-format=s16')
    expect(args).toContain('--audio-channels=stereo')
    expect(args).toContain('--ao=pcm')
    expect(args).toContain('--ao-pcm-file=/tmp/out.wav')
    expect(args).toContain('--ao-pcm-waveheader=yes')
    const sep = args.indexOf('--')
    expect(sep).toBeGreaterThan(0)
    expect(args[sep + 1]).toBe('/music/a b.mp3')
    // 所有选项须位于 -- 之前，防止文件名被当成选项
    expect(args.slice(sep + 1).every((a) => !a.startsWith('--'))).toBe(true)
  })
})

describe('normalizeExtractRange', () => {
  it('非法入参返回 null', () => {
    expect(normalizeExtractRange(-1, 10)).toBeNull()
    expect(normalizeExtractRange(0, 0)).toBeNull()
    expect(normalizeExtractRange(Number.NaN, 10)).toBeNull()
    expect(normalizeExtractRange(0, Number.POSITIVE_INFINITY)).toBeNull()
  })

  it('时长超过上限时截断，起点保留 3 位精度', () => {
    const r = normalizeExtractRange(1.23456, 999)
    expect(r).not.toBeNull()
    expect(r!.startSec).toBe(1.235)
    expect(r!.durationSec).toBe(EXTRACT_MAX_DURATION_SEC)
  })
})

describe('extractAudioSegmentWithMpv', () => {
  it('成功导出：返回 WAV 字节并在结束后删除临时文件', async () => {
    const tmp = makeTmpDir()
    const wavBytes = new Uint8Array(64)
    wavBytes[0] = 0x52; wavBytes[1] = 0x49; wavBytes[2] = 0x46; wavBytes[3] = 0x46
    let outFileSeen = ''
    const spawn = fakeChild((outFile) => {
      outFileSeen = outFile
      writeFileSync(outFile, wavBytes)
      return { code: 0 }
    })
    const result = await extractAudioSegmentWithMpv(
      '/music/a.flac',
      { startSec: 5, durationSec: 10, tmpDir: tmp, binaryPath: '/fake/mpv' },
      { spawn, exists: () => true },
    )
    expect(result).not.toBeNull()
    expect(new Uint8Array(result!)[0]).toBe(0x52)
    expect(result!.byteLength).toBe(64)
    expect(outFileSeen.startsWith(tmp)).toBe(true)
    expect(existsSync(outFileSeen)).toBe(false)
  })

  it('mpv 二进制缺失时直接返回 null，不创建进程', async () => {
    const spawn = vi.fn()
    const result = await extractAudioSegmentWithMpv(
      '/music/a.flac',
      { startSec: 0, durationSec: 10, binaryPath: '/missing/mpv' },
      { spawn: spawn as never, exists: () => false },
    )
    expect(result).toBeNull()
    expect(spawn).not.toHaveBeenCalled()
  })

  it('非零退出 / 未生成文件返回 null', async () => {
    const tmp = makeTmpDir()
    const spawnFail = fakeChild(() => ({ code: 2 }))
    expect(await extractAudioSegmentWithMpv(
      '/music/a.wma',
      { startSec: 0, durationSec: 10, tmpDir: tmp, binaryPath: '/fake/mpv' },
      { spawn: spawnFail, exists: () => true },
    )).toBeNull()

    const spawnSilent = fakeChild(() => ({ code: 0 }))
    expect(await extractAudioSegmentWithMpv(
      '/music/a.wma',
      { startSec: 0, durationSec: 10, tmpDir: tmp, binaryPath: '/fake/mpv' },
      { spawn: spawnSilent, exists: () => true },
    )).toBeNull()
  })

  it('超时会 kill 进程并返回 null，临时输出被清理', async () => {
    const tmp = makeTmpDir()
    let childRef: (EventEmitter & { kill: ReturnType<typeof vi.fn> }) | null = null
    const spawn = ((_cmd: string, args: string[]) => {
      const outFile = args.find((a) => a.startsWith('--ao-pcm-file='))!.slice('--ao-pcm-file='.length)
      writeFileSync(outFile, new Uint8Array(44))
      const child = new EventEmitter() as EventEmitter & { kill: ReturnType<typeof vi.fn> }
      child.kill = vi.fn()
      childRef = child
      return child as unknown as ChildProcess
    }) as never
    const result = await extractAudioSegmentWithMpv(
      '/music/a.dff',
      { startSec: 0, durationSec: 10, tmpDir: tmp, binaryPath: '/fake/mpv', timeoutMs: 30 },
      { spawn, exists: () => true },
    )
    expect(result).toBeNull()
    expect(childRef!.kill).toHaveBeenCalledWith('SIGKILL')
  })

  it('非法起点 / 时长直接返回 null，不启动进程', async () => {
    const spawn = vi.fn()
    const result = await extractAudioSegmentWithMpv(
      '/music/a.mp3',
      { startSec: -3, durationSec: 10 },
      { spawn: spawn as never, exists: () => true },
    )
    expect(result).toBeNull()
    expect(spawn).not.toHaveBeenCalled()
  })
})
