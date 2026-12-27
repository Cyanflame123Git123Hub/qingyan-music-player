/**
 * 音频文件元数据轻量解析器（零依赖，纯 Uint8Array 解析）
 *
 * 支持格式：
 * - MP3 / AAC：ID3v2.3/v2.4 文本标签（全量 T* 帧 + COMM/TXXX）、ID3v1 尾部标签
 * - FLAC：原生 Vorbis Comment（全部键值对，含自定义字段）
 * - M4A / MP4（iTunes）：moov → udta → meta → ilst 标签 atom
 * - OGG Vorbis / Opus：Vorbis Comment 键值对
 *
 * 设计原则：
 * - 不引入任何第三方依赖（仅复用主/渲染共享的纯函数）
 * - 常规扫描只读文件头部（前 16KB）；歌曲详情的「全量分析」读取头 2MB + 尾 128KB
 * - 解析失败 / 无标签时返回空对象，调用方退化为文件名推断
 */

import { parseReleaseDateTag } from '../../shared/releasePlatform'

/** 单条解析出来的标签（供歌曲详情页展示「自动分析出的全部数据」） */
export interface AudioTagEntry {
  /** 原始标签名（TIT2 / TITLE / ©nam / ID3v1:TIT2 等） */
  raw: string
  /** 规范字段名（title / artist / ...，未知字段为 user:<name>） */
  field: string
  /** 中文展示名 */
  label: string
  /** 解析值 */
  value: string | number
  /** 来源格式 */
  source: 'ID3v2' | 'Vorbis' | 'MP4' | 'ID3v1' | 'APEv2'
}

/** 细粒度解析结果：字段字典 + 全部标签明细 + 识别到的容器格式 */
export interface AudioTagParseResult {
  fields: Record<string, string | number>
  entries: AudioTagEntry[]
  format: string
}

/** 规范字段的中文标签（未知字段回退为「自定义标签 <key>」） */
export const AUDIO_FIELD_LABELS: Record<string, string> = {
  title: '标题',
  artist: '艺术家',
  album: '专辑',
  albumArtist: '专辑艺术家',
  genre: '流派',
  year: '年份',
  releaseDate: '发行日期',
  date: '录制日期',
  track: '曲目号',
  disc: '光盘号',
  composer: '作曲',
  lyricist: '作词',
  conductor: '指挥',
  comment: '注释',
  copyright: '版权',
  publisher: '出版方',
  bpm: 'BPM',
  key: '调式',
  encodedBy: '编码者',
  encoder: '编码工具',
  language: '语言',
  isrc: 'ISRC',
  sortKey: '排序键',
  sortTitle: '排序标题',
  sortArtist: '排序艺术家',
  sortAlbum: '排序专辑',
  subtitle: '副标题',
  vendor: '厂商',
}

export function audioFieldLabel(field: string): string {
  if (field.startsWith('user:')) return `自定义标签 ${field.slice(5)}`
  return AUDIO_FIELD_LABELS[field] ?? field
}

/** ID3 文本标签映射：标签 ID → Song 字段名（含全部常见 T* 帧） */
const TEXT_TAG_MAP: Record<string, string> = {
  TIT2: 'title',
  TPE1: 'artist',
  TPE2: 'albumArtist',
  TALB: 'album',
  TCON: 'genre',
  TYER: 'year',
  TDRC: 'year', // B6：v2.4 录制日期帧（完整 ISO 时间戳，年份部分取 number，完整日期另存 releaseDate）
  TDRL: 'releaseDate', // ID3v2.4 发行时间帧
  TDAT: 'date',
  TRCK: 'track',
  TPOS: 'disc',
  TCOM: 'composer',
  TEXT: 'lyricist',
  TOLY: 'lyricist',
  TPE3: 'conductor',
  TCOP: 'copyright', // C1：版权来源标签
  TPUB: 'publisher',
  TBPM: 'bpm',
  TKEY: 'key',
  TENC: 'encodedBy',
  TSSE: 'encoder',
  TLAN: 'language',
  TSRC: 'isrc',
  TSO2: 'sortKey',
  TSOT: 'sortTitle',
  TSOA: 'sortAlbum',
  TSOP: 'sortArtist',
  TIT3: 'subtitle',
}

/** ID3v1 数字流派表（标准 148 项中的常见项；TCON 形如 "(17)" 也复用） */
const ID3_GENRES: string[] = [
  'Blues', 'Classic Rock', 'Country', 'Dance', 'Disco', 'Funk', 'Grunge', 'Hip-Hop',
  'Jazz', 'Metal', 'New Age', 'Oldies', 'Other', 'Pop', 'R&B', 'Rap', 'Reggae', 'Rock',
  'Techno', 'Industrial', 'Alternative', 'Ska', 'Death Metal', 'Pranks', 'Soundtrack',
  'Euro-Techno', 'Ambient', 'Trip-Hop', 'Vocal', 'Jazz+Funk', 'Fusion', 'Trance',
  'Classical', 'Instrumental', 'Acoustic', 'Humor', 'Speech', 'Sound Clip', 'Gospel',
  'Noise', 'AlternRock', 'Bass', 'Soul', 'Punk', 'Space', 'Meditative', 'Instrumental Pop',
  'Instrumental Rock', 'Ethnic', 'Gothic', 'Darkwave', 'Techno-Industrial', 'Electronic',
  'Pop-Folk', 'Eurodance', 'Dream', 'Southern Rock', 'Comedy', 'Cult', 'Gangsta',
  'Top 40', 'Christian Rap', 'Pop/Funk', 'Jungle', 'Native American', 'Cabaret', 'New Wave',
  'Psychadelic', 'Rave', 'Showtunes', 'Trailer', 'Lo-Fi', 'Tribal', 'Acid Punk', 'Acid Jazz',
  'Polka', 'Retro', 'Musical', 'Rock & Roll', 'Hard Rock', 'Folk', 'Folk-Rock',
  'National Folk', 'Swing', 'Fast Fusion', 'Bebob', 'Latin', 'Revival', 'Celtic', 'Bluegrass',
  'Avantgarde', 'Gothic Rock', 'Progressive Rock', 'Psychedelic Rock', 'Symphonic Rock',
  'Slow Rock', 'Big Band', 'Chorus', 'Easy Listening', 'Acoustic', 'Humour', 'Speech',
  'Chanson', 'Opera', 'Chamber Music', 'Sonata', 'Symphony', 'Booty Bass', 'Primus',
  'Porn Groove', 'Satire', 'Slow Jam', 'Club', 'Tango', 'Samba', 'Folklore', 'Ballad',
  'Power Ballad', 'Rhythmic Soul', 'Freestyle', 'Duet', 'Punk Rock', 'Drum Solo', 'Acapella',
  'Euro-House', 'Dance Hall',
]

