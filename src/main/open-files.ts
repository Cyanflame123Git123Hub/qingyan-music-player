/**
 * 「由操作系统转交音频文件」的解析与投递
 *
 * 本模块刻意不引入 electron：argv 解析与投递时序都是纯逻辑，可被单元测试直接覆盖。
 * 主进程侧只需传入真正的投递函数（webContents.send）。
 */

/** 可播放的音频扩展名。歌词（.lrc）不可播放，故不在此列 */
const AUDIO_FILE_RE = /\.(mp3|flac|wav|ogg|m4a|aac|wma|opus)$/i

/**
 * 从命令行参数中筛出音频文件路径。
 * 命令行同时包含可执行文件路径与各种开关（如 macOS 的 -psn_*），按扩展名过滤即可。
 */
export function audioFilesFromCommandLine(argv: readonly string[]): string[] {
  return argv.filter((arg) => typeof arg === 'string' && AUDIO_FILE_RE.test(arg))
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