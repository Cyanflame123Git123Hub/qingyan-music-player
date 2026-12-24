/**
 * E2E 测试音乐数据注入 fixture
 *
 * 程序化合成合法 WAV（8kHz / 16bit / 单声道），零二进制资产依赖；
 * 同名 .lrc 会被 MusicLibrary 扫描时自动关联（inferLyricPath）。
 *
 * 注入走「真实 UI 链路」：stub 主进程 dialog.showOpenDialog → 点击设置页
 * 「+ 添加文件夹」→ openDirectory / authorizeDirectory / scanFolder 完整执行
 * （扫描、指纹、探针、IndexedDB 入库、artists/albums 派生均为生产逻辑）。
 */
import { existsSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { expect } from './electronApp'
import { clickNav } from './appHelpers'
import type { ElectronApplication, Page } from '@playwright/test'

/** 测试音乐目录（项目根下可丢弃目录，与 .e2e-userdata 同级） */
export const MUSIC_DIR = join(process.cwd(), '.e2e-music')

/** 短曲目目录（0.5 秒 × 2 首，专测「播完自动下一首/循环」而不拖慢用例） */
export const SHORT_MUSIC_DIR = join(process.cwd(), '.e2e-music-short')

/** 三首主测试曲：不同频率正弦波，WAV 无 ID3 时按文件名回退标题 */
export const SONG_TITLES = ['e2e-song-a', 'e2e-song-b', 'e2e-song-c'] as const

/** 短队列两首（0.5 秒），文件名回退标题 */
export const SHORT_TITLES = ['e2e-short-1', 'e2e-short-2'] as const

/** 主目录下额外注入的损坏文件：随机字节 + .wav 扩展名，用于加载失败容错用例 */
export const BROKEN_TITLE = 'e2e-broken'

/** 生成合法 WAV：8kHz / 16bit PCM / 单声道 / 指定时长与频率的正弦波 */
function makeWav(seconds: number, freq: number): Buffer {
  const sampleRate = 8000
  const numSamples = sampleRate * seconds
  const dataSize = numSamples * 2
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20) // PCM
  buf.writeUInt16LE(1, 22) // 单声道
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(dataSize, 40)
  for (let i = 0; i < numSamples; i++) {
    const v = Math.round(Math.sin((2 * Math.PI * freq * i) / sampleRate) * 8000)
    buf.writeInt16LE(v, 44 + i * 2)
  }
  return buf
}

/** e2e-song-a 的同名歌词：每秒一句，共三句（歌曲时长 3 秒） */
const LRC_A = '[00:00.00] 第一句歌词\n[00:01.00] 第二句歌词\n[00:02.00] 第三句歌词\n'

let prepared = false

/**
 * 清掉上次运行遗留的临时文件。
 *
 * 背景：data-realtime 会往 .e2e-music 里写 dflt-* / rt-*.wav，正常在用例末尾清理；
 * 一旦该用例失败/中断，文件会残留。它们按标题排在 e2e-song-* 之前，会把固定夹具
 * 挤出虚拟列表的渲染窗口，导致其他用例的 `tr` 定位器永远匹配不到。
 */
function cleanLeftoverTempFiles(dir: string): void {
  if (!existsSync(dir)) return
  try {
    for (const file of readdirSync(dir)) {
      if (!/^(dflt|rt)-.*\.(wav|lrc)$/i.test(file) && !/^cover-upload-.*\.(png|bmp)$/i.test(file)) continue
      try {
        unlinkSync(join(dir, file))
      } catch {
        // 被占用（如上一次 Electron 实例尚未退出）时忽略，不影响本次夹具写入
      }
    }
  } catch {
    // 目录不可读：交给后续 mkdir/write 报错暴露
  }
}