/** 将 ID3 数字流派字符串（如 "(17)"、"17"）转为流派名；非数字原样返回 */
export function decodeId3Genre(value: string): string {
  const m = value.trim().match(/^\((\d+)\)/)
  const n = m ? parseInt(m[1], 10) : /^\d+$/.test(value.trim()) ? parseInt(value, 10) : -1
  return n >= 0 && n < ID3_GENRES.length ? ID3_GENRES[n] : value.trim()
}

/** 从头部字节与扩展名推断容器格式 */
function detectFormat(data: Uint8Array, filePath: string): string {
  const ext = (filePath.toLowerCase().split('.').pop() ?? '').toUpperCase()
  if (data.length >= 4) {
    if (data[0] === 0x49 && data[1] === 0x44 && data[2] === 0x33) return 'MP3 (ID3v2)'
    if (data[0] === 0x66 && data[1] === 0x4c && data[2] === 0x61 && data[3] === 0x43) return 'FLAC'
    if (data[0] === 0x4f && data[1] === 0x67 && data[2] === 0x47 && data[3] === 0x53) return 'OGG'
    if (data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46) return 'WAV'
    if (data[0] === 0 && data[1] === 0 && data[2] === 0 && data[4] === 0x66 &&
      data[5] === 0x74 && data[6] === 0x79 && data[7] === 0x70) return 'M4A / MP4'
    // A6/F1 新增格式：APE（Monkey's Audio）/ DSF（DSD）/ MKA（Matroska）
    if (fourCC(data, 0) === 'MAC ') return 'APE'
    if (fourCC(data, 0) === 'DSD ') return 'DSF (DSD)'
    if (data[0] === 0x1a && data[1] === 0x45 && data[2] === 0xdf && data[3] === 0xa3) {
      return 'MKA (Matroska)'
    }
  }
  if (data.length >= 12 && fourCC(data, 0) === 'FORM' &&
    (fourCC(data, 8) === 'AIFF' || fourCC(data, 8) === 'AIFC')) return 'AIFF'
  return ext || '未知格式'
}

/**
 * 读取 8 字节小端无符号整数（DSF 头部的 ID3v2 指针）。
 * 超出安全整数范围时返回 -1（视为无效指针，不解析）。
 */
function readUint64LE(data: Uint8Array, offset: number): number {
  if (offset + 8 > data.length) return -1
  let value = 0
  let scale = 1
  for (let i = 0; i < 8; i++) {
    value += data[offset + i] * scale
    scale *= 256
  }
  return Number.isSafeInteger(value) ? value : -1
}

/**
 * 遍历 AIFF / AIFC 的 IFF chunk，命中 `ID3 ` 时按 ID3v2 解析。
 *
 * AIFF 没有固定的标签位置，ID3 通常作为独立 chunk 挂在音频块之后；
 * 头部 16KB 内命中就解析，命中不了由扫描侧回退读尾部（见 TAIL_TAG_EXTS）。
 */
function parseAiffChunks(
  data: Uint8Array,
  result: Record<string, string | number>,
  entries?: AudioTagEntry[],
): void {
  let offset = 12 // FORM(4) + size(4) + type(4)
  while (offset + 8 <= data.length) {
    const id = fourCC(data, offset)
    const size = readUint32BE(data, offset + 4)
    const body = offset + 8
    if (size <= 0 || body > data.length) break
    if (id === 'ID3 ') {
      parseId3v2(data.subarray(body, Math.min(data.length, body + size)), result, entries)
      return
    }
    // IFF 规范：chunk 长度为奇数时补 1 字节对齐
    offset = body + size + (size % 2)
  }
}

/**
 * 解析 DSF 头部：偏移 20 起的 8 字节是 ID3v2 指针（小端）。
 * 指针落在已读范围内才解析——DSF 的标签通常在文件尾部，
 * 由扫描侧回退读尾部补上（见 TAIL_TAG_EXTS）。
 */
function parseDsfHeader(
  data: Uint8Array,
  result: Record<string, string | number>,
  entries?: AudioTagEntry[],
): void {
  const id3Offset = readUint64LE(data, 20)
  if (id3Offset > 0 && id3Offset + 10 <= data.length) {
    parseId3v2(data.subarray(id3Offset), result, entries)
  }
}

type EntrySink = AudioTagEntry[] | undefined

function pushEntry(
  sink: EntrySink,
  fields: Record<string, string | number>,
  source: AudioTagEntry['source'],
  raw: string,
  field: string,
  value: string | number,
): void {
  if (value === '' || value === null || value === undefined) return
  fields[field] = value
  if (sink) sink.push({ raw, field, label: audioFieldLabel(field), value, source })
}

/**
 * 从音频文件头部字节解析元数据（ID3v2 / FLAC / MP4 / OGG）。
 * @param data 文件头部字节（常规扫描前 16KB；全量分析可传头 2MB）
 * @param filePath 文件路径（用于按扩展名分发解析器）
 * @returns 解析到的元数据字段，无标签时返回空对象
 */
export function parseAudioHeader(
  data: Uint8Array,
  filePath: string,
): Record<string, string | number> {
  return parseAudioHeaderDetailed(data, filePath).fields
}

/**
 * 细粒度解析文件头部：同时返回字段字典与全部标签明细（含自定义标签）。
 * 与 parseAudioHeader 共用同一套解析路径，避免「详情展示」与「曲库入库」口径不一致。
 */
