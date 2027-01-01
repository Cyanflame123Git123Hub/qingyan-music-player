/**
 * 内嵌封面提取（零依赖纯函数，主进程 / 渲染层共用）
 *
 * 支持的封面来源：
 * - ID3v2.2/2.3/2.4 APIC / PIC 帧（MP3 / AAC，以及挂在 WAV / AIFF / DFF / DSF 容器里的 ID3 chunk）
 * - FLAC PICTURE 元数据块（type 6）
 * - MP4 / M4A / M4B ilst → covr → data（jpeg / png / bmp）
 * - APEv2「Cover Art (Front / Back)」项（APE / WavPack / Musepack / TAK / TTA）
 * - WMA（ASF）Extended Content Description 中的 WM/Picture
 *
 * 读取策略：只解析调用方已读入内存的字节，不做任何 I/O。
 * - extractEmbeddedCover(head, filePath)：文件头部（建议 ≥ 64KB，ID3v2 大封面需按 tagSize 扩展）
 * - extractEmbeddedCoverFromTail(tail, filePath)：文件尾部（APEv2 / 末尾 ID3v2 / moov 后置 MP4）
 *
 * 输出统一给出真实图片类型（按魔数嗅探，其次参考容器声明的 MIME），
 * 无法识别成位图（如 SVG / 未知二进制）一律返回 null，避免把非图片写入封面缓存。
 */

/** 单张内嵌封面的大小上限（与主进程 COVER_MAX_BYTES 一致） */
export const EMBEDDED_COVER_MAX_BYTES = 20 * 1024 * 1024

export type EmbeddedCoverSource = 'ID3v2' | 'FLAC' | 'MP4' | 'APEv2' | 'ASF'

export interface EmbeddedCover {
  /** 原始图片字节（Uint8Array 视图，未复制） */
  data: Uint8Array
  /** 图片 MIME（按魔数判定） */
  mime: string
  /** 文件扩展名（不含点，jpg / png / webp / gif / bmp / avif） */
  ext: string
  /** 封面所在容器 / 标签体系 */
  source: EmbeddedCoverSource
  /** 可选描述（APIC description / WM/Picture description） */
  description?: string
}

/** 候选封面（在解析过程中收集，最终按「正面封面优先」挑选） */
interface CoverCandidate {
  data: Uint8Array
  hintMime?: string
  /** ID3 APIC / FLAC / ASF 图片类型：3 = 正面封面（Cover (front)） */
  picType?: number
  description?: string
}

// ============================================================================
// 基础读取工具
// ============================================================================

function fourCC(data: Uint8Array, off: number): string {
  if (off < 0 || off + 4 > data.length) return ''
  return String.fromCharCode(data[off], data[off + 1], data[off + 2], data[off + 3])
}

function u16le(data: Uint8Array, off: number): number {
  return data[off] | (data[off + 1] << 8)
}

function u32le(data: Uint8Array, off: number): number {
  return (
    (data[off] | (data[off + 1] << 8) | (data[off + 2] << 16) | (data[off + 3] << 24)) >>> 0
  )
}

function u32be(data: Uint8Array, off: number): number {
  return (
    ((data[off] << 24) | (data[off + 1] << 16) | (data[off + 2] << 8) | data[off + 3]) >>> 0
  )
}

/** 读取 64 位小端无符号整数；越界或超出安全整数范围返回 -1 */
function u64le(data: Uint8Array, off: number): number {
  if (off < 0 || off + 8 > data.length) return -1
  let value = 0
  let scale = 1
  for (let i = 0; i < 8; i++) {
    value += data[off + i] * scale
    scale *= 256
  }
  return Number.isSafeInteger(value) ? value : -1
}

/** 读取 64 位大端无符号整数；越界或超出安全整数范围返回 -1 */
function u64be(data: Uint8Array, off: number): number {
  if (off < 0 || off + 8 > data.length) return -1
  let value = 0
  for (let i = 0; i < 8; i++) {
    value = value * 256 + data[off + i]
    if (!Number.isSafeInteger(value)) return -1
  }
  return value
}

function syncSafeUint32(data: Uint8Array, off: number): number {
  if (off + 4 > data.length) return 0
  return (
    ((data[off] & 0x7f) << 21) |
    ((data[off + 1] & 0x7f) << 14) |
    ((data[off + 2] & 0x7f) << 7) |
    (data[off + 3] & 0x7f)
  )
}

function asciiText(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i])
  return out
}

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    try {
      return new TextDecoder('utf-8').decode(bytes)
    } catch {
      return asciiText(bytes)
    }
  }
}

