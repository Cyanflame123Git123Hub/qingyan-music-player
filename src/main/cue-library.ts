/**
 * CUE 分轨扩充（主进程）
 *
 * 读取 .cue 文本 → 解析曲目 → 把 FILE 引用解析为真实音频文件绝对路径 →
 * 对未给出结尾的末轨用 mpv 探测音频总时长补齐 endSec。
 *
 * 安全：只读取已授权根目录内的 CUE 与音频（IPC 层先校验 CUE 路径，结果音频
 * 必须在同一 CUE 目录或同目录候选内，不跟随任意绝对路径）。
 */

import { promises as fsPromises } from 'fs'
import { existsSync, readdirSync, statSync } from 'fs'
import { basename, dirname, extname, join } from 'path'
import { AUDIO_EXTS, isAudioFile } from '../shared/audio-formats'
import { parseCueSheet, type CueExpansion, type CueTrackDescriptor } from '../shared/cue'
import { probeDurationsWithMpv } from './mpv/duration-probe'

/** CUE 文件读取上限（正常 CUE 只有几 KB；防止误读大文件） */
const CUE_MAX_BYTES = 1024 * 1024

/** 解码 CUE 文本：BOM → UTF-8 严格 → GB18030 兜底（中文老抓轨常见） */
export function decodeCueBuffer(buf: Uint8Array): string {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(buf.subarray(3))
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buf.subarray(2))
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(buf.subarray(2))
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch {
    try {
      return new TextDecoder('gb18030').decode(buf)
    } catch {
      return new TextDecoder('utf-8').decode(buf)
    }
  }
}