export function parseAudioHeaderDetailed(
  data: Uint8Array,
  filePath: string,
): AudioTagParseResult {
  const ext = filePath.toLowerCase().split('.').pop() ?? ''
  const entries: AudioTagEntry[] = []
  const fields: Record<string, string | number> = {}
  const result: AudioTagParseResult = { fields, entries, format: detectFormat(data, filePath) }

  // 魔数嗅探优先：根据文件头前 4 字节判断真实容器格式
  if (data.length >= 4) {
    if (data[0] === 0x49 && data[1] === 0x44 && data[2] === 0x33) {
      parseId3v2(data, fields, entries); return result
    }
    if (data[0] === 0x66 && data[1] === 0x4c && data[2] === 0x61 && data[3] === 0x43) {
      parseFlacVorbis(data, fields, entries); return result
    }
    if (data[0] === 0x00 && data[1] === 0x00 && data[2] === 0x00 &&
      data[4] === 0x66 && data[5] === 0x74 && data[6] === 0x79 && data[7] === 0x70) {
      parseMp4Atom(data, fields, entries); return result
    }
    if (data[0] === 0x4f && data[1] === 0x67 && data[2] === 0x47 && data[3] === 0x53) {
      parseOggComment(data, fields, entries); return result
    }
    if (data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46) return result
    // AIFF / AIFC：ID3v2 作为独立 chunk 挂在容器里
    if (data.length >= 12 && fourCC(data, 0) === 'FORM' &&
      (fourCC(data, 8) === 'AIFF' || fourCC(data, 8) === 'AIFC')) {
      parseAiffChunks(data, fields, entries); return result
    }
    // DSF：头部给出 ID3v2 指针（标签本身常在文件尾部）
    if (fourCC(data, 0) === 'DSD ') {
      parseDsfHeader(data, fields, entries); return result
    }
  }

  // 降级：按扩展名匹配
  switch (ext) {
    case 'mp3':
    case 'aac':
      parseId3v2(data, fields, entries); break
    case 'flac':
      parseFlacVorbis(data, fields, entries); break
    case 'm4a':
    case 'm4b':
    case 'mp4':
    case 'm4p':
      parseMp4Atom(data, fields, entries); break
    case 'ogg':
    case 'oga':
    case 'opus':
      parseOggComment(data, fields, entries); break
    // 头部魔数被截断（例如只取到前几字节）时按扩展名兜底
    case 'aiff':
    case 'aif':
      parseAiffChunks(data, fields, entries); break
    case 'dsf':
      parseDsfHeader(data, fields, entries); break
    default:
      break
  }
  return result
}

/**
 * 解析文件尾部标签（ID3v1 128 字节 / APEv2 尾部 / 可选尾部 ID3v2）。
 *
 * @param tail 文件末尾一段字节（ID3v1/APEv2 需 ≥128 字节；尾部 ID3v2 建议取 128KB）
 * @param options.searchId3v2 AIFF / DSF 等容器把 ID3v2 放在文件尾部：
 *   尾部没有 ID3v1 / APEv2 时，从后往前搜 'ID3' 魔数并解析（默认关闭，扫描侧按格式开启）
 */
export function parseAudioTailDetailed(
  tail: Uint8Array,
  options: { searchId3v2?: boolean } = {},
): AudioTagParseResult {
  const entries: AudioTagEntry[] = []
  const fields: Record<string, string | number> = {}
  const result: AudioTagParseResult = { fields, entries, format: '' }

  // ID3v1：末尾 128 字节以 "TAG" 开头
  const tagStart = tail.length >= 128 && tail[tail.length - 128] === 0x54 &&
    tail[tail.length - 127] === 0x41 && tail[tail.length - 126] === 0x47
    ? tail.length - 128 : -1
  if (tagStart >= 0) {
    const block = tail.subarray(tagStart, tagStart + 128)
    const dec = (start: number, len: number) => decodeLatin1(block.subarray(start, start + len)).replace(/\0.*$/, '').trim()
    const id3v1Pairs: Array<[string, string, string]> = [
      ['TIT2', 'title', dec(3, 30)],
      ['TPE1', 'artist', dec(33, 30)],
      ['TALB', 'album', dec(63, 30)],
      ['TYER', 'year', dec(93, 4)],
    ]
    for (const [raw, field, value] of id3v1Pairs) {
      if (!value) continue
      if (field === 'year') {
        const y = parseYear(value)
        if (y !== null) pushEntry(entries, fields, 'ID3v1', raw, field, y)
      } else {
        pushEntry(entries, fields, 'ID3v1', raw, field, value)
      }
    }
    // ID3v1 注释 30 字节；若第 29 字节为 0 且第 30 字节非 0，则第 30 字节是曲目号
    const commentRaw = block.subarray(97, 127)
    const hasTrack = commentRaw[28] === 0 && commentRaw[29] !== 0
    const comment = decodeLatin1(commentRaw.subarray(0, hasTrack ? 28 : 30)).replace(/\0.*$/, '').trim()
    if (comment) pushEntry(entries, fields, 'ID3v1', 'COMM', 'comment', comment)
    if (hasTrack) pushEntry(entries, fields, 'ID3v1', 'TRCK', 'track', commentRaw[29])
    const genre = block[127]
    if (genre < ID3_GENRES.length) pushEntry(entries, fields, 'ID3v1', 'TCON', 'genre', ID3_GENRES[genre])
  }

  // APEv2 尾部：末尾 32 字节魔数 "APETAGEX"，前 32 字节为版本/大小/项数
  if (tail.length >= 64) {
    const end = tail.length
    if (fourCC(tail, end - 32) === 'APETAGEX') {
      const tagSize = readUint32LE(tail, end - 24)
      const itemCount = readUint32LE(tail, end - 16)
      const start = end - 32 - tagSize
      if (start >= 0 && itemCount > 0 && itemCount < 512) {
        let off = start
        for (let i = 0; i < itemCount; i++) {
          if (off + 8 > end - 32) break
          const valSize = readUint32LE(tail, off)
          const flags = readUint32LE(tail, off + 4)
          off += 8
          const keyEnd = tail.indexOf(0, off)
          if (keyEnd < 0 || keyEnd > off + 64) break
          const key = new TextDecoder('utf-8').decode(tail.subarray(off, keyEnd))
          off = keyEnd + 1
          if (off + valSize > end) break
          const value = new TextDecoder('utf-8').decode(tail.subarray(off, off + valSize))
          off += valSize
          // bit 1 表示 UTF-16（含 BOM 结尾），这里只展示 UTF-8/ASCII 文本
          if ((flags & 0x2) !== 0 || !value || !key) continue
          const norm = key.toUpperCase()
          const APE_MAP: Record<string, string> = {
            TITLE: 'title', ARTIST: 'artist', ALBUM: 'album', GENRE: 'genre',
            YEAR: 'year', DATE: 'date', TRACK: 'track', COMPOSER: 'composer',
            COMMENT: 'comment', COPYRIGHT: 'copyright', ALBUMARTIST: 'albumArtist',
          }
          const field = APE_MAP[norm] ?? `user:${key}`
          if (field === 'year') {
            const y = parseYear(value)
            if (y !== null) pushEntry(entries, fields, 'APEv2', `APEv2:${key}`, field, y)
          } else {
            pushEntry(entries, fields, 'APEv2', `APEv2:${key}`, field, value)
          }
        }
      }
    }
  }
  // AIFF / DSF 的 ID3v2 常在文件尾部：没有 ID3v1 / APEv2 时按魔数从后往前找。
  // 限制尝试次数，避免异常文件（全是 0x49 0x44 0x33 的随机数据）空转。
  if (options.searchId3v2 && entries.length === 0 && tail.length >= 10) {
    let attempts = 0
    for (let idx = tail.length - 10; idx >= 0 && attempts < 16; idx--) {
      if (tail[idx] !== 0x49 || tail[idx + 1] !== 0x44 || tail[idx + 2] !== 0x33) continue
      attempts++
      const before = entries.length
      parseId3v2(tail.subarray(idx), fields, entries)
      if (entries.length > before) break
    }
  }
  return result
}