function decodeUtf16Le(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-16le').decode(bytes)
  } catch {
    let out = ''
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode(bytes[i] | (bytes[i + 1] << 8))
    }
    return out
  }
}

/** 从 start 起读取以 UTF-16LE 双字节 0 结尾的字符串；找不到终止符返回 null */
function readUtf16LeZ(
  data: Uint8Array,
  start: number,
  end: number,
): { value: string; next: number } | null {
  let pos = start
  while (pos + 1 < end) {
    if (data[pos] === 0 && data[pos + 1] === 0) {
      return { value: decodeUtf16Le(data.subarray(start, pos)), next: pos + 2 }
    }
    pos += 2
  }
  return null
}

// ============================================================================
// 图片类型嗅探
// ============================================================================

interface ImageKind {
  mime: string
  ext: string
}

const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/pjpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/x-ms-bmp': 'bmp',
  'image/avif': 'avif',
}

/**
 * 识别位图类型：优先按魔数判定（容器声明的 MIME 常与实际内容不一致），
 * 魔数无法判定时回退到 hintMime（只接受白名单位图 MIME）。
 */
function sniffImage(data: Uint8Array, hintMime?: string): ImageKind | null {
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg' }
  }
  if (
    data.length >= 8 &&
    data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47 &&
    data[4] === 0x0d && data[5] === 0x0a && data[6] === 0x1a && data[7] === 0x0a
  ) {
    return { mime: 'image/png', ext: 'png' }
  }
  if (data.length >= 6) {
    const sig = asciiText(data.subarray(0, 6))
    if (sig === 'GIF87a' || sig === 'GIF89a') return { mime: 'image/gif', ext: 'gif' }
  }
  if (data.length >= 2 && data[0] === 0x42 && data[1] === 0x4d) {
    return { mime: 'image/bmp', ext: 'bmp' }
  }
  if (data.length >= 12 && fourCC(data, 0) === 'RIFF' && fourCC(data, 8) === 'WEBP') {
    return { mime: 'image/webp', ext: 'webp' }
  }
  if (data.length >= 12 && fourCC(data, 4) === 'ftyp') {
    const brand = fourCC(data, 8)
    if (brand === 'avif' || brand === 'avis') return { mime: 'image/avif', ext: 'avif' }
  }
  const hint = (hintMime ?? '').trim().toLowerCase().split(';')[0]
  if (hint && MIME_TO_EXT[hint]) {
    return { mime: hint === 'image/jpg' || hint === 'image/pjpeg' ? 'image/jpeg' : hint, ext: MIME_TO_EXT[hint] }
  }
  return null
}

function buildCover(
  raw: Uint8Array,
  source: EmbeddedCoverSource,
  hintMime?: string,
  description?: string,
): EmbeddedCover | null {
  if (!raw || raw.length < 4 || raw.length > EMBEDDED_COVER_MAX_BYTES) return null
  const kind = sniffImage(raw, hintMime)
  if (!kind) return null
  return {
    data: raw,
    mime: kind.mime,
    ext: kind.ext,
    source,
    ...(description ? { description } : {}),
  }
}

/** 从候选中挑选：优先图片类型 3（正面封面），否则第一张 */
function chooseCover(candidates: CoverCandidate[], source: EmbeddedCoverSource): EmbeddedCover | null {
  if (candidates.length === 0) return null
  const pick = candidates.find((c) => c.picType === 3) ?? candidates[0]
  return buildCover(pick.data, source, pick.hintMime, pick.description)
}

// ============================================================================
// ID3v2（APIC / PIC）
// ============================================================================

function isId3Header(data: Uint8Array, off: number): boolean {
  return (
    off >= 0 &&
    off + 10 <= data.length &&
    data[off] === 0x49 && data[off + 1] === 0x44 && data[off + 2] === 0x33 &&
    data[off + 3] >= 2 && data[off + 3] <= 4
  )
}

/**
 * 跳过文本编码字符串（到终止符之后）：
 * - encoding 0（Latin-1）/ 3（UTF-8）：单字节 0 结尾
 * - encoding 1（UTF-16 带 BOM）/ 2（UTF-16BE）：双字节 0 结尾（按 start 对齐读 2 字节）
 */
