/**
 * 「由操作系统转交音频文件」的解析与投递
 *
 * 本模块刻意不引入 electron：argv 解析与投递时序都是纯逻辑，可被单元测试直接覆盖。
 * 主进程侧只需传入真正的投递函数（webContents.send）。
 */

import { isAudioFile, isCueFile } from '../shared/audio-formats'
import { isEditableLyric } from '../shared/lyric-formats'

/**
 * 从命令行参数中筛出音频文件路径。
 * 命令行同时包含可执行文件路径与各种开关（如 macOS 的 -psn_*），按扩展名过滤即可。
 */
export function audioFilesFromCommandLine(argv: readonly string[]): string[] {
  return argv.filter((arg) => typeof arg === 'string' && isAudioFile(arg))
}

/** 从命令行参数中筛出可直接按文本读取的歌词文件路径（.docx/.pdf 待 M3/M4 提取通道接入前不劫持） */
export function lyricFilesFromCommandLine(argv: readonly string[]): string[] {
  return argv.filter((arg) => typeof arg === 'string' && isEditableLyric(arg))
}

/** 外部转交文件的分流结果：音频与歌词走不同投递通道，CUE 索引只做提示 */
export interface ClassifiedExternalFiles {
  audio: string[]
  lyric: string[]
  /** .cue 分轨索引：不含音频流，不能播放也不能入库，调用方据此提示用户 */
  cue: string[]
}

/** 一次扫描命令行，分别取出音频与歌词，避免重复遍历 */
export function classifyCommandLineFiles(argv: readonly string[]): ClassifiedExternalFiles {
  const audio: string[] = []
  const lyric: string[] = []
  const cue: string[] = []
  for (const arg of argv) {
    if (typeof arg !== 'string') continue
    if (isAudioFile(arg)) audio.push(arg)
    else if (isEditableLyric(arg)) lyric.push(arg)
    else if (isCueFile(arg)) cue.push(arg)
  }
  return { audio, lyric, cue }
}

/** 本次启动是否由外部文件（文件关联 / 命令行 / open-file）唤起：用于跳过欢迎页 */
let externalLaunch = false

/** 标记本次启动为「外部文件唤起」（渲染层据此跳过欢迎页，避免阻塞事件投递） */
export function markExternalLaunch(): void {
  externalLaunch = true
}

/** 查询是否为外部文件启动（仅当前进程有效） */
export function isExternalLaunch(): boolean {
  return externalLaunch
}

/**
 * 「打开文件」投递队列。
 *
 * 冷启动时 argv 中的文件往往在主进程初始化阶段就被解析出来，而渲染进程此时还没
 * 加载完（did-finish-load 未触发）。此时直接 webContents.send 会被丢弃，事件永远
 * 到不了渲染端——文件关联在冷启动路径上因此完全失效。故先暂存，等就绪后一次性投递。
 */
export function createOpenFileQueue(deliver: (files: string[]) => void): {
  /** 渲染进程已就绪，可以投递 */
  markReady: () => void
  /** 投递一批待打开文件（渲染进程未就绪时暂存） */
  push: (files: string[]) => void
} {
  let ready = false
  let pending: string[] = []

  const flush = (): void => {
    if (!ready || pending.length === 0) return
    const files = pending
    pending = []
    deliver(files)
  }

  return {
    markReady: () => {
      ready = true
      flush()
    },
    push: (files) => {
      if (files.length === 0) return
      pending = pending.concat(files)
      flush()
    },
  }
}