/** 解析年份字段（取开头 4 位数字） */
function parseYear(value: string): number | null {
  const m = value.match(/^(\d{4})/)
  const y = m ? parseInt(m[1], 10) : parseInt(value, 10)
  return Number.isFinite(y) && y > 0 ? y : null
}

// ============================================================================
// ID3v2 解析（MP3）
// ============================================================================

/**
 * 解析 ID3v2 标签（v2.3 / v2.4）。
 * 标签结构：
 *   魔数(3) + 版本(2) + 标志(1) + 大小(4, 无符号大端)
 *   紧随其后的是各帧：ID(4) + 大小(4) + 标志(2) + 数据
 * v2.4 帧大小使用同步安全整数（每字节最高位清零）；v2.3 使用普通无符号大端。
 */
function parseId3v2(
  data: Uint8Array,
  result: Record<string, string | number>,
  entries?: AudioTagEntry[],
): void {
  if (data.length < 10) return

  // 魔数检查：0x49 0x44 0x33 = "ID3"
  if (data[0] !== 0x49 || data[1] !== 0x44 || data[2] !== 0x33) return

  const majorVersion = data[3]
  if (majorVersion < 2 || majorVersion > 4) return

  // 标签大小（syncsafe 编码）
  const tagSize = syncSafeUint32(data, 6)
  if (tagSize === 0 || 10 + tagSize > data.length) return

  const isV24 = majorVersion >= 4
  let offset = 10
  const tagEnd = 10 + tagSize

  while (offset + 10 <= tagEnd && offset + 10 <= data.length) {
    // 帧 ID：4 字节 ASCII 字母/数字（B7：校验收紧，4 字节全合法才进入解析）
    const b0 = data[offset]
    const b1 = data[offset + 1]
    const b2 = data[offset + 2]
    const b3 = data[offset + 3]
    const isValidFrameId =
      (b0 >= 0x30 && b0 <= 0x5a) && // 0-9 或 A-Z
      (b1 >= 0x30 && b1 <= 0x5a) &&
      (b2 >= 0x30 && b2 <= 0x5a) &&
      (b3 >= 0x30 && b3 <= 0x5a)
    if (!isValidFrameId) break

    const frameId = String.fromCharCode(b0, b1, b2, b3)

    const frameSize = isV24
      ? syncSafeUint32(data, offset + 4)
      : readUint32BE(data, offset + 4)

    if (frameSize === 0 || offset + 10 + frameSize > data.length) break

    const frameData = data.subarray(offset + 10, offset + 10 + frameSize)

    // 解析文本帧（T 开头）：命中的写规范字段，未命中的 T* 帧也作为自定义标签收集
    if (frameId[0] === 'T' && frameId !== 'TXXX') {
      const value = parseTextFrame(frameData)
      if (value !== '') {
        const field = TEXT_TAG_MAP[frameId] ?? `user:${frameId}`
        if (field === 'year' || field === 'bpm' || field === 'track' || field === 'disc') {
          const y = parseYear(value)
          if (y !== null) pushEntry(entries, result, 'ID3v2', frameId, field, y)
          // TDRC 常含完整日期：保留年份字段的同时把可解析日期写入 releaseDate，供发行信息回填
          if (frameId === 'TDRC' && parseReleaseDateTag(value) !== undefined) {
            result.releaseDate = value
          }
        } else if (field === 'genre') {
          pushEntry(entries, result, 'ID3v2', frameId, field, decodeId3Genre(value))
        } else {
          pushEntry(entries, result, 'ID3v2', frameId, field, value)
        }
      }
    } else if (frameId === 'TXXX') {
      // 用户自定义文本帧：encoding(1) + description(以 0 结尾) + value
      const parsed = parseDescriptionValueFrame(frameData)
      if (parsed) pushEntry(entries, result, 'ID3v2', `TXXX:${parsed.key}`, `user:${parsed.key}`, parsed.value)
    } else if (frameId === 'COMM') {
      // 注释帧：encoding(1) + language(3) + short description(以 0 结尾) + comment
      if (frameData.length >= 5) {
        const sub = frameData.subarray(4)
        const parsed = parseDescriptionValueFrame(sub, frameData[0])
        if (parsed) pushEntry(entries, result, 'ID3v2', `COMM:${parsed.key}`, 'comment', parsed.value)
      }
    }

    offset += 10 + frameSize
  }
}

/** 同步安全无符号 32 位整数（v2.4）：每字节最高位清零 */
function syncSafeUint32(data: Uint8Array, offset: number): number {
  return ((data[offset] & 0x7f) << 21) |
    ((data[offset + 1] & 0x7f) << 14) |
    ((data[offset + 2] & 0x7f) << 7) |
    (data[offset + 3] & 0x7f)
}

/** 普通无符号大端 32 位整数 */
function readUint32BE(data: Uint8Array, offset: number): number {
  return (
    (data[offset] << 24) |
    (data[offset + 1] << 16) |
    (data[offset + 2] << 8) |
    data[offset + 3]
  ) >>> 0
}

/**
 * 解析文本帧数据。
 * 首字节为编码（0=Latin-1, 1=UTF-16 with BOM, 2=UTF-16BE, 3=UTF-8），后续为文本。
 * 多值文本帧（如 TCON 多流派）以 \0 分隔，只取第一个值。
 */
