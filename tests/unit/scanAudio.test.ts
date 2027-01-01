/**
 * 主进程目录扫描（scanAudio.ts）压力 / 稳定性测试
 *
 * 覆盖真实文件系统场景：
 * - 深层目录（8 层）：遍历完整、目录计数正确、不丢文件；
 * - 压力场景（数千文件 / 数十目录）：全量返回、进度单调、耗时记录；
 * - 单目录不可读（权限 / 断连）：只跳过该目录，不中断整次扫描；
 * - 超深目录（5000 层）：显式栈不爆调用栈；
 * - 让出事件循环：按 yieldEvery 分批松手，长扫描不阻塞主进程；
 * - 心跳节流：高频目录推进只按间隔上报，收尾必报最终数量。
 */

import { describe, it, expect, afterEach } from 'vitest'
import { mkdtemp, mkdir, writeFile, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import type { Dirent } from 'fs'
import { scanAudioFiles, AUDIO_EXTS } from '@main/scanAudio'

/** 本次测试创建的临时根目录（afterEach 统一清理） */
const tempRoots: string[] = []

async function makeTempRoot(prefix = 'scan-audio-'): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix))
  tempRoots.push(root)
  return root
}

afterEach(async () => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop()!
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => {})
  }
}, 120_000)

/** 构造注入用的 Dirent 替身（fake 目录树不需要真实磁盘） */
function dirent(name: string, kind: 'file' | 'dir'): Dirent {
  return {
    name,
    isDirectory: () => kind === 'dir',
    isFile: () => kind === 'file',
  } as unknown as Dirent
}

describe('AUDIO_EXTS 扩展名白名单', () => {
  it('覆盖 mp3/flac/wav/ogg/m4a/aac/wma/opus，且大小写不敏感由调用方 lowerCase 保证', () => {
    for (const ext of ['.mp3', '.flac', '.wav', '.ogg', '.m4a', '.aac', '.wma', '.opus']) {
      expect(AUDIO_EXTS.has(ext)).toBe(true)
    }
    expect(AUDIO_EXTS.has('.txt')).toBe(false)
    expect(AUDIO_EXTS.has('.jpg')).toBe(false)
  })
})

