/**
 * CUE Sheet 解析（共享纯函数，零依赖）
 *
 * 支持：
 * - 专辑级 TITLE / PERFORMER / REM GENRE / REM DATE / REM COMMENT
 * - 单个或多个 FILE "xxx.flac" WAVE（WAVE / MP3 / BINARY / AIFF / MOTOROLA 等均接受）
 * - TRACK NN AUDIO / TITLE / PERFORMER / SONGWRITER / INDEX 00|01 MM:SS:FF
 * - 引号内文本（含转义）；大小写不敏感；行尾注释不处理（CUE 无行内注释语法）
 *
 * 产出每个音轨的起止秒数（75 帧/秒换算），时间判定由播放层负责。
 */

/** 解析出的原始轨道（time 为相对整张镜像的秒数；未给 totalDuration 时末轨 endSec 为 null） */
export interface ParsedCueTrack {
  number: number
  title: string
  performer: string
  /** 所在 FILE 的原始文件名（CUE 内写的字符串，未解析为绝对路径） */
  file: string
  startSec: number
  /** 下一轨起点或所在文件总时长；未知时为 null（表示播到文件尾） */
  endSec: number | null
  songwriters: string[]
}

export interface ParsedCueSheet {
  /** 整张专辑 TITLE */
  title: string
  /** 整张专辑 PERFORMER */
  performer: string
  genre: string
  year: number | null
  comment: string
  /** CUE 中声明的 FILE 列表（去重，保持出现顺序） */
  files: string[]
  tracks: ParsedCueTrack[]
}

/** 曲目扩充结果（主进程 → 渲染层，每张 CUE 一条） */
export interface CueTrackDescriptor {
  /** 实际音频文件绝对路径 */
  audioPath: string
  trackNo: number
  title: string
  artist: string
  album: string
  genre?: string
  year?: number
  /** 相对音频文件的起止秒 */
  startSec: number
  endSec: number
}

export interface CueExpansion {
  cuePath: string
  ok: boolean
  error?: string
  tracks: CueTrackDescriptor[]
}

/** 解析引号包裹的字段值；未加引号时取整段（去首尾空白） */
export function parseCueValue(raw: string): string {
  const s = raw.trim()
  if (!s) return ''
  if (s.startsWith('"')) {
    let out = ''
    for (let i = 1; i < s.length; i++) {
      const ch = s[i]
      if (ch === '"') break
      out += ch
    }
    return out.trim()
  }
  // 未加引号：FILE 语法形如 FILE name.flac WAVE，取到最后一个空白前
  return s
}

/** MM:SS:FF（FF 为 1/75 秒帧）转秒；格式非法返回 null */
export function cueTimeToSeconds(value: string): number | null {
  const m = /^(\d+):(\d{1,2}):(\d{1,2})$/.exec(value.trim())
  if (!m) return null
  const mm = Number(m[1])
  const ss = Number(m[2])
  const ff = Number(m[3])
  if (!Number.isFinite(mm) || !Number.isFinite(ss) || !Number.isFinite(ff)) return null
  if (ss >= 60 || ff >= 75) return null
  return mm * 60 + ss + ff / 75
}

interface RawTrack {
  number: number
  title: string
  performer: string
  file: string
  startSec: number
  songwriters: string[]
}

/**
 * 解析 CUE 文本。
 * @param text 已解码的 CUE 文本
 * @param totalDurations 按 FILE 名或序号对应的音频总时长（秒）；缺省则末轨 endSec 为 null
 */