function parseTextFrame(frameData: Uint8Array): string {
  if (frameData.length < 2) return ''
  const encoding = frameData[0]
  const textBytes = frameData.subarray(1)

  let text: string
  switch (encoding) {
    case 1:
      // UTF-16 with BOM
      text = decodeUtf16(textBytes)
      break
    case 2:
      // UTF-16BE
      text = decodeUtf16BE(textBytes)
      break
    case 3:
      // UTF-8
      text = new TextDecoder('utf-8').decode(textBytes)
      break
    case 0:
    default:
      // ISO-8859-1 / Latin-1
      text = decodeLatin1(textBytes)
      break
  }

  // 去除尾随 \0 空字节，取第一个值（多值以 \0 分隔）
  const nulIdx = text.indexOf('\0')
  if (nulIdx >= 0) text = text.slice(0, nulIdx)
  return text.trim()
}

/** 解析「描述 + 值」型帧（TXXX / COMM），按编码定位终止空字符 */
function parseDescriptionValueFrame(
  frameData: Uint8Array,
  encoding?: number,
): { key: string; value: string } | null {
  if (frameData.length < 2) return null
  const enc = encoding ?? frameData[0]
  const body = encoding === undefined ? frameData.subarray(1) : frameData
  const unit = enc === 1 || enc === 2 ? 2 : 1
  let sep = -1
  for (let i = 0; i + unit <= body.length; i += unit) {
    const isZero = unit === 1
      ? body[i] === 0
      : body[i] === 0 && body[i + 1] === 0
    if (isZero) { sep = i; break }
  }
  if (sep < 0) return null
  const decode = (bytes: Uint8Array): string => {
    if (enc === 1) return decodeUtf16(bytes)
    if (enc === 2) return decodeUtf16BE(bytes)
    if (enc === 3) return new TextDecoder('utf-8').decode(bytes)
    return decodeLatin1(bytes)
  }
  const key = decode(body.subarray(0, sep)).trim()
  const value = decode(body.subarray(sep + unit)).replace(/\0+$/, '').trim()
  if (!key || !value) return null
  return { key, value }
}

/** 解码 Latin-1（ISO-8859-1）字节：0x00-0xFF 与 Unicode 一一对应 */
function decodeLatin1(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i])
  }
  return out
}

/** 解码 UTF-16（带 BOM 或无 BOM）字节流。
 * M2 修复：原实现 `const start = isBigEndian ? 2 : 2` 恒等于 2，
 * 在帧内不带 BOM（ID3v2.4 常见做法）时直接跳过首字符；
 * 在帧内带 BOM 时 BOM 又被下面的 `code !== 0` 过滤掉，结果首字符仍丢失。
 * 现根据首 2 字节是否为 BOM 决定 start。
 */
function decodeUtf16(bytes: Uint8Array): string {
  if (bytes.length < 2) return ''
  // 检查 BOM：0xFE 0xFF = 大端，0xFF 0xFE = 小端。
  // 若首 2 字节不是 BOM，则视为无 BOM，start 从 0 开始。
  const hasBOMBE = bytes[0] === 0xfe && bytes[1] === 0xff
  const hasBOMLE = bytes[0] === 0xff && bytes[1] === 0xfe
  // ID3v2.3/v2.4 编码 1 默认 Little Endian，仅当显式 BOM 为 BE 时才切换
  const isBigEndian = hasBOMBE
  const hasBOM = hasBOMBE || hasBOMLE
  const start = hasBOM ? 2 : 0
  const charCodes: number[] = []
  for (let i = start; i + 1 < bytes.length; i += 2) {
    const code = isBigEndian
      ? (bytes[i] << 8) | bytes[i + 1]
      : (bytes[i + 1] << 8) | bytes[i]
    if (code !== 0) charCodes.push(code)
  }
  return charCodes.map((c) => String.fromCharCode(c)).join('')
}

/** 解码 UTF-16BE 字节流 */
function decodeUtf16BE(bytes: Uint8Array): string {
  const charCodes: number[] = []
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const code = (bytes[i] << 8) | bytes[i + 1]
    if (code !== 0) charCodes.push(code)
  }
  return charCodes.map((c) => String.fromCharCode(c)).join('')
}

// ============================================================================
// FLAC Vorbis Comment 解析（FLAC）
// ============================================================================

/**
 * 解析 FLAC 文件中的 Vorbis Comment 元数据。
 *
 * FLAC 结构：
 *   "fLaC"(4) + 块头(4: 最后一块标志1bit + 块类型7bit + 块长度24bit) × N
 *   块类型 0x04 = Vorbis Comment：
 *     预键值对数(uint32 LE) + 厂商长度(uint32 LE) + 厂商字节
 *     + 后续键值对
 *
 * 键值对格式（Vorbis Comment）：
 *   长度(uint32 LE) + 键值数据（键=值，键为大写 ASCII）
 */
function parseFlacVorbis(
  data: Uint8Array,
  result: Record<string, string | number>,
  entries?: AudioTagEntry[],
): void {
  if (data.length < 4) return

  // 魔数检查："fLaC"
  if (data[0] !== 0x66 || data[1] !== 0x4c || data[2] !== 0x61 || data[3] !== 0x43) return

  let offset = 4
  // FLAC 可有多块：找 Vorbis Comment 块（类型 0x04）
  while (offset + 4 <= data.length) {
    const blockHeader = data[offset]
    const isLastBlock = (blockHeader & 0x80) !== 0
    const blockType = blockHeader & 0x7f
    const blockLength = (data[offset + 1] << 16) | (data[offset + 2] << 8) | data[offset + 3]

    if (blockType === 0x04) {
      // Vorbis Comment 块
      const blockData = data.subarray(offset + 4, offset + 4 + blockLength)
      parseVorbisComment(blockData, result, entries, 'Vorbis')
      break
    }

    offset += 4 + blockLength
    if (isLastBlock) break
  }
}

/** Vorbis Comment 键值映射（覆盖全部常见字段，含自定义键兜底） */
const VORBIS_MAP: Record<string, string> = {
  TITLE: 'title',
  ARTIST: 'artist',
  ALBUM: 'album',
  ALBUMARTIST: 'albumArtist',
  GENRE: 'genre',
  DATE: 'year',
  YEAR: 'year',
  TRACKNUMBER: 'track',
  DISCNUMBER: 'disc',
  COMPOSER: 'composer',
  LYRICIST: 'lyricist',
  CONDUCTOR: 'conductor',
  COMMENT: 'comment',
  DESCRIPTION: 'comment',
  COPYRIGHT: 'copyright',
  PUBLISHER: 'publisher',
  LABEL: 'publisher',
  BPM: 'bpm',
  KEY: 'key',
  ENCODED_BY: 'encodedBy',
  ENCODER: 'encoder',
  LANGUAGE: 'language',
  ISRC: 'isrc',
  TITLESORT: 'sortTitle',
  ARTISTSORT: 'sortArtist',
  ALBUMSORT: 'sortAlbum',
  SUBTITLE: 'subtitle',
}