/** 生成测试音频 / 歌词 / 损坏文件（幂等：进程内只生成一次） */
export function prepareMusicFiles(): void {
  if (prepared) return
  // 目录与文件每次覆盖写入即可（无删除操作）：既保证内容幂等，
  // 也避免部分受限执行环境对递归删除目录的批量删除守卫拦截
  cleanLeftoverTempFiles(MUSIC_DIR)
  mkdirSync(MUSIC_DIR, { recursive: true })
  const freqs = [440, 523, 659]
  SONG_TITLES.forEach((name, i) => {
    writeFileSync(join(MUSIC_DIR, `${name}.wav`), makeWav(3, freqs[i]))
  })
  writeFileSync(join(MUSIC_DIR, 'e2e-song-a.lrc'), LRC_A)
  // 损坏文件：确定性伪随机字节（非 RIFF 头），解码器必然失败
  const broken = Buffer.alloc(4096)
  for (let i = 0; i < broken.length; i++) broken[i] = (i * 31 + 7) & 0xff
  writeFileSync(join(MUSIC_DIR, `${BROKEN_TITLE}.wav`), broken)

  mkdirSync(SHORT_MUSIC_DIR, { recursive: true })
  SHORT_TITLES.forEach((name, i) => {
    writeFileSync(join(SHORT_MUSIC_DIR, `${name}.wav`), makeWav(0.5, 700 + i * 100))
  })
  prepared = true
}

/** 主进程侧 stub：系统目录选择对话框直接返回指定目录（仅当前 app 实例有效） */
async function stubDirectoryDialog(electronApp: ElectronApplication, dir: string): Promise<void> {
  await electronApp.evaluate(({ dialog }, target) => {
    Object.assign(dialog, {
      showOpenDialog: async () => ({ canceled: false, filePaths: [target] }),
    })
  }, dir)
}

/**
 * 通过设置页「+ 添加文件夹」按钮把指定目录注入音乐库（真实生产链路）。
 *
 * 前置：mainPage 已 enterApp。完成后断言音乐库视图出现该目录的歌曲。
 */
export async function injectMusicFolder(
  electronApp: ElectronApplication,
  mainPage: Page,
  dir: string,
  expectTitles: readonly string[]
): Promise<void> {
  prepareMusicFiles()
  await stubDirectoryDialog(electronApp, dir)

  await clickNav(mainPage, '设置')
  const addButton = mainPage.getByRole('button', { name: '+ 添加文件夹' })
  await expect(addButton).toBeVisible()
  await addButton.click()

  // C3 授权确认流：选完目录后仅进入 pendingDir 状态（不触发扫描），
  // 必须点击「确认授权」才会执行 authorizeDirectory → scanFolder 完整链路
  await mainPage.getByRole('button', { name: '确认授权' }).click()

  // 扫描中按钮文案变为「扫描中...」→ 等待回到初始文案（扫描与入库完成）
  await expect(addButton).toHaveText('+ 添加文件夹', { timeout: 15000 })

  // 音乐库视图出现期望歌曲（首个标题足够；扫描为异步入库后 loadLibrary 刷新）
  await clickNav(mainPage, '音乐库')
  await expect(mainPage.getByText(expectTitles[0]).first()).toBeVisible({ timeout: 15000 })

  // fs-watcher 的变更广播可能晚于扫描完成到达并触发曲库重建；
  // 等 qy:fs-applied 静默后再交还控制权，避免后续点击表格行撞上 DOM detach
  await mainPage.evaluate(() => new Promise<void>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const settle = () => {
      if (timer) clearTimeout(timer)
      window.removeEventListener('qy:fs-applied', onApplied)
      resolve()
    }
    const onApplied = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(settle, 600)
    }
    window.addEventListener('qy:fs-applied', onApplied)
    timer = setTimeout(settle, 600)
  }))
}

/** 注入主测试目录（3 首正常曲 + 1 首损坏曲 + 1 个 lrc），并断言入库成功 */
export async function injectMusic(electronApp: ElectronApplication, mainPage: Page): Promise<void> {
  await injectMusicFolder(electronApp, mainPage, MUSIC_DIR, SONG_TITLES)
}

/** 注入短曲目目录（2 × 0.5s），用于「播完自动下一首 / 循环」用例 */
export async function injectShortQueue(
  electronApp: ElectronApplication,
  mainPage: Page
): Promise<void> {
  await injectMusicFolder(electronApp, mainPage, SHORT_MUSIC_DIR, SHORT_TITLES)
}
