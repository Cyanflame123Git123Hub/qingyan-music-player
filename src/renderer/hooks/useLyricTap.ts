/**
 * Tap-to-Sync 打点内核（M8）
 *
 * 行级 / 逐字两级状态机：打点、撤销、重打任意行、偏移校准、层级切换保留已打行时间、
 * 超界 / 非单调丢弃、行内均分初稿。纯 reducer + 序列化函数可脱离 React 单测，
 * hook 仅负责把动作包装成稳定回调（会话态不入库、不加持久数据字段）。
 */

import { useCallback, useMemo, useReducer } from 'react'
import { LyricParser, type LyricLine, type LyricMetadata, type LyricWord } from '@/parsers/LyricParser'

export type TapGranularity = 'line' | 'word'

/** 逐字打点片段：text 为可见文本，time 为已打点时间（秒） */
export interface TapWord {
  text: string
  time?: number
}

/** 打点条目：一行歌词 + 行级时间 + 可选字级片段 */
export interface TapEntry {
  text: string
  time?: number
  words?: TapWord[]
}

interface TapSnapshot {
  entries: TapEntry[]
  cursor: number
  wordCursor: number
}

export interface LyricTapState {
  granularity: TapGranularity
  entries: TapEntry[]
  /** 下一拍目标行索引（= entries.length 表示行级已全部打完） */
  cursor: number
  /** 下一拍目标字索引（仅 word 模式） */
  wordCursor: number
  /** 撤销栈（快照，不持久化） */
  history: TapSnapshot[]
  /** 校准偏移（毫秒，-200..+200），抵消按键反应延迟 */
  offsetMs: number
  /** 曲目时长（秒），用于超界丢弃；null 表示未知 */
  duration: number | null
  metadata: LyricMetadata
  comments: string[]
  /** 最近一次打点被丢弃的原因（供 UI 提示） */
  lastRejected: 'out-of-range' | 'non-monotonic' | 'no-target' | null
}

export type LyricTapAction =
  | {
      type: 'RESET'
      text: string
      granularity?: TapGranularity
      duration?: number | null
      offsetMs?: number
      metadata?: LyricMetadata
      comments?: string[]
    }
  | { type: 'TAP'; time: number }
  | { type: 'UNDO' }
  | { type: 'TARGET'; line: number; word?: number }
  | { type: 'SET_GRANULARITY'; granularity: TapGranularity }
  | { type: 'SET_OFFSET_MS'; offsetMs: number }
  | { type: 'SET_DURATION'; duration: number | null }
  | { type: 'DISTRIBUTE_WORDS' }

export interface CreateTapStateOptions {
  granularity?: TapGranularity
  duration?: number | null
  offsetMs?: number
  metadata?: LyricMetadata
  comments?: string[]
}

/** 将校准偏移夹紧到 ±200ms */
export function clampTapOffset(ms: number): number {
  if (!Number.isFinite(ms)) return 0
  return Math.min(200, Math.max(-200, Math.round(ms)))
}

/** 秒数四舍五入到 LRC 两位小数（厘秒），避免浮点噪声 */
function roundCentiseconds(time: number): number {
  return Math.round(time * 100) / 100
}

/**
 * 把一行文本拆成可打点片段：汉字逐字、英文/数字按词、空白归入紧随其后的片段，
 * 拼接所有片段 text 与原文完全一致（行首空白已由解析器 trim）。
 */