/**
 * 解析 Vorbis Comment 块数据。
 * 块内布局（Vorbis 注释头）：
 *   vendor_len(uint32 LE, 偏移 0) + vendor_string(vendor_len 字节)
 *   + num_comments(uint32 LE) + 各 comment 条目
 *
 * 每条 comment：length(uint32 LE) + key=value（UTF-8）
 */
function parseVorbisComment(
  data: Uint8Array,
  result: Record<string, string | number>,
  entries?: AudioTagEntry[],
  source: AudioTagEntry['source'] = 'Vorbis',
): void {
  if (data.length < 8) return

  // vendor_len 从偏移 0 开始（不是 4！原 bug 导致读错位置）
  const vendorLen = readUint32LE(data, 0)
  const vendorEnd = 4 + vendorLen
  if (vendorEnd + 4 > data.length) return

  // num_comments 紧跟 vendor string 之后
  const numComments = readUint32LE(data, vendorEnd)
  let offset = vendorEnd + 4

  for (let i = 0; i < numComments; i++) {
    if (offset + 4 > data.length) break
    const entryLen = readUint32LE(data, offset)
    offset += 4
    if (offset + entryLen > data.length) break

    const entryBytes = data.subarray(offset, offset + entryLen)
    const entry = new TextDecoder('utf-8').decode(entryBytes)
    offset += entryLen

    const eqIdx = entry.indexOf('=')
    if (eqIdx < 0) continue
    const key = entry.slice(0, eqIdx).toUpperCase()
    const value = entry.slice(eqIdx + 1).trim()
    if (!value) continue

    const field = VORBIS_MAP[key] ?? `user:${key}`
    if (field === 'year' || field === 'bpm' || field === 'track' || field === 'disc') {
      const y = parseYear(value)
      if (y !== null) pushEntry(entries, result, source, key, field, y)
    } else {
      pushEntry(entries, result, source, key, field, value)
    }
  }
}

/** 读取无符号小端 32 位整数 */
function readUint32LE(data: Uint8Array, offset: number): number {
  return (
    data[offset] |
    (data[offset + 1] << 8) |
    (data[offset + 2] << 16) |
    (data[offset + 3] * 0x1000000)
  ) >>> 0
}

// ============================================================================
// M4A / MP4 (iTunes) Atom 解析
// ============================================================================

/** MP4 Atom 标签映射：atom 4CC → Song 字段名 */
const MP4_TAG_MAP: Record<string, string> = {
  '\xa9nam': 'title',
  '\xa9ART': 'artist',
  'aART': 'albumArtist',
  '\xa9alb': 'album',
  '\xa9gen': 'genre',
  '\xa9day': 'year',
  '\xa9wrt': 'composer',
  '\xa9lyr': 'lyricist',
  '\xa9cmt': 'comment',
  'cprt': 'copyright',
  '\xa9pub': 'publisher',
  'tmpo': 'bpm',
  'trkn': 'track',
  'disk': 'disc',
  'rtng': 'user:contentRating',
  'cpil': 'user:compilation',
  'soal': 'sortAlbum',
  'soaa': 'sortAlbum',
  'soar': 'sortArtist',
  'sonm': 'sortTitle',
  'desc': 'subtitle',
  '\xa9too': 'encoder',
}

/**
 * 解析 MP4/M4A（iTunes）文件的元数据。
 *
 * MP4 结构（ISO BMFF）：顶层 atom 序列，每个 atom = size(4, BE) + type(4, 4CC) + payload
 *   moov → udta → meta（meta 有 4 字节 version/flags 前缀）→ ilst → 子 atom（标签）
 * 子 atom 内部结构：size(4, BE) + type(4, 4CC) + data(4, BE: version 1 + flags 3) + payload
 *
 * 仅读取前 16KB（主进程 readAudioHeader 上限），大封面/长标签可能截断，
 * 截断时 ilst 解析到边界即止，不影响已解析的标签。
 */
function parseMp4Atom(
  data: Uint8Array,
  result: Record<string, string | number>,
  entries?: AudioTagEntry[],
): void {
  // 顶层 atom 遍历：找 moov
  let offset = 0
  while (offset + 8 <= data.length) {
    const atomSize = readUint32BE(data, offset)
    const atomType = data.subarray(offset + 4, offset + 8)
    const atomTypeName = String.fromCharCode(atomType[0], atomType[1], atomType[2], atomType[3])

    if (atomSize === 0) break // 延伸到文件尾（罕见）

    if (atomTypeName === 'moov') {
      // 在 moov 内部找 udta → meta → ilst
      parseMp4Ilst(data, offset + 8, Math.min(offset + atomSize, data.length), result, entries)
      break
    }

    // 跳过该 atom
    offset += atomSize === 1 ? 8 : atomSize // size=1 表示 64 位（不支持）
    if (atomSize < 8) break
  }
}

/**
 * 在 MP4 文件数据中查找 ilst atom 并解析其中的标签子 atom。
 * @param data 文件数据
 * @param startOffset 搜索起始偏移
 * @param endOffset 搜索终止偏移（moov 范围）
 * @param result 结果对象
 */
function parseMp4Ilst(
  data: Uint8Array,
  startOffset: number,
  endOffset: number,
  result: Record<string, string | number>,
  entries?: AudioTagEntry[],
): void {
  // 遍历 moov 内部 atom 找 udta
  let offset = startOffset
  while (offset + 8 <= endOffset && offset + 8 <= data.length) {
    const atomSize = readUint32BE(data, offset)
    const atomType = data.subarray(offset + 4, offset + 8)
    const atomTypeName = String.fromCharCode(atomType[0], atomType[1], atomType[2], atomType[3])

    if (atomSize === 0 || atomSize < 8) break

    if (atomTypeName === 'udta') {
      // 在 udta 内部找 meta
      const udtaStart = offset + 8
      const udtaEnd = Math.min(offset + atomSize, endOffset)
      parseMp4Meta(data, udtaStart, udtaEnd, result, entries)
      break
    }

    offset += atomSize
  }
}