function stemOf(p: string): string {
  const base = basename(p)
  const ext = extname(base)
  return ext ? base.slice(0, -ext.length) : base
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

/**
 * 解析实际存在的文件路径，显式做大小写不敏感匹配。
 * CUE 里的 FILE 引用常写成全大写（如 ALBUM.FLAC），不能依赖操作系统大小写策略：
 * Windows/macOS 的 existsSync 会放过，Linux（大小写敏感）则会漏掉而返回 null。
 */
function existingFileCaseInsensitive(fullPath: string): string | null {
  const dir = dirname(fullPath)
  const base = basename(fullPath)
  let match: string | undefined
  try {
    const entries = existsSync(dir) ? readdirSync(dir) : []
    match = entries.find((e) => e.toLowerCase() === base.toLowerCase())
  } catch {
    // 目录不可读：视为不存在
    return null
  }
  // 始终返回磁盘上的真实大小写（Windows 下 existsSync('ALBUM.FLAC') 会命中 'album.flac'
  // 但仍是原大写路径；Linux 下则靠此处 readdir 匹配才能命中）
  const actual = match ? join(dir, match) : fullPath
  return isFile(actual) ? actual : null
}

/**
 * 解析 CUE 中 FILE 引用到真实音频绝对路径。
 * 顺序：相对 CUE 目录直接命中 → 同名换音频扩展名 → 仅取 basename →
 * 与 CUE 同名的音频文件 → 目录内唯一音频文件。无法解析返回 null。
 */
export function resolveCueAudioFile(cuePath: string, fileRef: string): string | null {
  const dir = dirname(cuePath)
  const ref = fileRef.replace(/\\/g, '/').replace(/^\.?\//, '')
  const candidates: string[] = []
  if (ref) {
    candidates.push(join(dir, ref))
    const base = basename(ref)
    const stem = stemOf(base)
    if (!extname(base)) {
      for (const ext of AUDIO_EXTS) candidates.push(join(dir, stem + ext))
    }
    candidates.push(join(dir, base))
    const noExt = stemOf(base)
    for (const ext of AUDIO_EXTS) candidates.push(join(dir, noExt + ext))
  }
  for (const c of candidates) {
    if (isAudioFile(c)) {
      const hit = existingFileCaseInsensitive(c)
      if (hit) return hit
    }
  }
  return null
}

/** 当 CUE 未写 FILE 或全部解析失败时：同名音频 → 目录内唯一音频文件 */
function fallbackAudioFile(cuePath: string): string | null {
  const dir = dirname(cuePath)
  const stem = stemOf(cuePath)
  for (const ext of AUDIO_EXTS) {
    const hit = existingFileCaseInsensitive(join(dir, stem + ext))
    if (hit) return hit
  }
  try {
    const entries = existsSync(dir) ? readdirSync(dir) : []
    const audios = entries.filter((name) => isAudioFile(name) && !name.startsWith('.'))
    if (audios.length === 1) return join(dir, audios[0])
  } catch {
    // 目录不可读：无兜底
  }
  return null
}

export interface ExpandCueOptions {
  /** 依赖注入（单测用）：总时长探测（默认 mpv） */
  probeDurations?: (paths: string[]) => Promise<Record<string, number>>
  /** 读取文件字节（单测注入） */
  readFile?: (p: string) => Promise<Uint8Array>
}

/** 扩充单张 CUE；任何失败都返回 ok=false 的结果对象，不抛异常 */
export async function expandCueFile(cuePath: string, options: ExpandCueOptions = {}): Promise<CueExpansion> {
  const fail = (error: string): CueExpansion => ({ cuePath, ok: false, error, tracks: [] })
  try {
    const read = options.readFile ?? (async (p: string) => new Uint8Array(await fsPromises.readFile(p)))
    const stat = await fsPromises.stat(cuePath).catch(() => null)
    if (!stat || !stat.isFile() || stat.size <= 0) return fail('CUE 文件不存在或为空')
    if (stat.size > CUE_MAX_BYTES) return fail('CUE 文件过大')

    const buf = await read(cuePath)
    const text = decodeCueBuffer(buf)
    const sheet = parseCueSheet(text)
    if (sheet.tracks.length === 0) return fail('CUE 中没有解析到曲目')

    // FILE 引用 → 音频绝对路径
    const resolved = new Map<string, string | null>()
    for (const f of sheet.files) resolved.set(f, resolveCueAudioFile(cuePath, f))
    const fallback = fallbackAudioFile(cuePath)
    // 仍未解析的 FILE 统一落到兜底文件（常见于 CUE 只写 FILE "CDImage.wav" 而实际文件改过名）
    for (const f of sheet.files) {
      if (!resolved.get(f) && fallback) resolved.set(f, fallback)
    }
    const missing = sheet.files.filter((f) => !resolved.get(f))
    if (missing.length > 0 && sheet.files.length > 0) {
      return fail(`未找到 CUE 引用的音频文件：${missing.join(', ')}`)
    }
    if (sheet.files.length === 0 && fallback) {
      for (const t of sheet.tracks) resolved.set(t.file, fallback)
    }

    // 音频总时长：仅对「该文件下的末轨 endSec 为 null」的音频探测
    const needDuration = new Set<string>()
    for (const t of sheet.tracks) {
      if (t.endSec === null) {
        const audio = resolved.get(t.file) ?? fallback
        if (audio) needDuration.add(audio)
      }
    }
    let durations: Record<string, number> = {}
    if (needDuration.size > 0) {
      const probe = options.probeDurations ?? ((paths: string[]) => probeDurationsWithMpv(paths))
      try {
        durations = await probe([...needDuration])
      } catch {
        durations = {}
      }
    }

    const tracks: CueTrackDescriptor[] = []
    for (const t of sheet.tracks) {
      const audioPath = resolved.get(t.file) ?? fallback
      if (!audioPath) continue
      const total = durations[audioPath]
      const endSec = t.endSec ?? (typeof total === 'number' ? total : 0)
      if (endSec > 0 && endSec <= t.startSec + 0.001) continue
      const desc: CueTrackDescriptor = {
        audioPath,
        trackNo: t.number,
        title: t.title,
        artist: t.performer || sheet.performer || '未知艺术家',
        album: sheet.title || stemOf(cuePath),
        startSec: Math.round(t.startSec * 1000) / 1000,
        endSec: endSec > 0 ? Math.round(endSec * 1000) / 1000 : 0,
      }
      if (sheet.genre) desc.genre = sheet.genre
      if (sheet.year !== null) desc.year = sheet.year
      tracks.push(desc)
    }
    if (tracks.length === 0) return fail('CUE 曲目均无效（缺少可用音频或索引）')
    return { cuePath, ok: true, tracks }
  } catch (e) {
    return fail(String(e))
  }
}

/** 批量扩充（供扫描流程使用；单张失败不影响其他） */
export async function expandCueFiles(
  cuePaths: string[],
  options: ExpandCueOptions = {},
): Promise<CueExpansion[]> {
  const out: CueExpansion[] = []
  for (const p of cuePaths) out.push(await expandCueFile(p, options))
  return out
}