function skipEncodedString(data: Uint8Array, start: number, encoding: number): number {
  if (start >= data.length) return -1
  if (encoding === 1 || encoding === 2) {
    let pos = start
    while (pos + 1 < data.length) {
      if (data[pos] === 0 && data[pos + 1] === 0) return pos + 2
      pos += 2
    }
    return -1
  }
  let pos = start
  while (pos < data.length) {
    if (data[pos] === 0) return pos + 1
    pos++
  }
  return -1
}

function decodeEncodedString(data: Uint8Array, start: number, end: number, encoding: number): string {
  const bytes = data.subarray(start, end)
  if (encoding === 1 || encoding === 2) {
    return decodeUtf16Le(bytes).replace(/\0+$/, '')
  }
  if (encoding === 3) return decodeUtf8(bytes)
  let out = ''
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i])
  return out
}

/** APIC（ID3v2.3 / v2.4）：encoding(1) + MIME(latin1\0) + picType(1) + desc + data */
function parseApicFrame(frame: Uint8Array, out: CoverCandidate[]): void {
  if (frame.length < 4) return
  const encoding = frame[0]
  let pos = 1
  let mimeEnd = pos
  while (mimeEnd < frame.length && frame[mimeEnd] !== 0) mimeEnd++
  if (mimeEnd >= frame.length) return
  const mime = asciiText(frame.subarray(pos, mimeEnd)).trim()
  pos = mimeEnd + 1
  if (pos >= frame.length) return
  const picType = frame[pos]
  pos++
  const descStart = pos
  pos = skipEncodedString(frame, pos, encoding)
  if (pos < 0 || pos >= frame.length) return
  const description = decodeEncodedString(frame, descStart, Math.max(descStart, pos - (encoding === 1 || encoding === 2 ? 2 : 1)), encoding).replace(/\0+$/, '').trim()
  out.push({ data: frame.subarray(pos), hintMime: mime, picType, description: description || undefined })
}

/** PIC（ID3v2.2）：encoding(1) + imageFormat(3, 'JPG'/'PNG'...) + picType(1) + desc + data */
function parsePicFrame(frame: Uint8Array, out: CoverCandidate[]): void {
  if (frame.length < 6) return
  const encoding = frame[0]
  const format = asciiText(frame.subarray(1, 4)).trim().toUpperCase()
  const picType = frame[4]
  const hintMime =
    format === 'JPG' || format === 'JPEG' ? 'image/jpeg' :
    format === 'PNG' ? 'image/png' :
    format === 'GIF' ? 'image/gif' :
    format === 'BMP' ? 'image/bmp' : ''
  const pos = skipEncodedString(frame, 5, encoding)
  if (pos < 0 || pos >= frame.length) return
  out.push({ data: frame.subarray(pos), hintMime: hintMime || undefined, picType })
}

function collectId3v2Covers(data: Uint8Array, tagStart: number, out: CoverCandidate[]): void {
  if (!isId3Header(data, tagStart)) return
  const major = data[tagStart + 3]
  const tagSize = syncSafeUint32(data, tagStart + 6)
  if (tagSize <= 0) return
  const end = Math.min(data.length, tagStart + 10 + tagSize)
  const isV22 = major === 2
  const isV24 = major === 4
  const headerLen = isV22 ? 6 : 10
  let off = tagStart + 10
  let guard = 0
  while (off + headerLen <= end && guard++ < 4096) {
    let frameId: string
    let frameSize: number
    if (isV22) {
      frameId = asciiText(data.subarray(off, off + 3))
      frameSize = (data[off + 3] << 16) | (data[off + 4] << 8) | data[off + 5]
    } else {
      frameId = fourCC(data, off)
      frameSize = isV24 ? syncSafeUint32(data, off + 4) : u32be(data, off + 4)
    }
    // 帧 ID 必须是 3~4 位大写字母/数字；否则视为到达填充区或数据损坏
    if (!/^[A-Z0-9]{3,4}$/.test(frameId) || frameSize <= 0) break
    const bodyStart = off + headerLen
    if (bodyStart + frameSize > end) break // 截断：完整图片尚未读入
    const frameData = data.subarray(bodyStart, bodyStart + frameSize)
    if (frameId === 'APIC') parseApicFrame(frameData, out)
    else if (frameId === 'PIC') parsePicFrame(frameData, out)
    off = bodyStart + frameSize
  }
}

function coverFromId3v2(data: Uint8Array, tagStart: number): EmbeddedCover | null {
  const out: CoverCandidate[] = []
  collectId3v2Covers(data, tagStart, out)
  return chooseCover(out, 'ID3v2')
}

// ============================================================================
// FLAC PICTURE 块
// ============================================================================