/**
 * 在 MP4 数据中查找 meta atom 并解析 ilst。
 * meta atom 结构：meta_size(4, BE) + "meta"(4) + version/flags(4, BE) + 内部 atom 序列
 * （注意：meta 有 4 字节 version/flags 前缀，与 udta/moov 不同）
 */
function parseMp4Meta(
  data: Uint8Array,
  startOffset: number,
  endOffset: number,
  result: Record<string, string | number>,
  entries?: AudioTagEntry[],
): void {
  // 遍历找 meta atom
  let offset = startOffset
  while (offset + 8 <= endOffset && offset + 8 <= data.length) {
    const atomSize = readUint32BE(data, offset)
    const atomType = data.subarray(offset + 4, offset + 8)
    const atomTypeName = String.fromCharCode(atomType[0], atomType[1], atomType[2], atomType[3])

    if (atomSize === 0 || atomSize < 8) break

    if (atomTypeName === 'meta') {
      // meta 内部：version/flags(4, BE) + 子 atom 序列（找 ilst）
      const metaInnerStart = offset + 8 + 4 // 跳过 version/flags
      const metaInnerEnd = Math.min(offset + atomSize, endOffset)
      parseMp4IlstInner(data, metaInnerStart, metaInnerEnd, result, entries)
      break
    }

    offset += atomSize
  }
}

/**
 * 在 meta 内部找 ilst atom 并解析标签子 atom。
 */
function parseMp4IlstInner(
  data: Uint8Array,
  startOffset: number,
  endOffset: number,
  result: Record<string, string | number>,
  entries?: AudioTagEntry[],
): void {
  let offset = startOffset
  while (offset + 8 <= endOffset && offset + 8 <= data.length) {
    const atomSize = readUint32BE(data, offset)
    const atomType = data.subarray(offset + 4, offset + 8)
    const atomTypeName = String.fromCharCode(atomType[0], atomType[1], atomType[2], atomType[3])

    if (atomSize === 0 || atomSize < 8) break

    if (atomTypeName === 'ilst') {
      // ilst 内部：子 atom 序列（每个标签）
      const ilstInnerStart = offset + 8
      const ilstInnerEnd = Math.min(offset + atomSize, endOffset)
      parseMp4IlstTags(data, ilstInnerStart, ilstInnerEnd, result, entries)
      break
    }

    offset += atomSize
  }
}

/**
 * 解析 ilst 内的标签子 atom。
 * 每个子 atom：size(4, BE) + type(4, 4CC) + data(4, BE: version 1 + flags 3) + payload
 * payload 可能是直接字符串（UTF-16）或嵌套 atom（如 \xa9day 的嵌套结构）。
 */
function parseMp4IlstTags(
  data: Uint8Array,
  startOffset: number,
  endOffset: number,
  result: Record<string, string | number>,
  entries?: AudioTagEntry[],
): void {
  let offset = startOffset
  while (offset + 16 <= endOffset && offset + 16 <= data.length) {
    const atomSize = readUint32BE(data, offset)
    const atomType = data.subarray(offset + 4, offset + 8)
    const atomTypeName = String.fromCharCode(atomType[0], atomType[1], atomType[2], atomType[3])

    if (atomSize === 0 || atomSize < 16) break

    const field = MP4_TAG_MAP[atomTypeName] ?? (entries ? `user:${atomTypeName}` : undefined)
    if (!field) {
      offset += atomSize
      continue
    }

    // 子 atom 数据区：size(4) + type(4) + 剩余 payload
    const payloadStart = offset + 8
    const payloadEnd = Math.min(offset + atomSize, endOffset, data.length)
    const payload = data.subarray(payloadStart, payloadEnd)

    // payload 首 4 字节：version(1) + flags(3)（某些 atom 有，某些没有）
    // 实际结构因 atom 而异：\xa9nam 等直接 UTF-16 字符串，\xa9day 可能嵌套
    // 简化处理：跳过首 4 字节（version/flags 或直接数据），剩余按 UTF-16BE 解码
    let valueBytes: Uint8Array
    if (payload.length > 4) {
      // 检查是否嵌套 atom（首 4 字节是 size，第 5-8 字节是 4CC）
      const innerSize = readUint32BE(payload, 0)
      if (innerSize >= 8 && innerSize <= payload.length - 4) {
        const innerType = payload.subarray(4, 8)
        const innerTypeName = String.fromCharCode(innerType[0], innerType[1], innerType[2], innerType[3])
        // 若 innerType 是已知 atom 类型（如 'data'），取 inner payload
        if (innerTypeName === 'data') {
          // data atom：size(4) + type(4) + type_indication(4) + payload
          // type_indication & 0x000000FF === 1 (ASCII) 或 3 (UTF-16)，从偏移 12 起为实际字符串
          const dataPayloadStart = 12
          const dataPayloadEnd = Math.min(payload.length, innerSize + 8)
          valueBytes = payload.subarray(dataPayloadStart, dataPayloadEnd)
        } else {
          valueBytes = payload.subarray(8, 8 + innerSize - 8)
        }
      } else {
        // 非嵌套：直接字符串数据（跳过 version/flags 4 字节）
        valueBytes = payload.subarray(4)
      }
    } else {
      valueBytes = payload
    }

    const value = decodeMp4String(valueBytes)
    if (value !== '') {
      if (field === 'year' || field === 'bpm' || field === 'track' || field === 'disc') {
        const y = parseYear(value)
        if (y !== null) pushEntry(entries, result, 'MP4', atomTypeName, field, y)
      } else {
        pushEntry(entries, result, 'MP4', atomTypeName, field, value)
      }
    }

    offset += atomSize
  }
}

/** 解码 MP4 字符串（UTF-16BE 或 UTF-8，根据 type_indication） */
function decodeMp4String(bytes: Uint8Array): string {
  if (bytes.length < 2) return ''

  // 检查是否为 UTF-16BE（首 2 字节 0x00 + 非零 字符）
  const isUtf16 = bytes[0] === 0x00 && bytes[1] !== 0x00
  if (isUtf16) {
    // UTF-16BE 解码
    const charCodes: number[] = []
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      const code = (bytes[i] << 8) | bytes[i + 1]
      if (code === 0) break
      charCodes.push(code)
    }
    return charCodes.map((c) => String.fromCharCode(c)).join('')
  }

  // UTF-8 / ASCII
  const text = new TextDecoder('utf-8').decode(bytes)
  const nulIdx = text.indexOf('\0')
  return (nulIdx >= 0 ? text.slice(0, nulIdx) : text).trim()
}

