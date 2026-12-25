/**
 * LyricParser - LRC 歌词解析器
 *
 * 支持：
 * - 标准 LRC：[mm:ss.xx] 行首时间戳，一行多时间戳展开
 * - 增强 LRC（逐字）：行内 `<mm:ss.xx>` 字级时间戳（兼容行内 `[mm:ss.xx]`），
 *   生成 `words` 字级数据模型；乱序 / 缺失的时间戳按单调规则丢弃标签、保留歌词文本
 * - 纯文本歌词（.txt / .md）：无任何时间戳时 plain=true，逐行静态展示
 * - 元数据 `[ti:]/[ar:]/[al:]/[by:]` 与其余 `[key:value]` 注释行（如 `[offset:500]`）
 * - 序列化：保留元数据 / 注释、两位小数时间戳、可选逐字标签，毫秒四舍五入不进位溢出
 */

/** 字级歌词片段（增强 LRC） */
export interface LyricWord {
  /** 起始时间（秒） */
  time: number
  /** 结束时间（秒）：下一字起始时间，末字取下一行起始时间兜底 */
  end?: number
  text: string
}

export interface LyricLine {
  time: number     // 秒（纯文本歌词无时间戳时全部为 0，展示用，不同步高亮）
  text: string
  /** 逐字歌词的字级片段（仅增强 LRC 行存在） */
  words?: LyricWord[]
  /** 行结束时间（秒）：下一行起始时间兜底 */
  end?: number
}

export interface LyricMetadata {
  title?: string
  artist?: string
  album?: string
  by?: string      // 编辑器
}

/** 时间轴粒度：word = 含字级时间戳；line = 仅行级；plain = 纯文本无时间 */
export type LyricTiming = 'line' | 'word' | 'plain'

/** 解析结果：lines + 元数据 + 是否纯文本歌词（无时间戳，静态展示） */
export interface LyricParseResult {
  lines: LyricLine[]
  metadata: LyricMetadata
  /** true = 文本中无任何时间戳标签，按纯文本歌词处理（逐行展示，不随播放高亮/点击跳转） */
  plain: boolean
  /** 时间轴粒度（M6）：兼容旧调用方的 plain 字段，同时给出 line/word/plain 三态 */
  timed: LyricTiming
  /** 注释行原文（非 ti/ar/al/by 的 [key:value] 行，如 [offset:500]），序列化时原样保留 */
  comments: string[]
}

/** 序列化选项（M10） */
export interface LyricGenerateOptions {
  /** 元数据（[ti:]/[ar:]/[al:]/[by:]）：提供时按固定顺序输出到文件头 */
  metadata?: LyricMetadata
  /** 注释行原文（已含方括号），原样输出在元数据之后 */
  comments?: string[]
}

