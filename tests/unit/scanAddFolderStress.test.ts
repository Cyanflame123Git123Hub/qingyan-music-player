/**
 * 「添加目录扫描」压力 / 稳定测试（真实文件系统）
 *
 * 覆盖四个维度，对应用户实际点「+ 添加文件夹」后主进程遍历链路的风险：
 * 1. 规模：4000 音频 + 2000 非音频 + 多层目录 → 结果完整、耗时可控；
 * 2. 稳定：同一目录连续扫描 3 次结果完全一致（无累积、无丢失，可安全重复入库）；
 * 3. 响应：取消信号在遍历中途生效，返回部分结果且必为全集子集；
 * 4. 排除：node_modules 等目录被跳过，其中的音频不得入库。
 *
 * 注：不走 mock，直接读真实临时目录，才能覆盖 realpath / opendir / 让出点等真实行为。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtemp, mkdir, writeFile, rm, readdir } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { scanAudioFiles } from '@main/scanAudio'

/** 音频文件数：8 个专辑目录 × 10 个子目录 × 50 首 */
const AUDIO_TOTAL = 8 * 10 * 50
/** 非音频文件数（封面 / 歌词 / 文档）：每个子目录 25 个 */
const NON_AUDIO_TOTAL = 8 * 10 * 25
/** 被排除目录内的音频数（node_modules / .git） */
const EXCLUDED_AUDIO = 100

let root = ''

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'qy-scan-stress-'))
  // 按子目录分批并发落盘：6000 次串行 writeFile 在全量并行单测下会拖过 hook 超时
  for (let album = 0; album < 8; album++) {
    for (let disc = 0; disc < 10; disc++) {
      const dir = join(root, `album-${album}`, `disc-${disc}`)
      await mkdir(dir, { recursive: true })
      await Promise.all([
        ...Array.from({ length: 50 }, (_, i) => writeFile(join(dir, `track-${i}.mp3`), '')),
        ...Array.from({ length: 25 }, (_, i) => {
          const ext = i % 3 === 0 ? 'jpg' : i % 3 === 1 ? 'lrc' : 'txt'
          return writeFile(join(dir, `asset-${i}.${ext}`), '')
        }),
      ])
    }
  }
  // 排除目录：node_modules / .git 内的音频一律不收录
  const excludedDirs = [join(root, 'node_modules', 'pkg'), join(root, '.git')]
  for (const dir of excludedDirs) {
    await mkdir(dir, { recursive: true })
    await Promise.all(
      Array.from({ length: EXCLUDED_AUDIO / excludedDirs.length }, (_, i) =>
        writeFile(join(dir, `vendored-${i}.wav`), '')),
    )
  }
}, 120_000)

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
}, 120_000)

describe('添加目录扫描压力 / 稳定', () => {
  it('4000 音频 + 2000 非音频：一次遍历结果完整且耗时可控', async () => {
    const result = await scanAudioFiles(root, { progressIntervalMs: 1000 })
    expect(result.files).toHaveLength(AUDIO_TOTAL)
    expect(result.cancelled).toBe(false)
    // 非音频只计数不入库，且排除目录内的音频被跳过
    expect(result.skippedFiles).toBe(NON_AUDIO_TOTAL)
    expect(result.skippedDirs).toBeGreaterThanOrEqual(2)
    expect(result.files.some((f) => /node_modules|\.git/.test(f))).toBe(false)
    // 只做「宽松上限」：真实机器磁盘差异大，这里防的是算法级退化（如 O(N²)）
    expect(result.durationMs).toBeLessThan(30_000)
  }, 120_000)

  it('连续扫描 3 次结果完全一致（稳定可重复入库）', async () => {
    const runs = []
    for (let i = 0; i < 3; i++) {
      runs.push(await scanAudioFiles(root, { progressIntervalMs: 1000 }))
    }
    const fingerprints = runs.map((r) => [...r.files].sort().join('|'))
    // 同一目录三次遍历：文件集合、非音频计数、跳过目录数必须完全一致
    expect(new Set(fingerprints).size).toBe(1)
    for (const r of runs) {
      expect(r.files).toHaveLength(AUDIO_TOTAL)
      expect(r.skippedFiles).toBe(NON_AUDIO_TOTAL)
      expect(r.cancelled).toBe(false)
    }
  }, 180_000)

  it('遍历中途取消：返回部分结果且必为全集子集', async () => {
    const signal = { cancelled: false }
    let readCount = 0
    // 取消在「目录边界」检查：注入 readdir 在读满 5 个目录后置位，
    // 下一次循环即收尾。这样不依赖机器速度（CI 上全量遍历仅 20ms，
    // 靠 onProgress 计时触发会在毫秒级扫描里几乎必然错过）。
    const partial = await scanAudioFiles(root, {
      progressIntervalMs: 1000,
      yieldEvery: 1,
      signal,
      readdir: async (dir) => {
        readCount++
        if (readCount === 5) signal.cancelled = true
        return readdir(dir, { withFileTypes: true })
      },
    })
    expect(partial.cancelled).toBe(true)
    expect(partial.files.length).toBeGreaterThan(0)
    expect(partial.files.length).toBeLessThan(AUDIO_TOTAL)
    // 部分结果不得出现重复（取消不能把同一文件收两遍）
    expect(new Set(partial.files).size).toBe(partial.files.length)
    // 且每个已发现文件都必须在完整结果集合内
    const full = await scanAudioFiles(root, { progressIntervalMs: 1000 })
    const fullSet = new Set(full.files)
    expect(partial.files.every((f) => fullSet.has(f))).toBe(true)
  }, 180_000)
})