function parseFlacPictureBlock(block: Uint8Array): CoverCandidate | null {
  let pos = 0
  const need = (n: number): boolean => pos + n <= block.length
  if (!need(8)) return null
  const picType = u32be(block, pos); pos += 4
  const mimeLen = u32be(block, pos); pos += 4
  if (mimeLen > 256 || !need(mimeLen + 4)) return null
  const mime = asciiText(block.subarray(pos, pos + mimeLen)).trim(); pos += mimeLen
  const descLen = u32be(block, pos); pos += 4
  if (descLen > block.length - pos || !need(descLen)) return null
  const description = decodeUtf8(block.subarray(pos, pos + descLen)).trim(); pos += descLen
  // width + height + colorDepth + colorsUsed（4 × uint32 BE）
  if (!need(20)) return null
  pos += 16
  const dataLen = u32be(block, pos); pos += 4
  if (dataLen <= 0 || pos + dataLen > block.length) return null
  return {
    data: block.subarray(pos, pos + dataLen),
    hintMime: mime,
    picType,
    description: description || undefined,
  }
}

/** 从 "fLaC" 起的元数据块序列中提取最佳 PICTURE 封面（主进程按块 seek 后复用） */
export function coverFromFlac(data: Uint8Array, start: number): EmbeddedCover | null {
  if (fourCC(data, start) !== 'fLaC') return null
  let off = start + 4
  const out: CoverCandidate[] = []
  let guard = 0
  while (off + 4 <= data.length && guard++ < 128) {
    const head = data[off]
    const last = (head & 0x80) !== 0
    const type = head & 0x7f
    const size = (data[off + 1] << 16) | (data[off + 2] << 8) | data[off + 3]
    const body = off + 4
    if (body + size > data.length) break // 截断
    if (type === 6) {
      const cand = parseFlacPictureBlock(data.subarray(body, body + size))
      if (cand) out.push(cand)
    }
    off = body + size
    if (last) break
  }
  return chooseCover(out, 'FLAC')
}

// ============================================================================
// MP4 / M4A（moov → udta → meta → ilst → covr → data）
// ============================================================================

interface AtomInfo {
  type: string
  size: number
  headerSize: number
}

function readAtomAt(data: Uint8Array, off: number, end: number): AtomInfo | null {
  if (off < 0 || off + 8 > end) return null
  let size = u32be(data, off)
  const type = fourCC(data, off + 4)
  let headerSize = 8
  if (size === 1) {
    if (off + 16 > end) return null
    const large = u64be(data, off + 8)
    if (large < 16) return null
    size = large
    headerSize = 16
  } else if (size === 0) {
    size = end - off
  }
  if (size < headerSize) return null
  return { type, size, headerSize }
}

/** 在 [start, end) 的 atom 流中递归查找目标 atom 的载荷范围 */
function findMp4Atom(
  data: Uint8Array,
  start: number,
  end: number,
  target: string,
  depth: number,
): { bodyStart: number; bodyEnd: number } | null {
  if (depth > 8) return null
  let off = start
  let guard = 0
  while (off + 8 <= end && guard++ < 4096) {
    const atom = readAtomAt(data, off, end)
    if (!atom) break
    const bodyStart = off + atom.headerSize
    const bodyEnd = Math.min(end, off + atom.size)
    if (bodyStart > bodyEnd) break
    if (atom.type === target) return { bodyStart, bodyEnd }
    let hit: { bodyStart: number; bodyEnd: number } | null = null
    if (atom.type === 'moov' || atom.type === 'udta' || atom.type === 'ilst') {
      hit = findMp4Atom(data, bodyStart, bodyEnd, target, depth + 1)
    } else if (atom.type === 'meta') {
      // meta 是 full box：先跳过 4 字节 version/flags
      hit = findMp4Atom(data, bodyStart + 4, bodyEnd, target, depth + 1)
    }
    if (hit) return hit
    if (atom.size <= 0) break
    off = bodyEnd
  }
  return null
}

/** covr 载荷内是若干 data atom：size(4) + 'data'(4) + 类型(4) + locale(4) + 图片字节 */
function extractCovrPayload(data: Uint8Array, start: number, end: number): EmbeddedCover | null {
  let off = start
  let guard = 0
  while (off + 8 <= end && guard++ < 16) {
    const atom = readAtomAt(data, off, end)
    if (!atom) break
    const pStart = off + atom.headerSize
    const pEnd = Math.min(end, off + atom.size)
    if (atom.type === 'data' && pEnd - pStart > 8) {
      const kind = u32be(data, pStart) & 0x00ffffff
      const hintMime =
        kind === 13 ? 'image/jpeg' :
        kind === 14 ? 'image/png' :
        kind === 27 ? 'image/bmp' :
        kind === 12 ? 'image/gif' : undefined
      const cover = buildCover(data.subarray(pStart + 8, pEnd), 'MP4', hintMime)
      if (cover) return cover
    }
    if (atom.size <= 0) break
    off = pEnd
  }
  return null
}

