/**
 * mpv 时长探测测试
 *
 * 覆盖输出解析、正常批量探测、二进制缺失短路、超时 kill 与
 * MusicLibrary.estimateHeaderDurations 的 mpv 兜底衔接。
 */

import { describe, it, expect, vi, afterEach } from 'vitest'
import { EventEmitter } from 'events'
import type { ChildProcess } from 'child_process'
import {
  MPV_DURATION_MARK,
  parseMpvDurationOutput,
  probeDurationsWithMpv,
} from '@main/mpv/duration-probe'
import { MpvDurationCache } from '@main/mpv/duration-cache'
import { MusicLibrary } from '@/services/MusicLibrary'

function makeFakeChild(behavior: (child: EventEmitter & { stdout: EventEmitter; kill: ReturnType<typeof vi.fn> }) => void) {
  const child = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter
    kill: ReturnType<typeof vi.fn>
  }
  child.stdout = new EventEmitter()
  child.kill = vi.fn()
  behavior(child)
  return child as unknown as ChildProcess
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('parseMpvDurationOutput', () => {
  it('解析标记行的原始秒数，忽略其他日志行', () => {
    const out = `● Audio --aid=1\n${MPV_DURATION_MARK}123.456\nExiting... (End of file)\n`
    expect(parseMpvDurationOutput(out)).toBeCloseTo(123.456, 3)
  })

  it('缺少标记行 / 非正数 / 非数字返回 null', () => {
    expect(parseMpvDurationOutput('Exiting... (End of file)')).toBeNull()
    expect(parseMpvDurationOutput(`${MPV_DURATION_MARK}0`)).toBeNull()
    expect(parseMpvDurationOutput(`${MPV_DURATION_MARK}-3`)).toBeNull()
    expect(parseMpvDurationOutput(`${MPV_DURATION_MARK}NaN`)).toBeNull()
  })
})

describe('probeDurationsWithMpv', () => {
  it('为每个文件启动 mpv 并收集时长（并发受控、参数带 -- 分隔）', async () => {
    const calls: Array<{ cmd: string; args: string[] }> = []
    const spawn = vi.fn((cmd: string, args: string[]) => {
      calls.push({ cmd, args })
      const file = args[args.length - 1]
      const seconds = file.endsWith('.wma') ? '210.5' : '95.25'
      return makeFakeChild((child) => {
        queueMicrotask(() => {
          child.stdout.emit('data', `${MPV_DURATION_MARK}${seconds}\n`)
          child.emit('close', 0)
        })
      })
    })
    const result = await probeDurationsWithMpv(
      ['/music/a.wma', '/music/b.ape'],
      { binaryPath: '/fake/mpv', concurrency: 2, timeoutMs: 1000 },
      { spawn: spawn as never, exists: () => true },
    )
    expect(result).toEqual({ '/music/a.wma': 210.5, '/music/b.ape': 95.25 })
    expect(calls).toHaveLength(2)
    expect(calls[0].cmd).toBe('/fake/mpv')
    expect(calls[0].args).toContain('--no-config')
    expect(calls[0].args[calls[0].args.length - 2]).toBe('--')
    expect(calls[0].args.some((a) => a.startsWith('--term-playing-msg='))).toBe(true)
  })

  it('mpv 二进制缺失时直接返回空对象，不逐个启动进程', async () => {
    const spawn = vi.fn()
    const result = await probeDurationsWithMpv(
      ['/music/a.wma'],
      { binaryPath: '/missing/mpv' },
      { spawn: spawn as never, exists: () => false },
    )
    expect(result).toEqual({})
    expect(spawn).not.toHaveBeenCalled()
  })

  it('单文件超时会 kill 进程并跳过，不影响其他文件', async () => {
    const killCalls: Array<ReturnType<typeof vi.fn>> = []
    const spawn = vi.fn((_cmd: string, args: string[]) => {
      const file = args[args.length - 1]
      if (file.includes('.bad.')) {
        // 永不 close，模拟坏文件 / 卡死
        return makeFakeChild((child) => { killCalls.push(child.kill) })
      }
      return makeFakeChild((child) => {
        queueMicrotask(() => {
          child.stdout.emit('data', `${MPV_DURATION_MARK}42\n`)
          child.emit('close', 0)
        })
      })
    })
    const result = await probeDurationsWithMpv(
      ['/music/bad.bad.wma', '/music/ok.wma'],
      { binaryPath: '/fake/mpv', concurrency: 1, timeoutMs: 40 },
      { spawn: spawn as never, exists: () => true },
    )
    expect(result['/music/ok.wma']).toBe(42)
    expect(result['/music/bad.bad.wma']).toBeUndefined()
    expect(killCalls.length).toBe(1)
    expect(killCalls[0]).toHaveBeenCalledWith('SIGKILL')
  })
})

