/**
 * LyricSyncEngine - 高精度歌词同步引擎
 *
 * 职责：
 * - 根据音频播放进度实时查找当前歌词行
 * - 支持毫秒级精度比对
 * - 歌词解析缓存与失效机制
 * - 异常兜底（无歌词/格式错误时返回占位文本）
 *
 * 使用方式：
 * ```ts
 * const engine = new LyricSyncEngine()
 * engine.loadLyrics(parsedLines)
 *
 * // 在 onTimeUpdate 回调中调用
 * const current = engine.getCurrentLine(audio.currentTime)
 * ```
 */

import type { LyricLine } from '@/parsers/LyricParser'
import { LyricParser } from '@/parsers/LyricParser'

// ============================================================================
// 常量
// ============================================================================

const SYNC_TOLERANCE_MS = 50 // 同步容差（毫秒）
const INVALID_TIMESTAMP = -1

// ============================================================================
// 类型定义
// ============================================================================

/** 歌词数据状态 */
export type LyricSyncState = 'idle' | 'loading' | 'ready' | 'error'

/** 歌词同步结果 */
export interface LyricSyncResult {
  /** 当前歌词行（无则 null） */
  line: LyricLine | null
  /** 距该行开始的时间偏移（秒） */
  offset: number
  /** 下一行歌词（用于预判） */
  nextLine: LyricLine | null
  /** 当前状态 */
  state: LyricSyncState
  /** 错误信息（state=error 时有效） */
  error: string | null
}

// ============================================================================
// LyricSyncEngine 类
// ============================================================================

export class LyricSyncEngine {
  private lines: LyricLine[] = []
  private state: LyricSyncState = 'idle'
  private error: string | null = null
  /** 最后已知的当前行（用于防止闪烁） */
  private lastLineIndex: number = -1
  /** T24：纯文本歌词（无时间戳）——同步循环不做高亮/跳转，展示层静态渲染 */
  private plain: boolean = false

  /**
   * 加载已解析的歌词行
   * @param parsedLines 解析后的歌词行数组
   * @param options     可选配置（plain = 纯文本歌词，无时间戳，静态展示）
   */
  loadLines(parsedLines: LyricLine[], options?: { plain?: boolean }): void {
    this.plain = options?.plain ?? false
    if (!parsedLines || parsedLines.length === 0) {
      this.state = 'error'
      this.error = '歌词内容为空'
      this.lines = []
      this.lastLineIndex = -1
      return
    }

    // 深拷贝并排序
    this.lines = [...parsedLines].sort((a, b) => a.time - b.time)
    this.state = 'ready'
    this.error = null
    this.lastLineIndex = -1
  }

  /**
   * 从 LRC 原始文本解析并加载歌词
   * @param lrcText LRC 格式歌词文本
   */
  loadFromLRC(lrcText: string): void {
    try {
      const { lines, plain } = LyricParser.parse(lrcText)
      this.loadLines(lines, { plain })
    } catch (err) {
      this.state = 'error'
      this.error = err instanceof Error ? err.message : '歌词解析失败'
      this.lines = []
      this.plain = false
      this.lastLineIndex = -1
    }
  }

  /** T24：是否纯文本歌词（无时间戳，不随播放高亮/跳转） */
  isPlain(): boolean {
    return this.plain
  }

  /**
   * 获取指定播放时间的当前歌词行（高精度）
   * @param currentTime 当前播放时间（秒）
   * @param duration    歌曲总时长（秒）
   * @returns 歌词同步结果
   */
  getCurrentLine(currentTime: number): LyricSyncResult {
    // 纯文本歌词：不随播放高亮，返回空行（展示层静态渲染全部行）
    if (this.plain) {
      return { line: null, offset: 0, nextLine: null, state: this.state, error: this.error }
    }
    // idle / error 状态
    if (this.state !== 'ready' || this.lines.length === 0) {
      return {
        line: null,
        offset: 0,
        nextLine: null,
        state: this.state,
        error: this.error,
      }
    }

    // 先判断是否在所有歌词之前（使用原始值，不做 clamp）
    if (currentTime < this.lines[0].time) {
      return {
        line: null,
        offset: 0,
        nextLine: null,
        state: 'ready' as const,
        error: null,
      }
    }

    const time = Math.max(0, currentTime)

    // 二分查找（比线性扫描更快，尤其长歌词）
    let idx = this.binarySearch(time)

    if (idx === INVALID_TIMESTAMP) {
      // time > last lyric → return last line
      idx = this.lines.length - 1
    }

    // 防止闪烁：若时间差小于容差，保持上一行
    if (this.lastLineIndex >= 0) {
      const timeDiff = Math.abs(this.lines[idx].time - this.lines[this.lastLineIndex].time)
      if (timeDiff < SYNC_TOLERANCE_MS / 1000 && idx !== this.lastLineIndex) {
        idx = this.lastLineIndex
      }
    }

    this.lastLineIndex = idx

    const line = this.lines[idx]
    const offset = time - line.time
    const nextLine = idx < this.lines.length - 1 ? this.lines[idx + 1] : null

    return {
      line,
      offset: Math.max(0, offset),
      nextLine,
      state: 'ready' as const,
      error: null,
    }
  }

  /**
   * 判断是否正在显示歌词（有歌词且歌曲正在播放）
   */
  isActive(currentTime: number): boolean {
    if (this.state !== 'ready' || this.lines.length === 0) return false
    return currentTime > 0 && currentTime < (this.lines[this.lines.length - 1]?.time ?? Infinity)
  }

  /**
   * 获取当前歌词行的行内进度（0~1），用于歌词高亮/滚动定位
   * @param currentTime 当前播放时间
   * @returns 行内进度（0=行开始，1=行结束）
   */
  getLineProgress(currentTime: number): number {
    const result = this.getCurrentLine(currentTime)
    if (!result.line || !result.nextLine) return 1
    const interval = result.nextLine.time - result.line.time
    if (interval <= 0) return 1
    return Math.min(1, result.offset / interval)
  }

  /**
   * 清除歌词数据
   */
  clear(): void {
    this.lines = []
    this.state = 'idle'
    this.error = null
    this.lastLineIndex = -1
  }

  /**
   * 获取歌词行数
   */
  getLineCount(): number {
    return this.lines.length
  }

  /**
   * 获取当前歌词行数组（用于外部渲染）
   */
  getLines(): LyricLine[] {
    return this.lines
  }

  /**
   * 获取错误信息
   */
  getError(): string | null {
    return this.error
  }

  // --------------------------------------------------------------------------
  // 私有方法
  // --------------------------------------------------------------------------

  /**
   * 二分查找：找到 time >= target 的第一个歌词行索引
   * 若所有行时间都小于 target，返回 lines.length - 1
   */
  private binarySearch(target: number): number {
    let left = 0
    let right = this.lines.length - 1
    let result = INVALID_TIMESTAMP

    while (left <= right) {
      const mid = (left + right) >> 1
      if (this.lines[mid].time <= target) {
        result = mid
        left = mid + 1
      } else {
        right = mid - 1
      }
    }

    return result
  }
}

export default LyricSyncEngine
