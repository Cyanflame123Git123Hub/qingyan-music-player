/**
 * FLAC 元数据定位工具（主进程 / 渲染进程共享，纯函数）
 *
 * 统一处理两处易被忽略的布局差异：
 * 1. 少数旧 tagger 在 "fLaC" 前添加 ID3v2 前缀；
 * 2. FLAC metadata block 顺序由文件决定，VORBIS_COMMENT 与 PICTURE
 *    可能排在 PADDING / SEEKTABLE 甚至超大 PICTURE 之后，超出固定头读取预算。
 *
 * 主进程据本模块的块头解析实现按块 seek；渲染侧据同一口径跳过前缀或遍历块。
 */

export const FLAC_BLOCK_STREAMINFO = 0
export const FLAC_BLOCK_VORBIS_COMMENT = 4
export const FLAC_BLOCK_PICTURE = 6

export interface FlacBlockHeader {
  type: number
  length: number
  last: boolean
  headerOffset: number
  bodyOffset: number
}

/** 读取定长 4 字节 ASCII 标识 */
export function fourCC(data: Uint8Array, offset: number): string {
  if (offset + 4 > data.length) return ''
  return String.fromCharCode(data[offset], data[offset + 1], data[offset + 2], data[offset + 3])
}

export function isFlacAt(data: Uint8Array, offset: number): boolean {
  return fourCC(data, offset) === 'fLaC'
}

/**
 * 解析 ID3v2 头并返回标签结束偏移（含 10 字节头）；非法头返回 0。
 * 使用同步安全整数（每字节 7 bit）计算，避免 32 位有符号溢出。
 */
export function id3v2TagEnd(data: Uint8Array, offset = 0): number {
  if (offset + 10 > data.length) return 0
  if (data[offset] !== 0x49 || data[offset + 1] !== 0x44 || data[offset + 2] !== 0x33) return 0
  const version = data[offset + 3]
  if (version < 2 || version > 4) return 0
  const size =
    ((data[offset + 6] & 0x7f) * 0x200000) +
    ((data[offset + 7] & 0x7f) * 0x4000) +
    ((data[offset + 8] & 0x7f) * 0x80) +
    (data[offset + 9] & 0x7f)
  return offset + 10 + size
}

/**
 * 若开头为 ID3v2 前缀且其后紧跟 "fLaC"，返回 "fLaC" 起始偏移；否则返回 0。
 * 纯 MP3（ID3v2 后不是 fLaC）不受影响。
 */
export function flacStartAfterId3v2(data: Uint8Array): number {
  const end = id3v2TagEnd(data, 0)
  if (end > 0 && isFlacAt(data, end)) return end
  return 0
}

/** 跳过 ID3v2 前缀 FLAC 的前缀，返回从 "fLaC" 起的视图；其他情况原样返回 */
export function skipLeadingId3v2ForFlac(data: Uint8Array): Uint8Array {
  const start = flacStartAfterId3v2(data)
  return start > 0 ? data.subarray(start) : data
}

/** 解析单个 FLAC metadata block 头；字节不足或长度越界返回 null（表示截断） */
export function readFlacBlockHeader(data: Uint8Array, offset: number): FlacBlockHeader | null {
  if (offset + 4 > data.length) return null
  const length =
    (data[offset + 1] * 0x10000) +
    (data[offset + 2] * 0x100) +
    data[offset + 3]
  const bodyOffset = offset + 4
  if (bodyOffset + length > data.length) return null
  return {
    type: data[offset] & 0x7f,
    length,
    last: (data[offset] & 0x80) !== 0,
    headerOffset: offset,
    bodyOffset,
  }
}

/**
 * 遍历从 start 起的 FLAC metadata block；visit 返回 true 时提前停止。
 * @returns 是否因字节不足/长度越界而截断
 */
export function forEachFlacBlock(
  data: Uint8Array,
  start: number,
  visit: (header: FlacBlockHeader) => boolean | void,
): boolean {
  let offset = start
  while (offset + 4 <= data.length) {
    const header = readFlacBlockHeader(data, offset)
    if (!header) return true
    if (visit(header)) return false
    if (header.last) return false
    offset = header.bodyOffset + header.length
  }
  return true
}
