/**
 * 音频文件元数据轻量解析器（零依赖，纯 Uint8Array 解析）
 *
 * 支持格式：
 * - MP3 / AAC：ID3v2.3/v2.4 文本标签（TIT2/TPE1/TALB/TCON/TYER/TDRC/TSO2/TCOP）
 * - FLAC：原生 Vorbis Comment（TITLE/ARTIST/ALBUM/GENRE/DATE/COPYRIGHT）
 * - M4A / MP4（iTunes）：moov → udta → meta → ilst 标签 atom
 * - OGG Vorbis / Opus：Vorbis Comment 键值对
 *
 * 设计原则：
 * - 不引入任何第三方依赖
 * - 只读取文件头部（前 16KB），避免全文件扫描
 * - 解析失败 / 无标签时返回空对象，调用方退化为文件名推断
 */

/** ID3 文本标签映射：标签 ID → Song 字段名 */
const TEXT_TAG_MAP: Record<string, string> = {
  TIT2: 'title',
  TPE1: 'artist',
  TALB: 'album',
  TCON: 'genre',
  TYER: 'year',
  TDRC: 'year', // B6：v2.4 录制日期帧（完整 ISO 时间戳，取年份部分）
  TSO2: 'sortKey',
  TCOP: 'copyright', // C1：版权来源标签
}

/**
 * 从音频文件头部字节解析元数据（ID3v2 或 FLAC Vorbis Comment）。
 * @param data 文件头部字节（建议前 4KB）
 * @param filePath 文件路径（用于按扩展名分发解析器）
 * @returns 解析到的元数据字段，无标签时返回空对象
 */
export function parseAudioHeader(
  data: Uint8Array,
  filePath: string,
): Record<string, string | number> {
  const ext = filePath.toLowerCase().split('.').pop() ?? ''

  // 魔数嗅探优先：根据文件头前 4 字节判断真实容器格式
  if (data.length >= 4) {
    // ID3 魔数：0x49 0x44 0x33 = "ID3" → MP3 / AAC
    if (data[0] === 0x49 && data[1] === 0x44 && data[2] === 0x33) {
      return parseId3v2(data)
    }
    // fLaC 魔数 → FLAC
    if (data[0] === 0x66 && data[1] === 0x4c && data[2] === 0x61 && data[3] === 0x43) {
      return parseFlacVorbis(data)
    }
    // ftyp 魔数（MP4 家族：M4A/MP4/M4B/M4P）
    if (data[0] === 0x00 && data[1] === 0x00 && data[2] === 0x00) {
      // 前 4 字节可能是 size（大端 32 位），第 5-8 字节是 4CC "ftyp"
      if (data[4] === 0x66 && data[5] === 0x74 && data[6] === 0x79 && data[7] === 0x70) {
        return parseMp4Atom(data)
      }
    }
    // OggS 魔数 → OGG Vorbis / Opus
    if (data[0] === 0x4f && data[1] === 0x67 && data[2] === 0x47 && data[3] === 0x53) {
      return parseOggComment(data)
    }
    // RIFF 魔数（WAV 伪装 .mp3）→ 无标签
    if (data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46) {
      return {}
    }
  }

  // 降级：按扩展名匹配（文件头不足 4 字节或魔数不匹配时使用）
  switch (ext) {
    case 'mp3':
    case 'aac':
      return parseId3v2(data)
    case 'flac':
      return parseFlacVorbis(data)
    case 'm4a':
    case 'm4b':
    case 'mp4':
    case 'm4p':
      return parseMp4Atom(data)
    case 'ogg':
    case 'oga':
    case 'opus':
      return parseOggComment(data)
    default:
      return {}
  }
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
function parseId3v2(data: Uint8Array): Record<string, string | number> {
  const result: Record<string, string | number> = {}
  if (data.length < 10) return result

  // 魔数检查：0x49 0x44 0x33 = "ID3"
  if (data[0] !== 0x49 || data[1] !== 0x44 || data[2] !== 0x33) return result

  const majorVersion = data[3]
  if (majorVersion < 2 || majorVersion > 4) return result

  // 标签大小（syncsafe 编码）
  const tagSize = syncSafeUint32(data, 6)
  if (tagSize === 0 || 10 + tagSize > data.length) return result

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

    // 解析文本帧（T 开头）
    if (frameId[0] === 'T' && TEXT_TAG_MAP[frameId]) {
      const value = parseTextFrame(frameData)
      if (value !== '') {
        const field = TEXT_TAG_MAP[frameId]
        if (field === 'year') {
          // B6：TDRC 可能为完整 ISO 时间戳（如 2023-05-20T12:30:00Z），取前 4 位年份；TYER 为纯 4 位年份
          const yearMatch = value.match(/^(\d{4})/)
          const y = yearMatch ? parseInt(yearMatch[1], 10) : parseInt(value, 10)
          if (Number.isFinite(y) && y > 0) result[field] = y
        } else {
          result[field] = value
        }
      }
    }

    offset += 10 + frameSize
  }

  return result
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
function parseFlacVorbis(data: Uint8Array): Record<string, string | number> {
  const result: Record<string, string | number> = {}
  if (data.length < 4) return result

  // 魔数检查："fLaC"
  if (data[0] !== 0x66 || data[1] !== 0x4c || data[2] !== 0x61 || data[3] !== 0x43) return result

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
      parseVorbisComment(blockData, result)
      break
    }

    offset += 4 + blockLength
    if (isLastBlock) break
  }

  return result
}