export function parseCueSheet(
  text: string,
  totalDurations?: Record<string, number> | ((file: string, index: number) => number | undefined),
): ParsedCueSheet {
  const sheet: ParsedCueSheet = {
    title: '', performer: '', genre: '', year: null, comment: '', files: [], tracks: [],
  }
  const rawTracks: RawTrack[] = []
  let curFile = ''
  let curTrack: RawTrack | null = null
  let pendingTitle = ''
  let pendingPerformer = ''
  let pendingSong: string[] = []

  const flushTrackMeta = (): void => {
    if (!curTrack) return
    curTrack.title = pendingTitle
    curTrack.performer = pendingPerformer
    curTrack.songwriters = pendingSong
    pendingTitle = ''
    pendingPerformer = ''
    pendingSong = []
  }

  const lines = text.split(/\r?\n/)
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) continue
    // 分离命令与余下内容（命令以空白分隔，首词大写）
    const spaceIdx = line.search(/\s/)
    const cmd = (spaceIdx < 0 ? line : line.slice(0, spaceIdx)).toUpperCase()
    const rest = spaceIdx < 0 ? '' : line.slice(spaceIdx + 1).trim()

    switch (cmd) {
      case 'REM': {
        const remMatch = /^([A-Za-z]+)\s+(.*)$/.exec(rest)
        if (!remMatch) break
        const key = remMatch[1].toUpperCase()
        const val = parseCueValue(remMatch[2])
        if (curTrack) break // 曲目内 REM 暂不映射
        if (key === 'GENRE') sheet.genre = val
        else if (key === 'DATE') {
          const y = /(\d{4})/.exec(val)
          sheet.year = y ? Number(y[1]) : null
        } else if (key === 'COMMENT') sheet.comment = val
        break
      }
      case 'TITLE': {
        const val = parseCueValue(rest)
        if (curTrack) pendingTitle = val
        else sheet.title = val
        break
      }
      case 'PERFORMER': {
        const val = parseCueValue(rest)
        if (curTrack) pendingPerformer = val
        else sheet.performer = val
        break
      }
      case 'SONGWRITER': {
        const val = parseCueValue(rest)
        if (curTrack && val) pendingSong.push(val)
        break
      }
      case 'FILE': {
        // FILE "name.flac" WAVE —— 取引号内容或首段
        const fileVal = parseCueFile(rest)
        if (!fileVal) break
        curFile = fileVal
        if (!sheet.files.includes(fileVal)) sheet.files.push(fileVal)
        break
      }
      case 'TRACK': {
        flushTrackMeta()
        const m = /^(\d{1,3})\b/.exec(rest)
        if (!m) { curTrack = null; break }
        const track: RawTrack = {
          number: Number(m[1]),
          title: '',
          performer: '',
          file: curFile,
          startSec: 0,
          songwriters: [],
        }
        rawTracks.push(track)
        curTrack = track
        break
      }
      case 'INDEX': {
        if (!curTrack) break
        const m = /^(\d{1,2})\s+(\S+)$/.exec(rest)
        if (!m) break
        const idxType = Number(m[1])
        const sec = cueTimeToSeconds(m[2])
        if (sec === null) break
        // INDEX 01 是正式曲目起点；只有 INDEX 00（前奏间隙）时退而用它
        if (idxType === 1) curTrack.startSec = sec
        else if (idxType === 0 && curTrack.startSec === 0) curTrack.startSec = sec
        break
      }
      default:
        break
    }
  }
  flushTrackMeta()

  // 计算每轨终点：同一 FILE 内的下一轨起点；该 FILE 末轨用总时长（若提供）
  for (let i = 0; i < rawTracks.length; i++) {
    const t = rawTracks[i]
    let endSec: number | null = null
    let nextSameFile: RawTrack | null = null
    for (let j = i + 1; j < rawTracks.length; j++) {
      if (rawTracks[j].file === t.file) { nextSameFile = rawTracks[j]; break }
    }
    if (nextSameFile) {
      endSec = nextSameFile.startSec
    } else if (totalDurations) {
      const total = typeof totalDurations === 'function'
        ? totalDurations(t.file, sheet.files.indexOf(t.file))
        : lookupTotal(totalDurations, t.file)
      if (typeof total === 'number' && Number.isFinite(total) && total > t.startSec) endSec = total
    }
    sheet.tracks.push({
      number: t.number,
      title: t.title || `Track ${String(t.number).padStart(2, '0')}`,
      performer: t.performer || sheet.performer,
      file: t.file,
      startSec: t.startSec,
      endSec,
      songwriters: t.songwriters,
    })
  }
  return sheet
}

function lookupTotal(map: Record<string, number>, file: string): number | undefined {
  if (file in map) return map[file]
  // CUE 的 FILE 名可能是反斜杠 / 大小写差异
  const norm = (s: string) => s.replace(/\\/g, '/').toLowerCase()
  const target = norm(file)
  for (const k of Object.keys(map)) {
    if (norm(k) === target) return map[k]
  }
  return undefined
}

/** 解析 FILE 命令余下部分：`"name.flac" WAVE` 或 `name.flac WAVE` */
export function parseCueFile(rest: string): string {
  const s = rest.trim()
  if (!s) return ''
  if (s.startsWith('"')) {
    const end = s.indexOf('"', 1)
    if (end > 1) return s.slice(1, end).trim()
    return s.slice(1).trim()
  }
  // 无引号：最后一段是格式类型（WAVE/MP3/...）
  const m = /^(.*)\s+[A-Za-z0-9]+$/.exec(s)
  return (m ? m[1] : s).trim()
}
