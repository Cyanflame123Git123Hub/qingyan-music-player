/**
 * LyricParser - LRC 歌词解析器
 */

export interface LyricLine {
  time: number     // 秒（纯文本歌词无时间戳时全部为 0，展示用，不同步高亮）
  text: string
}

export interface LyricMetadata {
  title?: string
  artist?: string
  album?: string
  by?: string      // 编辑器
}

/** 解析结果：lines + 元数据 + 是否纯文本歌词（无时间戳，静态展示） */
export interface LyricParseResult {
  lines: LyricLine[]
  metadata: LyricMetadata
  /** true = 文本中无任何时间戳标签，按纯文本歌词处理（逐行展示，不随播放高亮/点击跳转） */
  plain: boolean
}

export class LyricParser {
  /**
   * 解析 LRC 格式歌词（含纯文本兑底）：
   * - 带时间戳的 LRC（支持一行多时间戳 [00:01.00][00:31.00]，如副歌重复时间轴）
   * - 纯文本（.txt 无时间戳）：逐行作为歌词，plain=true
   * - 兼容 UTF-8 BOM 与 CRLF
   */
  static parse(lrcText: string): LyricParseResult {
    const lines: LyricLine[] = []
    const metadata: LyricMetadata = {}
    // T24：去 BOM（Windows 记事本/外部工具常带 BOM，会把首行元数据/时间戳吃掉）+ 归一换行
    const text = lrcText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')

    const metaRegex = /^\[(ti|ar|al|by):(.*)\]$/
    const timeRegex = /\[(\d+):(\d+)(?:\.(\d+))?\]/g
    let sawTimestamp = false

    for (const rawLine of text.split('\n')) {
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

      // 时间标签行（可能一行多个 [mm:ss.x] 时间戳）
      const timeMatches = [...trimmed.matchAll(timeRegex)]
      if (timeMatches.length > 0) {
        sawTimestamp = true
        const content = trimmed.replace(timeRegex, '').trim()
        // T24：一行多时间戳（副歌/重复段落）逐一时间戳各生成一行，同文案按时间轴展示
        for (const match of timeMatches) {
          const minutes = parseInt(match[1], 10)
          const seconds = parseInt(match[2], 10)
          // LRC 小数位长度不固定：.5 / .50 / .500 均表示半秒，
          // 必须按位数缩放（原实现一律 /1000，把 .50 解析成 0.05 秒）。
          // 缺省无小数位（[mm:ss]）视为 0
          const fraction = match[3]
          const time = minutes * 60 + seconds + (fraction ? parseInt(fraction, 10) / 10 ** fraction.length : 0)
          if (content) {
            lines.push({ time, text: content })
          }
        }
        continue
      }

      // 无任何时间标签的行（纯文本歌词 / 无时间戳的 LRC 变体）：保留文案，统一 0 时刻，
      // 由 plain 标记交给展示层静态渲染（不参与同步高亮）
      lines.push({ time: 0, text: trimmed })
    }

    // 按时间排序（纯文本时全部 time=0，stable sort 保留原行文顺序）
    lines.sort((a, b) => a.time - b.time)
    return { lines, metadata, plain: !sawTimestamp }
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