function coverFromMp4Atoms(data: Uint8Array, start: number, end: number): EmbeddedCover | null {
  const covr = findMp4Atom(data, start, end, 'covr', 0)
  if (!covr) return null
  return extractCovrPayload(data, covr.bodyStart, covr.bodyEnd)
}

/** 头部解析：按顶层 atom 遍历定位 moov（支持 largesize / size=0） */
function coverFromMp4(data: Uint8Array): EmbeddedCover | null {
  let off = 0
  let guard = 0
  while (off + 8 <= data.length && guard++ < 1024) {
    const atom = readAtomAt(data, off, data.length)
    if (!atom) break
    if (atom.type === 'moov') {
      const cover = coverFromMp4Atoms(data, off + atom.headerSize, Math.min(data.length, off + atom.size))
      if (cover) return cover
      break
    }
    const next = off + atom.size
    if (atom.size <= 0 || next <= off) break
    off = next
  }
  // 兜底：头部含其它前缀 / 首 atom 被截断时，按魔数定位 moov 或 ilst
  const moovPositions = findBackwards(data, [0x6d, 0x6f, 0x6f, 0x76], 4)
  for (const idx of moovPositions) {
    const cover = coverFromMp4MoovMagic(data, idx, data.length)
    if (cover) return cover
  }
  const ilstPositions = findBackwards(data, [0x69, 0x6c, 0x73, 0x74], 4)
  for (const idx of ilstPositions) {
    const cover = coverFromMp4IlstMagic(data, idx, data.length)
    if (cover) return cover
  }
  return null
}

/** moov 魔数位置 idx：尽量读取其 size 计算边界，否则按到 end 处理 */
function coverFromMp4MoovMagic(data: Uint8Array, idx: number, end: number): EmbeddedCover | null {
  let bodyEnd = end
  if (idx >= 4) {
    const size = u32be(data, idx - 4)
    if (size >= 16) bodyEnd = Math.min(end, idx - 4 + size)
  }
  const start = idx + 4
  if (start >= bodyEnd) return null
  return coverFromMp4Atoms(data, start, bodyEnd)
}

/** ilst 魔数位置 idx：直接遍历其子 atom 找 covr */
function coverFromMp4IlstMagic(data: Uint8Array, idx: number, end: number): EmbeddedCover | null {
  const start = idx + 4
  let bodyEnd = end
  if (idx >= 4) {
    const size = u32be(data, idx - 4)
    if (size >= 16) bodyEnd = Math.min(end, idx - 4 + size)
  }
  const covr = findMp4Atom(data, start, bodyEnd, 'covr', 0)
  if (!covr) return null
  return extractCovrPayload(data, covr.bodyStart, covr.bodyEnd)
}

// ============================================================================
// WMA（ASF）WM/Picture
// ============================================================================

const ASF_HEADER_GUID = [
  0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11, 0xa6, 0xd9, 0x00, 0xaa, 0x00, 0x62, 0xce, 0x6c,
] as const
const ASF_EXTENDED_CONTENT_DESCRIPTION_GUID = [
  0x40, 0xa4, 0xd0, 0xd2, 0x07, 0xe3, 0xd2, 0x11, 0x97, 0xf0, 0x00, 0xa0, 0xc9, 0x5e, 0xa8, 0x50,
] as const

function guidAt(data: Uint8Array, off: number, guid: readonly number[]): boolean {
  if (off < 0 || off + 16 > data.length) return false
  for (let i = 0; i < 16; i++) if (data[off + i] !== guid[i]) return false
  return true
}

/** WM/Picture 值：图片类型(1) + 数据长度(4 LE) + MIME(UTF-16LE\0) + 描述(UTF-16LE\0) + 图片字节 */
function parseAsfPictureValue(raw: Uint8Array): CoverCandidate | null {
  if (raw.length < 9) return null
  const picType = raw[0]
  const dataLen = u32le(raw, 1)
  const mimeRes = readUtf16LeZ(raw, 5, raw.length)
  if (!mimeRes) return null
  const descRes = readUtf16LeZ(raw, mimeRes.next, raw.length)
  if (!descRes) return null
  const start = descRes.next
  if (start >= raw.length) return null
  const end = dataLen > 0 && start + dataLen <= raw.length ? start + dataLen : raw.length
  return {
    data: raw.subarray(start, end),
    hintMime: mimeRes.value.trim() || undefined,
    picType,
    description: descRes.value.trim() || undefined,
  }
}