describe('scanAudioFiles 真实目录遍历', () => {
  it('8 层深层目录 + 非音频 + 空目录：音频全量返回，目录计数完整', async () => {
    const root = await makeTempRoot()
    // 逐层下钻 8 层，每层放 1 首音频；另放非音频与空目录干扰
    let dir = root
    const expected: string[] = []
    for (let depth = 1; depth <= 8; depth++) {
      dir = join(dir, `d${depth}`)
      await mkdir(dir)
      const audio = join(dir, `track-${depth}.mp3`)
      await writeFile(audio, 'x')
      expected.push(audio)
      await writeFile(join(dir, `note-${depth}.txt`), 'ignore')
    }
    // 空目录：不应贡献文件，但要计入已访问目录
    await mkdir(join(root, 'empty', 'nested'), { recursive: true })

    const result = await scanAudioFiles(root)

    expect(result.files.sort()).toEqual([...expected].sort())
    // root + d1..d8 + empty + empty/nested = 11
    expect(result.dirs).toBe(11)
    expect(result.failedDirs).toBe(0)
    expect(result.durationMs).toBeGreaterThanOrEqual(0)
  })

  it('压力：2400 首 + 30 个子目录 + 混合扩展名，全量返回且进度单调递增', async () => {
    const root = await makeTempRoot('scan-stress-')
    const expected: string[] = []
    const DIRS = 30
    const PER_DIR = 80
    const exts = ['.mp3', '.flac', '.wav', '.ogg', '.M4A']
    for (let d = 0; d < DIRS; d++) {
      const dir = join(root, `album-${d}`)
      await mkdir(dir)
      // 每目录额外混入 5 个非音频文件
      await Promise.all(
        Array.from({ length: 5 }, (_, i) => writeFile(join(dir, `cover-${i}.jpg`), 'x')),
      )
      const writes: Promise<void>[] = []
      for (let i = 0; i < PER_DIR; i++) {
        const file = join(dir, `song-${i}${exts[i % exts.length]}`)
        expected.push(file)
        writes.push(writeFile(file, 'x'))
      }
      await Promise.all(writes)
    }

    const progress: { files: number; dirs: number }[] = []
    const result = await scanAudioFiles(root, {
      onProgress: (p) => progress.push({ files: p.files, dirs: p.dirs }),
    })

    expect(result.files).toHaveLength(DIRS * PER_DIR)
    expect(result.files.sort()).toEqual([...expected].sort())
    expect(result.dirs).toBe(DIRS + 1)
    // 心跳：数量单调不减，且最后一次必为最终值（收尾强制上报）
    for (let i = 1; i < progress.length; i++) {
      expect(progress[i].files).toBeGreaterThanOrEqual(progress[i - 1].files)
    }
    expect(progress.length).toBeGreaterThan(0)
    expect(progress[progress.length - 1].files).toBe(DIRS * PER_DIR)
    // 压力指标落日志，便于回归对比（不参与断言）
    console.info(
      `[scanAudio] ${result.files.length} 首 / ${result.dirs} 目录 / ${result.durationMs}ms / ${progress.length} 次心跳`,
    )
  }, 120000)

  it('只收音频格式：封面 / 歌词 / 文档等非音频文件一律不进结果', async () => {
    const readdir = async (): Promise<Dirent[]> => [
      dirent('a.mp3', 'file'),
      dirent('b.FLAC', 'file'),
      dirent('cover.jpg', 'file'),
      dirent('a.lrc', 'file'),
      dirent('readme.txt', 'file'),
      dirent('mv.mp4', 'file'),
    ]
    const result = await scanAudioFiles('/mixed', {
      readdir,
      realpath: async (p) => p,
      yieldEvery: 10_000,
    })
    expect(result.files.map(posix).sort()).toEqual(['/mixed/a.mp3', '/mixed/b.FLAC'])
    // 非音频文件被忽略并计数（「只收音频」对用户可见）
    expect(result.skippedFiles).toBe(4)
  })

  it('CUE 分轨索引单独收集到 cues，不计入音频 files 与 skippedFiles', async () => {
    const readdir = async (): Promise<Dirent[]> => [
      dirent('a.flac', 'file'),
      dirent('album.cue', 'file'),
      dirent('ALBUM2.CUE', 'file'),
      dirent('cover.jpg', 'file'),
    ]
    const result = await scanAudioFiles('/cued', {
      readdir,
      realpath: async (p) => p,
      yieldEvery: 10_000,
    })
    expect(result.files.map(posix)).toEqual(['/cued/a.flac'])
    expect((result.cues ?? []).map(posix).sort()).toEqual(['/cued/ALBUM2.CUE', '/cued/album.cue'])
    expect(result.skippedFiles).toBe(1)
  })

  it('取消信号置位后提前收尾，返回已发现的部分结果', async () => {
    const signal = { cancelled: false }
    let visitedSub = ''
    const readdir = async (dir: string): Promise<Dirent[]> => {
      const d = posix(dir)
      if (d === '/root') {
        return Array.from({ length: 30 }, (_, i) => dirent(`sub${i}`, 'dir'))
      }
      // 进入第一个被弹出的子目录时用户点了取消
      visitedSub = d
      signal.cancelled = true
      return [dirent('a.mp3', 'file'), dirent('b.mp3', 'file')]
    }
    const result = await scanAudioFiles('/root', {
      readdir,
      realpath: async (p) => p,
      yieldEvery: 10_000,
      yieldToEventLoop: async () => {},
      signal,
    })
    expect(result.cancelled).toBe(true)
    expect(result.files.map(posix).sort()).toEqual([
      `${visitedSub}/a.mp3`,
      `${visitedSub}/b.mp3`,
    ])
    // 只访问了根与第一个子目录，剩余子目录未遍历
    expect(result.dirs).toBe(2)
  })

  it('系统 / 程序 / 回收站目录直接跳过，不遍历其中内容', async () => {
    const readdir = async (dir: string): Promise<Dirent[]> => {
      const d = posix(dir)
      if (d === '/lib') {
        return [
          dirent('Music', 'dir'),
          dirent('node_modules', 'dir'),
          dirent('System Volume Information', 'dir'),
          dirent('$RECYCLE.BIN', 'dir'),
          dirent('root.mp3', 'file'),
        ]
      }
      if (d === '/lib/Music') return [dirent('song.flac', 'file')]
      // 任何被跳过的目录都不应被读到；读到即证明排除规则失效
      return [dirent('leak.mp3', 'file')]
    }
    const result = await scanAudioFiles('/lib', {
      readdir,
      realpath: async (p) => p,
      yieldEvery: 10_000,
    })
    expect(result.files.map(posix).sort()).toEqual(['/lib/Music/song.flac', '/lib/root.mp3'])
    expect(result.skippedDirs).toBe(3)
    // 只访问了根与被允许的 Music
    expect(result.dirs).toBe(2)
  })

  it('根目录不存在时返回空结果而不是抛错', async () => {
    const root = await makeTempRoot()
    const result = await scanAudioFiles(join(root, 'not-exists'))
    expect(result.files).toEqual([])
    expect(result.dirs).toBe(1)
    expect(result.failedDirs).toBe(1)
  })
})