// ============================================================================
// OGG Vorbis / Opus Comment 解析
// ============================================================================

/**
 * 解析 OGG Vorbis / Opus 文件的元数据。
 *
 * OGG 结构：OggS 魔数(4) + 版本(1) + 头类型(1) + 各 page
 * Vorbis 元数据在 identification comment header packet（头类型 0x02 的 page）中，
 * 以 Vorbis Comment 格式存储（与 FLAC 相同的键值对结构）。
 *
 * Opus 也使用 Vorbis Comment 格式，但包标识为 "OpusTags"（首 8 字节），
 * 而 Vorbis 是 "vorbis"（首 6 字节）。
 *
 * 识别方式：扫描 data 中 "vorbis" 或 "OpusTags" 魔数，从魔数后偏移读取评论数据。
 * Vorbis：魔数 "vorbis" 后 4 字节是 vendor_len(uint32 LE)，再后是 num_comments(uint32 LE)。
 * Opus："OpusTags" 后 4 字节是 vendor_len(uint32 LE)，再后是 num_comments(uint32 LE)。
 */
function parseOggComment(
  data: Uint8Array,
  result: Record<string, string | number>,
  entries?: AudioTagEntry[],
): void {
  // 检查 OggS 魔数
  if (data.length < 4 || data[0] !== 0x4f || data[1] !== 0x67 || data[2] !== 0x47 || data[3] !== 0x53) {
    return
  }

  // 扫描 Vorbis/Opus 评论头魔数
  const vorbisMagic = [0x76, 0x6f, 0x72, 0x62, 0x69, 0x73] // "vorbis"
  const opusMagic = [0x4f, 0x70, 0x75, 0x73, 0x54, 0x61, 0x67, 0x73] // "OpusTags"

  const foundVorbis = findMagic(data, vorbisMagic)
  const foundOpus = findMagic(data, opusMagic)

  let vendorLenOffset: number
  if (foundVorbis >= 0) {
    vendorLenOffset = foundVorbis + vorbisMagic.length
  } else if (foundOpus >= 0) {
    vendorLenOffset = foundOpus + opusMagic.length
  } else {
    return
  }

  if (vendorLenOffset + 4 > data.length) return
  // 评论块从 vendor_len 起，与 FLAC Vorbis Comment 布局完全一致
  parseVorbisComment(data.subarray(vendorLenOffset), result, entries, 'Vorbis')
}

/** 在字节流中查找魔数，返回首次匹配偏移，未找到返回 -1 */
function findMagic(data: Uint8Array, magic: number[]): number {
  if (data.length < magic.length) return -1
  for (let i = 0; i <= data.length - magic.length; i++) {
    let found = true
    for (let j = 0; j < magic.length; j++) {
      if (data[i + j] !== magic[j]) {
        found = false
        break
      }
    }
    if (found) return i
  }
  return -1
}

/** 读取 4CC（4 字节 ASCII）为字符串 */
function fourCC(data: Uint8Array, offset: number): string {
  return String.fromCharCode(data[offset], data[offset + 1], data[offset + 2], data[offset + 3])
}

/**
 * T17：从文件头字节估算容器时长（秒），作为 <audio> 探测失败的兜底。
 *
 * 适用：Chromium 无法解码的格式（如 WMA），或部分格式 onloadedmetadata 返回 duration=0。
 * - WAV/RIFF：data chunk 字节数 / byteRate（头部即可算出）
 * - MP4/M4A（faststart，moov 前置）：mvhd 的 timescale + duration
 * - FLAC / OGG：容器头不存时长字段，返回 null（调用方保持 0，UI 显示 --:--）
 * 仅读取已持有的头部字节（16KB 内），零额外 I/O。
 */
export function estimateDurationFromHeader(data: Uint8Array): number | null {
  if (data.length < 12) return null
  // WAV / RIFF
  if (data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46) {
    return wavDuration(data)
  }
  // MP4 家族（首 box 为常规 size，ftyp/moov 均 32 位 size）
  if (data[0] === 0x00 && data[1] === 0x00 && data[2] === 0x00) {
    return mp4Duration(data)
  }
  return null
}

/** WAV（RIFF/WAVE）时长：data chunk 字节数 / byteRate */
function wavDuration(data: Uint8Array): number | null {
  let off = 12
  let byteRate = 0
  let dataSize = 0
  while (off + 8 <= data.length) {
    const id = fourCC(data, off)
    const size = readUint32LE(data, off + 4)
    const payload = off + 8
    if (id === 'fmt ') {
      // fmt chunk payload: format(2) channels(2) sampleRate(4) byteRate(4) ...
      byteRate = readUint32LE(data, payload + 8)
    } else if (id === 'data') {
      dataSize = size
      break
    }
    off = payload + size
    if (size % 2 === 1) off += 1 // chunk word-aligned
  }
  if (byteRate <= 0 || dataSize <= 0) return null
  return dataSize / byteRate
}

/** MP4/M4A 时长：moov → mvhd（version 0/1 的 timescale + duration） */
function mp4Duration(data: Uint8Array): number | null {
  let off = 0
  while (off + 8 <= data.length) {
    const boxSize = readUint32BE(data, off)
    if (boxSize < 8) break
    if (fourCC(data, off + 4) === 'moov') {
      let moff = off + 8
      const mend = Math.min(off + boxSize, data.length)
      while (moff + 8 <= mend) {
        const isize = readUint32BE(data, moff)
        if (isize < 8) break
        if (fourCC(data, moff + 4) === 'mvhd') {
          const payload = moff + 8
          const version = data[payload]
          let timescale: number
          let dur: number
          if (version === 1) {
            if (payload + 32 > data.length) break
            timescale = readUint32BE(data, payload + 20)
            dur = readUint32BE(data, payload + 28) // u64 取低 32 位（正常时长高 32 位为 0）
          } else {
            if (payload + 20 > data.length) break
            timescale = readUint32BE(data, payload + 12)
            dur = readUint32BE(data, payload + 16)
          }
          if (timescale > 0) {
            const secs = dur / timescale
            if (secs > 0 && Number.isFinite(secs)) return secs
          }
          return null
        }
        moff += isize
      }
      break
    }
    off += boxSize === 1 ? 8 : boxSize
  }
  return null
}

export default parseAudioHeader
