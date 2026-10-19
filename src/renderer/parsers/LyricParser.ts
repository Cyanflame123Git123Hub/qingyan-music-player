/**
 * LyricParser - LRC 歌词解析器
 */

export interface LyricLine {
  time: number     // 秒
  text: string
}

export interface LyricMetadata {
  title?: string
  artist?: string
  album?: string
  by?: string      // 编辑器
}

export class LyricParser {
  /**
   * 解析 LRC 格式歌词
   */
  static parse(lrcText: string): { lines: LyricLine[]; metadata: LyricMetadata } {
    const lines: LyricLine[] = []
    const metadata: LyricMetadata = {}

    const metaRegex = /^\[(ti|ar|al|by):(.*)\]$/

    for (const rawLine of lrcText.split('\n')) {
      const trimmed = rawLine.trim()
      if (!trimmed) continue

      // 元数据行
      const metaMatch = trimmed.match(metaRegex)
      if (metaMatch) {
        const key = metaMatch[1] as 'ti' | 'ar' | 'al' | 'by'
        const value = metaMatch[2].trim()
        if (key === 'ti') metadata.title = value
        else if (key === 'ar') metadata.artist = value
        else if (key === 'al') metadata.album = value
        else if (key === 'by') metadata.by = value
        continue
      }

      // 时间标签行
      const timeMatches = [...trimmed.matchAll(/\[(\d+):(\d+)\.(\d+)\]/g)]
      if (timeMatches.length > 0) {
        // 取第一个时间标签（通常歌词每行只有一个时间点）
        const match = timeMatches[0]
        const minutes = parseInt(match[1], 10)
        const seconds = parseInt(match[2], 10)
        // LRC 小数位长度不固定：.5 / .50 / .500 均表示半秒，
        // 必须按位数缩放（原实现一律 /1000，把 .50 解析成 0.05 秒）。
        const fraction = match[3]
        const time = minutes * 60 + seconds + parseInt(fraction, 10) / 10 ** fraction.length
        const text = trimmed.replace(/\[\d+:\d+\.\d+\]/g, '').trim()
        if (text) {
          lines.push({ time, text })
        }
      }
    }

    // 按时间排序
    lines.sort((a, b) => a.time - b.time)
    return { lines, metadata }
  }

  /**
   * 获取指定时间点附近的歌词
   */
  static getCurrentLyric(lines: LyricLine[], currentTime: number): LyricLine | null {
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i].time <= currentTime) {
        return lines[i]
      }
    }
    return null
  }

  /**
   * 生成 LRC 格式文本
   */
  static generate(lines: LyricLine[]): string {
    return lines
      .map((line) => {
        const mins = Math.floor(line.time / 60)
        const secs = Math.floor(line.time % 60)
        const ms = Math.round((line.time % 1) * 1000)
          .toString()
          .padStart(3, '0')
        return `[${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}.${ms}]${line.text}`
      })
      .join('\n')
  }
}

export default LyricParser