function collectAsfPictures(
  data: Uint8Array,
  start: number,
  end: number,
  out: CoverCandidate[],
): void {
  if (start + 2 > end) return
  const count = u16le(data, start)
  let off = start + 2
  let guard = 0
  while (guard++ < count && off + 2 <= end) {
    const nameLen = u16le(data, off)
    off += 2
    if (nameLen === 0 || off + nameLen + 4 > end) break
    const name = decodeUtf16Le(data.subarray(off, off + nameLen)).replace(/\0+$/, '').trim().toUpperCase()
    off += nameLen
    // valueType(2) + valueLen(2)
    const valueLen = u16le(data, off + 2)
    off += 4
    if (off + valueLen > end) break
    if (name === 'WM/PICTURE') {
      const cand = parseAsfPictureValue(data.subarray(off, off + valueLen))
      if (cand) out.push(cand)
    }
    off += valueLen
  }
}

function coverFromAsf(data: Uint8Array): EmbeddedCover | null {
  if (!guidAt(data, 0, ASF_HEADER_GUID)) return null
  const headerSize = u64le(data, 16)
  const end = headerSize > 0 ? Math.min(headerSize, data.length) : data.length
  const objectCount = u32le(data, 24)
  const out: CoverCandidate[] = []
  let off = 30
  let guard = 0
  const maxObjects = objectCount > 0 ? Math.min(objectCount, 512) : 512
  while (off + 24 <= end && guard++ < maxObjects) {
    const size = u64le(data, off + 16)
    if (size < 24) break
    const objectEnd = Math.min(off + size, end)
    if (guidAt(data, off, ASF_EXTENDED_CONTENT_DESCRIPTION_GUID)) {
      collectAsfPictures(data, off + 24, objectEnd, out)
    }
    if (objectEnd <= off) break
    off = objectEnd
  }
  return chooseCover(out, 'ASF')
}

// ============================================================================
// RIFF / AIFF / DFF / DSF 容器中的 ID3 chunk
// ============================================================================

function coverFromRiff(data: Uint8Array): EmbeddedCover | null {
  if (fourCC(data, 0) !== 'RIFF' || fourCC(data, 8) !== 'WAVE') return null
  let off = 12
  let guard = 0
  while (off + 8 <= data.length && guard++ < 256) {
    const id = fourCC(data, off)
    const size = u32le(data, off + 4)
    const body = off + 8
    if (id === 'id3 ' || id === 'ID3 ') {
      const cover = coverFromId3v2(data, body)
      if (cover) return cover
    }
    if (size > data.length - body) break
    off = body + size + (size & 1)
  }
  return null
}

function coverFromAiff(data: Uint8Array): EmbeddedCover | null {
  if (fourCC(data, 0) !== 'FORM') return null
  const form = fourCC(data, 8)
  if (form !== 'AIFF' && form !== 'AIFC') return null
  let off = 12
  let guard = 0
  while (off + 8 <= data.length && guard++ < 256) {
    const id = fourCC(data, off)
    const size = u32be(data, off + 4)
    const body = off + 8
    if (id === 'ID3 ' || id === 'id3 ') {
      const cover = coverFromId3v2(data, body)
      if (cover) return cover
    }
    if (size > data.length - body) break
    off = body + size + (size & 1)
  }
  return null
}

function coverFromDff(data: Uint8Array): EmbeddedCover | null {
  if (fourCC(data, 0) !== 'FRM8' || fourCC(data, 12) !== 'DSD ') return null
  let off = 16
  let guard = 0
  while (off + 12 <= data.length && guard++ < 256) {
    const id = fourCC(data, off)
    const size = u64be(data, off + 4)
    if (size < 0) break
    const body = off + 12
    if (body > data.length) break
    if (id === 'ID3 ' || id === 'id3 ') {
      const cover = coverFromId3v2(data, body)
      if (cover) return cover
    }
    if (size > data.length - body) break
    off = body + size + (size & 1)
  }
  return null
}