/** 行首时间标签（可连续多个） */
const LEADING_TAG_RE = /^\s*\[(\d+):(\d+)(?:\.(\d+))?\]/
/** 行内时间标签：`<mm:ss.xx>` 增强 LRC；兼容 `[mm:ss.xx]`（出现在行首标签之后） */
const INLINE_TAG_RE = /<(\d+):(\d+)(?:\.(\d+))?>|\[(\d+):(\d+)(?:\.(\d+))?\]/g
/** 元数据行 */
const META_RE = /^\[(ti|ar|al|by):(.*)\]$/
/** 其它 [key:value] 注释行（key 为非数字字母） */
const COMMENT_RE = /^\[([A-Za-z#]+):(.*)\]$/

/** 把 mm:ss(.frac) 换算为秒（小数位按位数缩放：.5/.50/.500 都是半秒） */
function toSeconds(minutes: string, seconds: string, fraction?: string): number {
  const m = parseInt(minutes, 10)
  const s = parseInt(seconds, 10)
  const frac = fraction ? parseInt(fraction, 10) / 10 ** fraction.length : 0
  if (!Number.isFinite(m) || !Number.isFinite(s) || !Number.isFinite(frac)) return NaN
  const total = m * 60 + s + frac
  return total >= 0 ? total : NaN
}

/** 拆出行首的全部时间戳与剩余正文（无行首时间戳时 times 为空） */
function splitLeadingTimes(raw: string): { times: number[]; rest: string } {
  const times: number[] = []
  let rest = raw
  for (;;) {
    const m = rest.match(LEADING_TAG_RE)
    if (!m) break
    const t = toSeconds(m[1], m[2], m[3])
    if (Number.isFinite(t)) times.push(t)
    rest = rest.slice(m[0].length)
  }
  return { times, rest }
}

/** 去除正文中的所有行内时间标签（用于行级 text 展示） */
function stripInlineTags(content: string): string {
  return content.replace(INLINE_TAG_RE, '')
}

/**
 * 解析行内字级标签，产出 words（单调校正：乱序时间戳丢弃标签、文本并入前一字）。
 * 无任何行内标签返回 null（保持行级歌词行为）。
 */
function parseWords(content: string, lineTime: number): LyricWord[] | null {
  if (!content) return null
  const pieces: Array<{ tagTime: number | null; text: string }> = []
  let cursor = 0
  let currentTime: number | null = null
  let sawTag = false
  INLINE_TAG_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = INLINE_TAG_RE.exec(content)) !== null) {
    sawTag = true
    // 标签之前的文本归属上一个标签的时间；首个标签之前的文本归属行起始时间
    const before = content.slice(cursor, m.index)
    if (before) pieces.push({ tagTime: currentTime, text: before })
    const t = m[1] !== undefined
      ? toSeconds(m[1], m[2], m[3])
      : toSeconds(m[4], m[5], m[6])
    // 非法时间戳视为缺失：丢弃标签（后续文本沿用上一个有效时间）
    currentTime = Number.isFinite(t) ? t : currentTime
    cursor = m.index + m[0].length
  }
  const tail = content.slice(cursor)
  if (tail) pieces.push({ tagTime: currentTime, text: tail })
  if (!sawTag) return null
  const words: LyricWord[] = []
  let prevTime = lineTime
  for (const piece of pieces) {
    if (!piece.text) continue
    if (piece.tagTime === null) {
      // 首个标签之前的文本：归属行起始时间
      words.push({ time: lineTime, text: piece.text })
      continue
    }
    if (piece.tagTime < prevTime) {
      // 乱序 / 早于行时间：丢弃该时间戳，文本并入前一字（不存在前一字则取行时间）
      const prev = words[words.length - 1]
      if (prev) prev.text += piece.text
      else words.push({ time: prevTime, text: piece.text })
      continue
    }
    words.push({ time: piece.tagTime, text: piece.text })
    prevTime = piece.tagTime
  }
  return words.length > 0 ? words : null
}

export class LyricParser {
  /**
   * 解析 LRC 格式歌词（含增强 LRC 逐字 / 纯文本兜底 / 元数据 / 注释）：
   * - 带时间戳的 LRC（支持一行多时间戳 [00:01.00][00:31.00]，如副歌重复时间轴）
   * - 增强 LRC：行内 `<mm:ss.xx>` 字级标签（兼容行内 `[mm:ss.xx]`）
   * - 纯文本（.txt 无时间戳）：逐行作为歌词，plain=true
   * - 兼容 UTF-8 BOM 与 CRLF
   */
  static parse(lrcText: string): LyricParseResult {
    const lines: LyricLine[] = []
    const metadata: LyricMetadata = {}
    const comments: string[] = []
    const text = String(lrcText ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
    let sawTimestamp = false
    let sawWordTimestamp = false

    for (const rawLine of text.split('\n')) {
      const trimmed = rawLine.trim()
      if (!trimmed) continue

      // 元数据行
      const metaMatch = trimmed.match(META_RE)
      if (metaMatch) {
        const key = metaMatch[1] as 'ti' | 'ar' | 'al' | 'by'
        const value = metaMatch[2].trim()
        if (key === 'ti') metadata.title = value
        else if (key === 'ar') metadata.artist = value
        else if (key === 'al') metadata.album = value
        else if (key === 'by') metadata.by = value
        continue
      }

      // 行首时间标签（可能多个）
      const { times, rest } = splitLeadingTimes(trimmed)
      if (times.length > 0) {
        sawTimestamp = true
        // 行内字级标签（增强 LRC）
        const words = parseWords(rest, times[0])
        const plainText = words ? words.map((w) => w.text).join('') : stripInlineTags(rest).trim()
        if (words) sawWordTimestamp = true
        for (const time of times) {
          if (!plainText) continue
          const line: LyricLine = { time, text: plainText }
          if (words) {
            // 字级时间沿用首组（同一文句重复出现时以首段字级轴为准）
            line.words = words.map((w) => ({ time: w.time, text: w.text }))
          }
          lines.push(line)
        }
        continue
      }

      // 其它 [key:value] 注释行（[offset:500] 等）：原样留存，不参与歌词展示
      if (COMMENT_RE.test(trimmed)) {
        comments.push(trimmed)
        continue
      }

      // 无任何时间标签的行（纯文本歌词 / 无时间戳的 LRC 变体）：保留文案，统一 0 时刻，
      // 由 plain 标记交给展示层静态渲染（不参与同步高亮）
      lines.push({ time: 0, text: trimmed })
    }

    // 按时间排序（纯文本时全部 time=0，stable sort 保留原行文顺序）
    lines.sort((a, b) => a.time - b.time)

    // M6：补全 end（下一行起始时间兜底；字级 end 由下一字 / 行 end 兜底）
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      const nextTime = lines[i + 1]?.time
      if (nextTime !== undefined && nextTime > line.time) line.end = nextTime
      if (line.words && line.words.length > 0) {
        for (let j = 0; j < line.words.length; j++) {
          const w = line.words[j]
          const nextWordTime = line.words[j + 1]?.time
          if (nextWordTime !== undefined && nextWordTime > w.time) w.end = nextWordTime
          else if (line.end !== undefined && line.end > w.time) w.end = line.end
        }
      }
    }

    const plain = !sawTimestamp
    const timed: LyricTiming = sawWordTimestamp ? 'word' : plain ? 'plain' : 'line'
    return { lines, metadata, plain, timed, comments }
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
   * 格式化时间戳为 `mm:ss.cc`（两位小数，厘秒四舍五入；用整数厘秒计算避免 59.999 → .1000 进位缺陷）
   */
  static formatTimestamp(time: number): string {
    const totalCs = Number.isFinite(time) ? Math.max(0, Math.round(time * 100)) : 0
    const mins = Math.floor(totalCs / 6000)
    const secs = Math.floor((totalCs % 6000) / 100)
    const cs = totalCs % 100
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}.${cs.toString().padStart(2, '0')}`
  }

  /**
   * 生成 LRC 格式文本（M10）
   * - 时间戳统一两位小数 `[mm:ss.xx]`
   * - options.metadata / options.comments 原样输出在文件头（保留元数据与注释）
   * - 行带 words 时输出增强 LRC：`[行时间]<字时间>字<字时间>字…`
   */
  static generate(lines: LyricLine[], options: LyricGenerateOptions = {}): string {
    const header: string[] = []
    const meta = options.metadata
    if (meta) {
      if (meta.title) header.push(`[ti:${meta.title}]`)
      if (meta.artist) header.push(`[ar:${meta.artist}]`)
      if (meta.album) header.push(`[al:${meta.album}]`)
      if (meta.by) header.push(`[by:${meta.by}]`)
    }
    if (options.comments && options.comments.length > 0) header.push(...options.comments)

    const body = lines.map((line) => {
      const lineTag = `[${LyricParser.formatTimestamp(line.time)}]`
      if (line.words && line.words.length > 0) {
        const parts = line.words.map((w) => `<${LyricParser.formatTimestamp(w.time)}>${w.text}`)
        return `${lineTag}${parts.join('')}`
      }
      return `${lineTag}${line.text}`
    })

    if (header.length === 0) return body.join('\n')
    return `${header.join('\n')}\n\n${body.join('\n')}`
  }
}

export default LyricParser