/** 注入用的 fake readdir 需要与平台无关地比较路径（join 在 Windows 产出反斜杠） */
function posix(p: string): string {
  return p.replace(/\\/g, '/')
}

describe('scanAudioFiles 稳定性（不可读目录 / 超深目录）', () => {
  it('子目录读取失败（EACCES）只跳过该目录，其余目录仍然扫描', async () => {
    const readdir = async (dir: string): Promise<Dirent[]> => {
      const d = posix(dir)
      if (d === '/root') return [dirent('ok', 'dir'), dirent('locked', 'dir')]
      if (d === '/root/ok') return [dirent('a.mp3', 'file'), dirent('b.flac', 'file')]
      const e = new Error('permission denied') as NodeJS.ErrnoException
      e.code = 'EACCES'
      throw e
    }
    const result = await scanAudioFiles('/root', {
      readdir,
      realpath: async (p) => p,
    })
    expect(result.files.map(posix).sort()).toEqual(['/root/ok/a.mp3', '/root/ok/b.flac'])
    expect(result.dirs).toBe(3)
    expect(result.failedDirs).toBe(1)
    // 错误详情必须点名具体路径与系统错误码，否则用户无法定位「为什么少扫了」
    expect(result.errors.map((e) => ({ ...e, path: posix(e.path) }))).toEqual([
      { path: '/root/locked', code: 'EACCES', message: 'permission denied' },
    ])
    expect(result.errorsTruncated).toBe(false)
    // 有目录读不到 = 结果不完整，调用方不能当作全量
    expect(result.complete).toBe(false)
  })

  it('错误详情超过上限时截断，但计数仍是全量', async () => {
    const FAILED = 60
    const readdir = async (dir: string): Promise<Dirent[]> => {
      const d = posix(dir)
      if (d === '/many') {
        return Array.from({ length: FAILED }, (_, i) => dirent(`locked${i}`, 'dir'))
      }
      const e = new Error(`cannot read ${d}`) as NodeJS.ErrnoException
      e.code = 'ENOTCONN'
      throw e
    }
    const result = await scanAudioFiles('/many', {
      readdir,
      realpath: async (p) => p,
      yieldEvery: 10_000,
    })
    expect(result.failedDirs).toBe(FAILED)
    // 上限 50 条：既保留足够定位信息，又不会把 IPC 载荷撑爆
    expect(result.errors).toHaveLength(50)
    expect(result.errors.every((e) => posix(e.path).startsWith('/many/locked'))).toBe(true)
    expect(result.errors.every((e) => e.code === 'ENOTCONN')).toBe(true)
    expect(result.errorsTruncated).toBe(true)
    expect(result.complete).toBe(false)
  })

  it('全部目录可读时 complete=true 且 errors 为空', async () => {
    const readdir = async (): Promise<Dirent[]> => [dirent('a.mp3', 'file')]
    const result = await scanAudioFiles('/ok', { readdir, realpath: async (p) => p })
    expect(result.errors).toEqual([])
    expect(result.errorsTruncated).toBe(false)
    expect(result.complete).toBe(true)
  })

  it('用户取消时 complete=false（已发现结果保留）', async () => {
    const signal = { cancelled: true }
    const readdir = async (): Promise<Dirent[]> => [dirent('a.mp3', 'file')]
    const result = await scanAudioFiles('/cancelled', { readdir, realpath: async (p) => p, signal })
    expect(result.cancelled).toBe(true)
    expect(result.complete).toBe(false)
  })

  it('5000 层嵌套目录不触发调用栈溢出（迭代式遍历）', async () => {
    const DEPTH = 5000
    const readdir = async (dir: string): Promise<Dirent[]> => {
      const d = posix(dir)
      if (d !== '/deep' && !d.startsWith('/deep/')) return []
      // 层级 = 路径段数 - 1（join 会把每层名字拼成完整路径）
      const level = d.split('/').filter(Boolean).length - 1
      if (level >= DEPTH) return [dirent('end.mp3', 'file')]
      return [dirent(String(level + 1), 'dir')]
    }
    const result = await scanAudioFiles('/deep', {
      readdir,
      realpath: async (p) => p,
      // 假树没有真实 I/O，跳过让出以保持测试快速
      yieldEvery: 10_000,
    })
    expect(result.files).toHaveLength(1)
    expect(posix(result.files[0]).endsWith('/end.mp3')).toBe(true)
    expect(result.dirs).toBe(DEPTH + 1)
    // 超长路径拼接本身耗时（O(n²) 字符量），全量并发跑时给足余量
  }, 60000)

  it('按 yieldEvery 分批让出事件循环（长扫描不独占主进程）', async () => {
    let yields = 0
    const readdir = async (): Promise<Dirent[]> =>
      Array.from({ length: 7 }, (_, i) => dirent(`t${i}.mp3`, 'file'))
    const result = await scanAudioFiles('/flat', {
      readdir,
      realpath: async (p) => p,
      yieldEvery: 2,
      yieldToEventLoop: async () => { yields++ },
    })
    expect(result.files).toHaveLength(7)
    // 7 首 / 每 2 首让出一次 = 3 次（第 7 首后不足一批）
    expect(yields).toBe(3)
  })
})