/** DSF：偏移 20 的 8 字节小端是 ID3v2 起始偏移；指针落在已读范围内才解析 */
function coverFromDsf(data: Uint8Array): EmbeddedCover | null {
  if (fourCC(data, 0) !== 'DSD ') return null
  const id3Offset = u64le(data, 20)
  if (id3Offset > 0 && id3Offset + 10 <= data.length) {
    return coverFromId3v2(data, id3Offset)
  }
  return null
}

// ============================================================================
// APEv2（Cover Art (Front) / Cover Art (Back)）
// ============================================================================

function collectApeCovers(
  data: Uint8Array,
  itemsStart: number,
  itemsEnd: number,
  itemCount: number,
  out: CoverCandidate[],
): void {
  let off = itemsStart
  const maxItems = Math.min(itemCount, 512)
  for (let i = 0; i < maxItems; i++) {
    if (off + 8 > itemsEnd) break
    const valueSize = u32le(data, off)
    const flags = u32le(data, off + 4)
    off += 8
    let keyEnd = off
    while (keyEnd < itemsEnd && data[keyEnd] !== 0) keyEnd++
    if (keyEnd >= itemsEnd || keyEnd - off > 64) break
    const key = asciiText(data.subarray(off, keyEnd))
    off = keyEnd + 1
    if (valueSize <= 0 || off + valueSize > itemsEnd) break
    if ((flags & 0x2) !== 0 && /^cover art/i.test(key)) {
      // 封面项的值 = "文件名\0" + 图片字节
      const value = data.subarray(off, off + valueSize)
      const nul = value.indexOf(0)
      if (nul >= 0 && nul + 1 < value.length) {
        out.push({
          data: value.subarray(nul + 1),
          picType: /front/i.test(key) ? 3 : undefined,
        })
      }
    }
    off += valueSize
  }
}

/** 头部 APEv2（带 header）：header(32) + items + footer */
function coverFromApeHead(data: Uint8Array): EmbeddedCover | null {
  if (fourCC(data, 0) !== 'APET' || fourCC(data, 4) !== 'AGEX') return null
  const tagSize = u32le(data, 12)
  const itemCount = u32le(data, 16)
  if (tagSize < 32 || itemCount <= 0) return null
  const itemsEnd = Math.min(data.length, tagSize) // 32 + tagSize - 32（footer 不计入 items）
  const out: CoverCandidate[] = []
  collectApeCovers(data, 32, Math.max(32, itemsEnd), itemCount, out)
  return chooseCover(out, 'APEv2')
}

/** 尾部 APEv2：footer 在末尾（或 ID3v1 之前 32 字节） */
function coverFromApeTail(tail: Uint8Array): EmbeddedCover | null {
  if (tail.length < 64) return null
  let footerPos = tail.length - 32
  if (
    tail.length >= 160 &&
    tail[tail.length - 128] === 0x54 && tail[tail.length - 127] === 0x41 && tail[tail.length - 126] === 0x47
  ) {
    footerPos = tail.length - 160
  }
  if (fourCC(tail, footerPos) !== 'APET' || fourCC(tail, footerPos + 4) !== 'AGEX') return null
  const tagSize = u32le(tail, footerPos + 12)
  const itemCount = u32le(tail, footerPos + 16)
  if (tagSize < 32 || itemCount <= 0) return null
  const start = footerPos + 32 - tagSize
  if (start < 0) return null
  const out: CoverCandidate[] = []
  collectApeCovers(tail, start, footerPos, itemCount, out)
  return chooseCover(out, 'APEv2')
}

// ============================================================================
// 尾部解析
// ============================================================================

/**
 * 在 data 中从后往前查找字节模式的所有出现位置（最多 maxHits 个）。
 * Node 环境（Buffer）走原生 lastIndexOf；浏览器 / 测试环境退回逐字节扫描。
 */
function findBackwards(data: Uint8Array, pattern: number[], maxHits: number): number[] {
  const hits: number[] = []
  if (pattern.length === 0 || data.length < pattern.length) return hits
  const nodeBuffer = (globalThis as {
    Buffer?: { isBuffer?: (v: unknown) => boolean }
  }).Buffer
  if (nodeBuffer?.isBuffer?.(data)) {
    const buf = data as Uint8Array & { lastIndexOf: (p: Uint8Array, byteOffset?: number) => number }
    const pat = Uint8Array.from(pattern)
    let from = data.length - pattern.length
    while (from >= 0 && hits.length < maxHits) {
      const idx = buf.lastIndexOf(pat, from)
      if (idx < 0) break
      hits.push(idx)
      from = idx - 1
    }
    return hits
  }
  let from = data.length - pattern.length
  while (from >= 0 && hits.length < maxHits) {
    let ok = true
    for (let i = 0; i < pattern.length; i++) {
      if (data[from + i] !== pattern[i]) { ok = false; break }
    }
    if (ok) hits.push(from)
    from--
  }
  return hits
}