describe('probeDurationsWithMpv 的缓存集成', () => {
  /** 内存版 MpvDurationCache 依赖 */
  function makeCacheDeps() {
    const mtimes = new Map<string, number>()
    const writes: string[] = []
    const deps = {
      readFile: async () => {
        throw new Error('ENOENT')
      },
      writeFile: async (_p: string, data: string) => {
        writes.push(data)
      },
      statMtime: async (p: string) => mtimes.get(p) ?? null,
    }
    return { deps, mtimes, writes }
  }

  function makeSpawnReturning(seconds: string) {
    const spawn = vi.fn(() =>
      makeFakeChild((child) => {
        queueMicrotask(() => {
          child.stdout.emit('data', `${MPV_DURATION_MARK}${seconds}\n`)
          child.emit('close', 0)
        })
      }),
    )
    return spawn
  }

  it('缓存命中不再 spawn mpv，未命中探测后写回缓存', async () => {
    const { deps, mtimes } = makeCacheDeps()
    mtimes.set('/music/a.wma', 100)
    mtimes.set('/music/b.ape', 200)
    const cache = new MpvDurationCache('/data/cache.json', deps)
    const spawn = makeSpawnReturning('123.5')
    const depsProbe = { spawn: spawn as never, exists: () => true }

    const first = await probeDurationsWithMpv(
      ['/music/a.wma', '/music/b.ape'],
      { binaryPath: '/fake/mpv', cache },
      depsProbe,
    )
    expect(first).toEqual({ '/music/a.wma': 123.5, '/music/b.ape': 123.5 })
    expect(spawn).toHaveBeenCalledTimes(2)

    // 第二次探测：mtime 未变 → 全部命中，零 spawn
    const second = await probeDurationsWithMpv(
      ['/music/a.wma', '/music/b.ape'],
      { binaryPath: '/fake/mpv', cache },
      depsProbe,
    )
    expect(second).toEqual(first)
    expect(spawn).toHaveBeenCalledTimes(2)
    expect(cache.size()).toBe(2)

    // 文件被替换（mtime 变化）→ 该路径重探，其余仍命中
    spawn.mockClear()
    mtimes.set('/music/a.wma', 300)
    const third = await probeDurationsWithMpv(
      ['/music/a.wma', '/music/b.ape'],
      { binaryPath: '/fake/mpv', cache },
      depsProbe,
    )
    expect(third).toEqual({ '/music/a.wma': 123.5, '/music/b.ape': 123.5 })
    expect(spawn).toHaveBeenCalledTimes(1)
  })

  it('探测失败的文件不写缓存，下次仍会重试', async () => {
    const { deps, mtimes } = makeCacheDeps()
    mtimes.set('/music/bad.wma', 100)
    const cache = new MpvDurationCache('/data/cache.json', deps)
    // 永不输出标记行：探测失败
    const spawn = vi.fn(() =>
      makeFakeChild((child) => {
        queueMicrotask(() => child.emit('close', 0))
      }),
    )
    const result = await probeDurationsWithMpv(
      ['/music/bad.wma'],
      { binaryPath: '/fake/mpv', cache },
      { spawn: spawn as never, exists: () => true },
    )
    expect(result).toEqual({})
    expect(cache.size()).toBe(0)
    await probeDurationsWithMpv(
      ['/music/bad.wma'],
      { binaryPath: '/fake/mpv', cache },
      { spawn: spawn as never, exists: () => true },
    )
    expect(spawn).toHaveBeenCalledTimes(2)
  })

  it('无缓存时行为不变（兼容既有调用方）', async () => {
    const spawn = makeSpawnReturning('77')
    const result = await probeDurationsWithMpv(
      ['/music/a.wma'],
      { binaryPath: '/fake/mpv' },
      { spawn: spawn as never, exists: () => true },
    )
    expect(result).toEqual({ '/music/a.wma': 77 })
    expect(spawn).toHaveBeenCalledTimes(1)
  })
})