/**
 * 解析 Vorbis Comment 块数据。
 * 块内布局（Vorbis 注释头）：
 *   vendor_len(uint32 LE, 偏移 0) + vendor_string(vendor_len 字节)
 *   + num_comments(uint32 LE) + 各 comment 条目
 *
 * 每条 comment：length(uint32 LE) + key=value（UTF-8）
 */
function parseVorbisComment(data: Uint8Array, result: Record<string, string | number>): void {
  if (data.length < 8) return

  // vendor_len 从偏移 0 开始（不是 4！原 bug 导致读错位置）
  const vendorLen = readUint32LE(data, 0)
  const vendorEnd = 4 + vendorLen
  if (vendorEnd + 4 > data.length) return

  // num_comments 紧跟 vendor string 之后
  const numComments = readUint32LE(data, vendorEnd)
  let offset = vendorEnd + 4

  // Vorbis Comment 键值映射：键名 → Song 字段
  const VORBIS_MAP: Record<string, string> = {
    TITLE: 'title',
    ARTIST: 'artist',
    ALBUM: 'album',
    GENRE: 'genre',
    DATE: 'year',
    COPYRIGHT: 'copyright', // C1：版权来源标签
  }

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

    const field = VORBIS_MAP[key]
    if (!field) continue

    if (field === 'year') {
      const y = parseInt(value, 10)
      if (Number.isFinite(y) && y > 0) result[field] = y
    } else {
      result[field] = value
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
  '\xa9alb': 'album',
  '\xa9gen': 'genre',
  '\xa9day': 'year',
  'cprt': 'copyright',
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
function parseMp4Atom(data: Uint8Array): Record<string, string | number> {
  const result: Record<string, string | number> = {}

  // 顶层 atom 遍历：找 moov
  let offset = 0
  while (offset + 8 <= data.length) {
    const atomSize = readUint32BE(data, offset)
    const atomType = data.subarray(offset + 4, offset + 8)
    const atomTypeName = String.fromCharCode(atomType[0], atomType[1], atomType[2], atomType[3])

    if (atomSize === 0) break // 延伸到文件尾（罕见）

    if (atomTypeName === 'moov') {
      // 在 moov 内部找 udta → meta → ilst
      parseMp4Ilst(data, offset + 8, Math.min(offset + atomSize, data.length), result)
      break
    }

    // 跳过该 atom
    offset += atomSize === 1 ? 8 : atomSize // size=1 表示 64 位（不支持）
    if (atomSize < 8) break
  }

  return result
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
      parseMp4Meta(data, udtaStart, udtaEnd, result)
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
      parseMp4IlstInner(data, metaInnerStart, metaInnerEnd, result)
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
      parseMp4IlstTags(data, ilstInnerStart, ilstInnerEnd, result)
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
): void {
  let offset = startOffset
  while (offset + 16 <= endOffset && offset + 16 <= data.length) {
    const atomSize = readUint32BE(data, offset)
    const atomType = data.subarray(offset + 4, offset + 8)
    const atomTypeName = String.fromCharCode(atomType[0], atomType[1], atomType[2], atomType[3])

    if (atomSize === 0 || atomSize < 16) break

    const field = MP4_TAG_MAP[atomTypeName]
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
      if (field === 'year') {
        const yearMatch = value.match(/^(\d{4})/)
        const y = yearMatch ? parseInt(yearMatch[1], 10) : parseInt(value, 10)
        if (Number.isFinite(y) && y > 0) result[field] = y
      } else {
        result[field] = value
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

/** OGG Vorbis/Opus Comment 键值映射：Vorbis Comment 键名 → Song 字段名 */
const OGG_VORBIS_MAP: Record<string, string> = {
  TITLE: 'title',
  ARTIST: 'artist',
  ALBUM: 'album',
  GENRE: 'genre',
  DATE: 'year',
  COPYRIGHT: 'copyright',
}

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
function parseOggComment(data: Uint8Array): Record<string, string | number> {
  const result: Record<string, string | number> = {}

  // 检查 OggS 魔数
  if (data.length < 4 || data[0] !== 0x4f || data[1] !== 0x67 || data[2] !== 0x47 || data[3] !== 0x53) {
    return result
  }

  // 扫描 Vorbis/Opus 评论头魔数
  const vorbisMagic = [0x76, 0x6f, 0x72, 0x62, 0x69, 0x73] // "vorbis"
  const opusMagic = [0x4f, 0x70, 0x75, 0x73, 0x54, 0x61, 0x67, 0x73] // "OpusTags"

  const foundVorbis = findMagic(data, vorbisMagic)
  const foundOpus = findMagic(data, opusMagic)

  let vendorLenOffset: number
  if (foundVorbis >= 0) {
    // Vorbis："vorbis" 魔数后紧跟 vendor_len(uint32 LE)
    vendorLenOffset = foundVorbis + vorbisMagic.length
  } else if (foundOpus >= 0) {
    // Opus："OpusTags" 魔数后紧跟 vendor_len(uint32 LE)
    vendorLenOffset = foundOpus + opusMagic.length
  } else {
    return result
  }

  if (vendorLenOffset + 4 > data.length) return result

  const vendorLen = readUint32LE(data, vendorLenOffset)
  const vendorEnd = vendorLenOffset + 4 + vendorLen
  if (vendorEnd + 4 > data.length) return result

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

    const field = OGG_VORBIS_MAP[key]
    if (!field) continue

    if (field === 'year') {
      const yearMatch = value.match(/^(\d{4})/)
      const y = yearMatch ? parseInt(yearMatch[1], 10) : parseInt(value, 10)
      if (Number.isFinite(y) && y > 0) result[field] = y
    } else {
      result[field] = value
    }
  }

  return result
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