/** MP4 尾部：moov 后置（非 faststart）时 moov 在文件尾，按魔数定位 */
function coverFromMp4Tail(tail: Uint8Array): EmbeddedCover | null {
  const moovPositions = findBackwards(tail, [0x6d, 0x6f, 0x6f, 0x76], 4)
  for (const idx of moovPositions) {
    const cover = coverFromMp4MoovMagic(tail, idx, tail.length)
    if (cover) return cover
  }
  const ilstPositions = findBackwards(tail, [0x69, 0x6c, 0x73, 0x74], 4)
  for (const idx of ilstPositions) {
    const cover = coverFromMp4IlstMagic(tail, idx, tail.length)
    if (cover) return cover
  }
  return null
}

/**
 * 从文件尾部字节提取内嵌封面：
 * 1) APEv2（APE / WavPack / Musepack / TAK / TTA）
 * 2) 尾部 ID3v2（DSF / DFF / AIFF / WAV 的 id3 chunk，或整段尾部标签）
 * 3) moov 后置的 MP4 / M4A / M4B
 */
export function extractEmbeddedCoverFromTail(tail: Uint8Array, _filePath?: string): EmbeddedCover | null {
  if (!tail || tail.length < 32) return null
  const ape = coverFromApeTail(tail)
  if (ape) return ape
  // 尾部 ID3v2：从后往前找 "ID3" 魔数（最多尝试 8 处，避免二进制数据里偶然出现导致空转）
  const id3Hits = findBackwards(tail, [0x49, 0x44, 0x33], 8)
  for (const idx of id3Hits) {
    const cover = coverFromId3v2(tail, idx)
    if (cover) return cover
  }
  const mp4 = coverFromMp4Tail(tail)
  if (mp4) return mp4
  return null
}

/**
 * 从文件头部字节提取内嵌封面（纯函数，不做 I/O）。
 * 调用方需保证传入的 head 足够覆盖封面所在区域：
 * - ID3v2：至少覆盖 10 + tagSize（大封面可能达数 MB）
 * - FLAC PICTURE：覆盖到 PICTURE 块结束
 * - MP4：moov 前置时覆盖 moov；moov 后置需改用 extractEmbeddedCoverFromTail
 */
export function extractEmbeddedCover(data: Uint8Array, _filePath?: string): EmbeddedCover | null {
  if (!data || data.length < 8) return null

  // ID3v2 在文件头（MP3 / AAC / 以及少数在 FLAC 前加 ID3 的文件）
  if (isId3Header(data, 0)) {
    const cover = coverFromId3v2(data, 0)
    if (cover) return cover
    const tagEnd = 10 + syncSafeUint32(data, 6)
    if (tagEnd > 10 && tagEnd + 4 <= data.length && fourCC(data, tagEnd) === 'fLaC') {
      const flac = coverFromFlac(data, tagEnd)
      if (flac) return flac
    }
  }
  if (fourCC(data, 0) === 'fLaC') {
    const flac = coverFromFlac(data, 0)
    if (flac) return flac
  }
  // MP4 家族：首 atom 通常是 ftyp（也可能是 moov / free / wide）
  const firstType = fourCC(data, 4)
  if (firstType === 'ftyp' || firstType === 'moov' || firstType === 'free' || firstType === 'wide') {
    const mp4 = coverFromMp4(data)
    if (mp4) return mp4
  }
  if (guidAt(data, 0, ASF_HEADER_GUID)) {
    const asf = coverFromAsf(data)
    if (asf) return asf
  }
  const magic = fourCC(data, 0)
  if (magic === 'RIFF') {
    const wav = coverFromRiff(data)
    if (wav) return wav
  } else if (magic === 'FORM') {
    const aiff = coverFromAiff(data)
    if (aiff) return aiff
  } else if (magic === 'FRM8') {
    const dff = coverFromDff(data)
    if (dff) return dff
  } else if (magic === 'DSD ') {
    const dsf = coverFromDsf(data)
    if (dsf) return dsf
  } else if (magic === 'APET' && fourCC(data, 4) === 'AGEX') {
    const ape = coverFromApeHead(data)
    if (ape) return ape
  }
  return null
}