describe('MusicLibrary.estimateHeaderDurations 的 mpv 兜底', () => {
  it('头部估算不出的路径交给 probeMpvDurations，结果并入同一个 Map', async () => {
    const readAudioHeader = vi.fn(async () => null)
    const probeMpvDurations = vi.fn(async (paths: string[]) => ({ [paths[0]]: 321.5 }))
    vi.stubGlobal('window', { electronAPI: { readAudioHeader, probeMpvDurations } })
    const map = await MusicLibrary.estimateHeaderDurations(['/music/a.wma'])
    expect(readAudioHeader).toHaveBeenCalledWith('/music/a.wma', 16384)
    expect(probeMpvDurations).toHaveBeenCalledWith(['/music/a.wma'])
    expect(map.get('/music/a.wma')).toBeCloseTo(321.5, 3)
  })

  it('头部能估出的路径不再调用 mpv', async () => {
    // 44 字节最小 WAV 头：data 段 176400 字节 / byteRate 88200 = 2 秒
    const wav = new Uint8Array(44)
    wav.set(Uint8Array.from([0x52, 0x49, 0x46, 0x46]), 0)
    wav.set(Uint8Array.from([0x57, 0x41, 0x56, 0x45]), 8)
    wav.set(Uint8Array.from([0x66, 0x6d, 0x74, 0x20]), 12)
    wav.set(Uint8Array.from([0x64, 0x61, 0x74, 0x61]), 36)
    const dv = new DataView(wav.buffer)
    dv.setUint32(4, 36 + 176400, true)
    dv.setUint32(16, 16, true)
    dv.setUint32(24, 44100, true)
    dv.setUint32(28, 88200, true) // byteRate
    dv.setUint32(40, 176400, true)
    const readAudioHeader = vi.fn(async () => wav.buffer.slice(0))
    const probeMpvDurations = vi.fn(async () => ({}))
    vi.stubGlobal('window', { electronAPI: { readAudioHeader, probeMpvDurations } })
    const map = await MusicLibrary.estimateHeaderDurations(['/music/a.wav'])
    expect(map.get('/music/a.wav')).toBeCloseTo(2, 5)
    expect(probeMpvDurations).not.toHaveBeenCalled()
  })

  it('第二批扩容格式（WV / TAK / MPC / AC3 / DTS）头部推不出时长时交 mpv 兜底', async () => {
    const header = (magic: number[]) => {
      const arr = new Uint8Array(64)
      arr.set(magic)
      return arr.buffer
    }
    const headers: Record<string, ArrayBuffer> = {
      '/music/a.wv': header([0x77, 0x76, 0x70, 0x6b]),
      '/music/b.tak': header([0x74, 0x42, 0x61, 0x4b]),
      '/music/c.mpc': header([0x4d, 0x50, 0x43, 0x4b]),
      '/music/d.ac3': header([0x0b, 0x77]),
      '/music/e.dts': header([0x7f, 0xfe, 0x80, 0x01]),
    }
    const readAudioHeader = vi.fn(async (path: string) => headers[path] ?? null)
    const probeMpvDurations = vi.fn(async (paths: string[]) => {
      const out: Record<string, number> = {}
      paths.forEach((p, i) => { out[p] = 100 + i })
      return out
    })
    vi.stubGlobal('window', { electronAPI: { readAudioHeader, probeMpvDurations } })
    const paths = Object.keys(headers)
    const map = await MusicLibrary.estimateHeaderDurations(paths)
    expect(probeMpvDurations).toHaveBeenCalledWith(paths)
    paths.forEach((p, i) => {
      expect(map.get(p)).toBeCloseTo(100 + i, 3)
    })
    expect(map.size).toBe(paths.length)
  })
})