export function splitTapTokens(text: string): string[] {
  if (!text) return []
  return text.match(/[\u3400-\u9fff]|[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*\s*|\s*[^\s]/gu) ?? []
}

function makeWords(text: string, parsed?: LyricWord[]): TapWord[] | undefined {
  if (parsed && parsed.length > 0) {
    return parsed.map((w) => ({ text: w.text, time: w.time }))
  }
  const tokens = splitTapTokens(text)
  return tokens.length > 0 ? tokens.map((token) => ({ text: token })) : undefined
}

/** 由歌词文本（LRC / 纯文本）建立打点会话态；保留已有行级时间与逐字时间 */
export function createTapState(text: string, options: CreateTapStateOptions = {}): LyricTapState {
  const granularity = options.granularity ?? 'line'
  const parsed = LyricParser.parse(text)
  const entries: TapEntry[] = parsed.lines.map((line) => ({
    text: line.text,
    time: line.time > 0 || parsed.timed !== 'plain' ? line.time : undefined,
    words: granularity === 'word' ? makeWords(line.text, line.words) : undefined,
  }))
  const state: LyricTapState = {
    granularity,
    entries,
    cursor: 0,
    wordCursor: 0,
    history: [],
    offsetMs: clampTapOffset(options.offsetMs ?? 0),
    duration: options.duration ?? null,
    metadata: options.metadata ?? parsed.metadata,
    comments: options.comments ?? parsed.comments,
    lastRejected: null,
  }
  return { ...state, ...seekFirstUntapped(state) }
}

function snapshot(state: LyricTapState): TapSnapshot {
  return {
    entries: state.entries.map((e) => ({
      ...e,
      words: e.words?.map((w) => ({ ...w })),
    })),
    cursor: state.cursor,
    wordCursor: state.wordCursor,
  }
}

/** 定位首个未打点目标（行级找无 time 的行；逐字级找首个未打点的字/行） */
function seekFirstUntapped(state: LyricTapState): { cursor: number; wordCursor: number } {
  if (state.granularity === 'line') {
    const idx = state.entries.findIndex((e) => e.time === undefined)
    return { cursor: idx >= 0 ? idx : state.entries.length, wordCursor: 0 }
  }
  for (let i = 0; i < state.entries.length; i++) {
    const words = state.entries[i].words
    if (state.entries[i].time === undefined) return { cursor: i, wordCursor: 0 }
    if (words && words.some((w) => w.time === undefined)) {
      return { cursor: i, wordCursor: words.findIndex((w) => w.time === undefined) }
    }
  }
  return { cursor: state.entries.length, wordCursor: 0 }
}

/** 更新快照中的某个条目（不改动原数组） */
function replaceEntry(entries: TapEntry[], index: number, next: TapEntry): TapEntry[] {
  const out = entries.slice()
  out[index] = next
  return out
}

/** 行级打点：检查 [上一行时间, 下一行时间] 与时长上界，写入并推进游标 */
function applyLineTap(state: LyricTapState, time: number): LyricTapState {
  if (state.cursor >= state.entries.length) {
    return { ...state, lastRejected: 'no-target' }
  }
  if (time < 0 || (state.duration !== null && time > state.duration + 0.01)) {
    return { ...state, lastRejected: 'out-of-range' }
  }
  let min = 0
  let max = state.duration ?? Number.POSITIVE_INFINITY
  for (let i = state.cursor - 1; i >= 0; i--) {
    if (state.entries[i].time !== undefined) { min = state.entries[i].time!; break }
  }
  for (let i = state.cursor + 1; i < state.entries.length; i++) {
    if (state.entries[i].time !== undefined) { max = Math.min(max, state.entries[i].time!); break }
  }
  if (time < min - 0.0001 || time > max + 0.0001) {
    return { ...state, lastRejected: 'non-monotonic' }
  }
  const entries = replaceEntry(state.entries, state.cursor, { ...state.entries[state.cursor], time })
  return {
    ...state,
    entries,
    history: [...state.history, snapshot(state)],
    cursor: Math.min(state.cursor + 1, entries.length),
    lastRejected: null,
  }
}

/** 逐字打点：行时间为下限，下一字 / 下一行时间为上限 */
function applyWordTap(state: LyricTapState, time: number): LyricTapState {
  const entry = state.entries[state.cursor]
  const words = entry?.words
  if (!entry || !words || state.wordCursor >= words.length) {
    return { ...state, lastRejected: 'no-target' }
  }
  if (time < 0 || (state.duration !== null && time > state.duration + 0.01)) {
    return { ...state, lastRejected: 'out-of-range' }
  }
  const min = Math.max(
    entry.time ?? 0,
    ...words.slice(0, state.wordCursor).map((w) => w.time ?? 0),
  )
  let max = state.duration ?? Number.POSITIVE_INFINITY
  for (let i = state.wordCursor + 1; i < words.length; i++) {
    if (words[i].time !== undefined) { max = Math.min(max, words[i].time!); break }
  }
  if (max === Number.POSITIVE_INFINITY) {
    for (let i = state.cursor + 1; i < state.entries.length; i++) {
      if (state.entries[i].time !== undefined) { max = Math.min(max, state.entries[i].time!); break }
    }
  }
  if (time < min - 0.0001 || time > max + 0.0001) {
    return { ...state, lastRejected: 'non-monotonic' }
  }
  const nextWords = words.slice()
  nextWords[state.wordCursor] = { ...words[state.wordCursor], time }
  // 首字打点即确立行时间：切回行级时已打行时间不丢失
  const nextEntry: TapEntry = {
    ...entry,
    time: entry.time ?? time,
    words: nextWords,
  }
  const lineDone = state.wordCursor + 1 >= nextWords.length
  return {
    ...state,
    entries: replaceEntry(state.entries, state.cursor, nextEntry),
    history: [...state.history, snapshot(state)],
    cursor: lineDone ? state.cursor + 1 : state.cursor,
    wordCursor: lineDone ? 0 : state.wordCursor + 1,
    lastRejected: null,
  }
}

/** 均分初稿：仅对「尚未逐字打点」的行按字数比例在行首与下一行之间均分 */
export function distributeWordTimes(entries: TapEntry[], duration: number | null): TapEntry[] {
  const out = entries.map((e) => ({ ...e, words: e.words?.map((w) => ({ ...w })) }))
  for (let i = 0; i < out.length; i++) {
    const entry = out[i]
    if (entry.time === undefined || !entry.words?.length) continue
    if (entry.words.some((w) => w.time !== undefined)) continue
    let end = duration ?? entry.time + entry.words.length * 0.3
    for (let j = i + 1; j < out.length; j++) {
      if (out[j].time !== undefined && out[j].time! > entry.time) { end = out[j].time!; break }
    }
    if (end < entry.time) continue
    const span = end - entry.time
    const count = entry.words.length
    let prev = entry.time
    for (let k = 0; k < count; k++) {
      const t = Math.min(end, Math.max(prev, roundCentiseconds(entry.time + (span * k) / count)))
      entry.words[k].time = t
      prev = t
    }
  }
  return out
}

/** 打点状态机（纯函数，便于单测） */
export function lyricTapReducer(state: LyricTapState, action: LyricTapAction): LyricTapState {
  switch (action.type) {
    case 'RESET':
      return createTapState(action.text, {
        granularity: action.granularity ?? state.granularity,
        duration: action.duration !== undefined ? action.duration : state.duration,
        offsetMs: action.offsetMs !== undefined ? action.offsetMs : state.offsetMs,
        metadata: action.metadata,
        comments: action.comments,
      })

    case 'TAP': {
      const adjusted = roundCentiseconds(action.time + state.offsetMs / 1000)
      return state.granularity === 'line' ? applyLineTap(state, adjusted) : applyWordTap(state, adjusted)
    }

    case 'UNDO': {
      if (state.history.length === 0) return state
      const prev = state.history[state.history.length - 1]
      return {
        ...state,
        entries: prev.entries,
        cursor: prev.cursor,
        wordCursor: prev.wordCursor,
        history: state.history.slice(0, -1),
        lastRejected: null,
      }
    }

    case 'TARGET': {
      const line = Math.min(Math.max(0, Math.floor(action.line)), state.entries.length - 1)
      if (line < 0) return state
      const entry = state.entries[line]
      const word = action.word !== undefined
        ? Math.min(Math.max(0, Math.floor(action.word)), (entry.words?.length ?? 1) - 1)
        : entry.words?.findIndex((w) => w.time === undefined) ?? -1
      return {
        ...state,
        cursor: line,
        wordCursor: Math.max(0, word),
        lastRejected: null,
      }
    }

    case 'SET_GRANULARITY': {
      if (action.granularity === state.granularity) return state
      const entries = state.entries.map((e) => ({
        ...e,
        // 行时间原样保留；切到 word 时按文本初始化片段（若已有逐字时间则沿用）
        words: action.granularity === 'word'
          ? (e.words ?? makeWords(e.text))
          : e.words,
      }))
      const next: LyricTapState = {
        ...state,
        granularity: action.granularity,
        entries,
        history: [...state.history, snapshot(state)],
        wordCursor: 0,
        lastRejected: null,
      }
      return { ...next, ...seekFirstUntapped(next) }
    }

    case 'SET_OFFSET_MS':
      return { ...state, offsetMs: clampTapOffset(action.offsetMs) }

    case 'SET_DURATION':
      return { ...state, duration: action.duration }

    case 'DISTRIBUTE_WORDS':
      return { ...state, entries: distributeWordTimes(state.entries, state.duration), lastRejected: null }

    default:
      return state
  }
}

/** 打点条目 → LyricLine[]（仅输出已打行；逐字模式输出带 words 的增强 LRC 行） */
export function serializeTapEntries(entries: TapEntry[], granularity: TapGranularity): LyricLine[] {
  const lines: LyricLine[] = []
  for (const entry of entries) {
    if (entry.time === undefined) continue
    const words = granularity === 'word'
      ? entry.words?.filter((w): w is TapWord & { time: number } => w.time !== undefined)
      : undefined
    if (words && words.length > 0) {
      lines.push({
        time: entry.time,
        text: words.map((w) => w.text).join(''),
        words: words.map((w) => ({ time: w.time, text: w.text })),
      })
    } else {
      lines.push({ time: entry.time, text: entry.text })
    }
  }
  return lines.sort((a, b) => a.time - b.time)
}

/** 打点状态 → 可直接回填编辑器的 LRC 文本（M10 序列化，元数据/注释保留） */
export function toTapLrc(state: LyricTapState): string {
  return LyricParser.generate(serializeTapEntries(state.entries, state.granularity), {
    metadata: state.metadata,
    comments: state.comments,
  })
}

export interface UseLyricTapOptions extends CreateTapStateOptions {
  /** 歌词初始文本（LRC 或纯文本） */
  text?: string
}

/** React hook：包装纯 reducer，提供稳定动作与派生 LRC（会话态仅组件内） */
export function useLyricTap(options: UseLyricTapOptions = {}) {
  const [state, dispatch] = useReducer(
    lyricTapReducer,
    undefined,
    () => createTapState(options.text ?? '', options),
  )

  const tap = useCallback((time: number) => dispatch({ type: 'TAP', time }), [])
  const undo = useCallback(() => dispatch({ type: 'UNDO' }), [])
  const target = useCallback((line: number, word?: number) => dispatch({ type: 'TARGET', line, word }), [])
  const setGranularity = useCallback(
    (granularity: TapGranularity) => dispatch({ type: 'SET_GRANULARITY', granularity }),
    [],
  )
  const setOffsetMs = useCallback((offsetMs: number) => dispatch({ type: 'SET_OFFSET_MS', offsetMs }), [])
  const setDuration = useCallback((duration: number | null) => dispatch({ type: 'SET_DURATION', duration }), [])
  const distributeWords = useCallback(() => dispatch({ type: 'DISTRIBUTE_WORDS' }), [])
  const reset = useCallback((text: string, overrides?: CreateTapStateOptions) => {
    dispatch({ type: 'RESET', text, ...overrides })
  }, [])

  const lines = useMemo(
    () => serializeTapEntries(state.entries, state.granularity),
    [state.entries, state.granularity],
  )
  const lrcText = useMemo(
    () => LyricParser.generate(lines, { metadata: state.metadata, comments: state.comments }),
    [lines, state.metadata, state.comments],
  )

  return {
    state,
    lines,
    lrcText,
    tap,
    undo,
    target,
    setGranularity,
    setOffsetMs,
    setDuration,
    distributeWords,
    reset,
  }
}

export default useLyricTap