describe('scanAudioFiles 心跳节流', () => {
  it('时间窗内的目录推进不重复上报，但收尾强制上报最终数量', async () => {
    // 50 个平级目录，每个 1 首；now() 固定 → 只有首次与收尾两次上报
    const readdir = async (dir: string): Promise<Dirent[]> => {
      if (dir === '/root') {
        return Array.from({ length: 50 }, (_, i) => dirent(`sub${i}`, 'dir'))
      }
      return [dirent('one.mp3', 'file')]
    }
    const payloads: {
      files: number
      dirs: number
      skippedDirs: number
      failedDirs: number
      skippedFiles: number
      currentDir: string
    }[] = []
    const result = await scanAudioFiles('/root', {
      readdir,
      realpath: async (p) => p,
      now: () => 1000,
      progressIntervalMs: 200,
      yieldEvery: 10_000,
      onProgress: (p) => payloads.push(p),
    })

    expect(result.files).toHaveLength(50)
    // 首次上报 + 收尾强制上报（中间 49 次被节流）
    expect(payloads).toHaveLength(2)
    expect(payloads[payloads.length - 1]).toEqual({
      files: 50,
      dirs: 51,
      skippedDirs: 0,
      failedDirs: 0,
      skippedFiles: 0,
      currentDir: '/root',
    })
  })

  it('未提供 onProgress 时不因心跳逻辑报错', async () => {
    const readdir = async (): Promise<Dirent[]> => [dirent('a.mp3', 'file')]
    const result = await scanAudioFiles('/root', { readdir, realpath: async (p) => p })
    expect(result.files).toHaveLength(1)
  })
})
