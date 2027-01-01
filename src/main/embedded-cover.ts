/**
 * 内嵌封面提取与落盘缓存（主进程）
 *
 * 流程：
 * 1. 校验 songId 与缓存目录边界（coversDir/embedded 内，防路径穿越）；
 * 2. 检查缓存：covers/embedded/{songId}.{ext} 或空结果标记 {songId}.none，
 *    缓存时间不早于音频文件修改时间时直接复用（避免重复读盘 / 重复跨进程传图）；
 * 3. 未命中时按容器定向读取音频文件：
 *    - ID3v2：先读 64KB，再按标签头 tagSize 精确重读（大封面常达数 MB）
 *    - FLAC：读头部 4MB 找 PICTURE 元数据块
 *    - MP4 / M4A / M4B：按顶层 atom 大小逐个 seek 定位 moov（支持 moov 后置）
 *    - WMA：按 ASF header 大小补读
 *    - WAV / AIFF / DFF：按 chunk 头 seek 定位 ID3 chunk，不读取音频数据块
 *    - DSF：读取头部 ID3v2 指针后精确跳转
 *    - APE / WV / MPC / TAK / TTA：读取末尾 APEv2 footer 得出 tagSize 后精确读取
 * 4. 命中封面写入 covers/embedded/{songId}.{ext} 并返回绝对路径；无封面写空标记返回 null。
 *
 * 说明：内嵌封面属于「派生缓存」，单独放在 covers/embedded 子目录，
 * 不进封面图库（cover:list 只扫 covers 顶层），也不写关联索引；歌曲删除时随级联清理回收。
 */

import { promises as fsPromises } from 'fs'
import { join, relative, isAbsolute, extname } from 'path'
import {
  extractEmbeddedCover,
  extractEmbeddedCoverFromTail,
  type EmbeddedCover,
} from '../shared/embedded-cover'

export const EMBEDDED_COVER_SUBDIR = 'embedded'

/** 缓存目录内允许的图片扩展名（与主进程 COVER_IMAGE_EXTS 对齐） */
const EMBEDDED_COVER_EXTS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif']
/** 无封面结果标记后缀（内容为空文件，仅用 mtime 判定是否可复用） */
const NONE_MARKER_SUFFIX = '.none'
/** 首次读取头部的大小：绝大多数 MP3/FLAC/MP4(faststart)/WMA 封面都在此范围内 */
const HEAD_FIRST_READ = 64 * 1024
/** 单次读取 / 写入封面的硬上限（与 EMBEDDED_COVER_MAX_BYTES 对齐并留出标签开销） */
const MAX_TAG_READ = 24 * 1024 * 1024
/** FLAC 在 64KB 内未发现 PICTURE 块时的补读上限 */
const FLAC_RETRY_READ = 4 * 1024 * 1024
const SONG_ID_RE = /^[A-Za-z0-9_-]+$/

const MP4_EXTS = new Set(['.m4a', '.m4b', '.mp4', '.alac', '.mov'])
const APE_TAIL_EXTS = new Set(['.ape', '.wv', '.mpc', '.tak', '.tta'])
const MAGIC_MP4_TYPES = new Set(['ftyp', 'moov', 'free', 'wide'])

type ReadAt = (position: number, length: number) => Promise<Buffer>

function toU8(buf: Buffer): Uint8Array {
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
}

function probeId3v2TagSize(head: Uint8Array): number {
  if (head.length < 10) return 0
  if (head[0] !== 0x49 || head[1] !== 0x44 || head[2] !== 0x33) return 0
  if (head[3] < 2 || head[3] > 4) return 0
  return ((head[6] & 0x7f) << 21) | ((head[7] & 0x7f) << 14) |
    ((head[8] & 0x7f) << 7) | (head[9] & 0x7f)
}

function u64beSafe(buf: Buffer, off: number): number {
  if (off + 8 > buf.length) return -1
  let value = 0
  for (let i = 0; i < 8; i++) {
    value = value * 256 + buf[off + i]
    if (!Number.isSafeInteger(value)) return -1
  }
  return value
}

function u64leSafe(buf: Buffer, off: number): number {
  if (off + 8 > buf.length) return -1
  let value = 0
  let scale = 1
  for (let i = 0; i < 8; i++) {
    value += buf[off + i] * scale
    scale *= 256
  }
  return Number.isSafeInteger(value) ? value : -1
}

/** 读取指定偏移处的完整 ID3v2 标签（按 tagSize 精确读取） */
async function readId3v2At(readAt: ReadAt, off: number, fileSize: number): Promise<Buffer | null> {
  if (off < 0 || off + 10 > fileSize) return null
  const h = await readAt(off, 10)
  const tagSize = probeId3v2TagSize(h)
  if (tagSize <= 0) return null
  const len = Math.min(10 + tagSize, MAX_TAG_READ, fileSize - off)
  const buf = await readAt(off, len)
  return buf.length >= 10 ? buf : null
}

// ============================================================================
// 各容器按 chunk / atom 定向读取
// ============================================================================

/** WAV：遍历 RIFF chunk，找到 `id3 ` chunk 后精确读取其中的 ID3v2 标签 */
async function readWavId3Block(readAt: ReadAt, fileSize: number): Promise<Buffer | null> {
  let off = 12
  for (let guard = 0; guard < 1024 && off + 8 <= fileSize; guard++) {
    const h = await readAt(off, 8)
    if (h.length < 8) return null
    const id = h.toString('latin1', 0, 4)
    const size = h.readUInt32LE(4)
    if (id === 'id3 ' || id === 'ID3 ') {
      const tag = await readId3v2At(readAt, off + 8, fileSize)
      if (tag) return tag
    }
    const step = 8 + size + (size & 1)
    if (size <= 0 || step <= 8) return null
    off += step
  }
  return null
}

/** AIFF / AIFC：遍历 IFF chunk（大端长度），找 `ID3 ` chunk */
async function readAiffId3Block(readAt: ReadAt, fileSize: number): Promise<Buffer | null> {
  let off = 12
  for (let guard = 0; guard < 1024 && off + 8 <= fileSize; guard++) {
    const h = await readAt(off, 8)
    if (h.length < 8) return null
    const id = h.toString('latin1', 0, 4)
    const size = h.readUInt32BE(4)
    if (id === 'ID3 ' || id === 'id3 ') {
      const tag = await readId3v2At(readAt, off + 8, fileSize)
      if (tag) return tag
    }
    if (size <= 0) return null
    off += 8 + size + (size & 1)
  }
  return null
}

/** DFF（DSDIFF）：顶层 chunk 头为 id(4) + size(8 BE)，找 `ID3 ` chunk */
async function readDffId3Block(readAt: ReadAt, fileSize: number): Promise<Buffer | null> {
  let off = 16
  for (let guard = 0; guard < 512 && off + 12 <= fileSize; guard++) {
    const h = await readAt(off, 12)
    if (h.length < 12) return null
    const id = h.toString('latin1', 0, 4)
    const size = u64beSafe(h, 4)
    if (size < 0) return null
    if (id === 'ID3 ' || id === 'id3 ') {
      const tag = await readId3v2At(readAt, off + 12, fileSize)
      if (tag) return tag
    }
    if (size <= 0) return null
    off += 12 + size + (size & 1)
  }
  return null
}

/**
 * MP4 家族：按顶层 atom 逐个 seek 定位 moov，返回从 moov atom 头开始的字节。
 * 头部只需读 8/16 字节即可跳过体积巨大的 mdat，不把整首歌读入内存。
 */
async function readMp4Moov(readAt: ReadAt, fileSize: number): Promise<Buffer | null> {
  let off = 0
  for (let guard = 0; guard < 512 && off + 8 <= fileSize; guard++) {
    const h = await readAt(off, 16)
    if (h.length < 8) return null
    let size = h.readUInt32BE(0)
    const type = h.toString('latin1', 4, 8)
    let headerSize = 8
    if (size === 1) {
      if (h.length < 16) return null
      size = u64beSafe(h, 8)
      if (size < 16) return null
      headerSize = 16
    } else if (size === 0) {
      size = fileSize - off
    }
    if (size < headerSize) return null
    if (type === 'moov') {
      const len = Math.min(size, MAX_TAG_READ)
      return readAt(off, len)
    }
    const next = off + size
    if (next <= off || next > fileSize + 8) return null
    off = next
  }
  return null
}

/**
 * APEv2 尾部标签（APE / WavPack / Musepack / TAK / TTA）：
 * 先读末尾 160 字节定位 footer（可能紧跟 ID3v1），按 footer 里的 tagSize 精确读取整段标签。
 */
async function readApeTailTag(readAt: ReadAt, fileSize: number): Promise<Buffer | null> {
  if (fileSize < 64) return null
  const tailLen = Math.min(fileSize, 160)
  const tail = await readAt(fileSize - tailLen, tailLen)
  if (tail.length < 64) return null
  let footerPos = tail.length - 32
  if (
    tail.length >= 160 &&
    tail[tail.length - 128] === 0x54 && tail[tail.length - 127] === 0x41 && tail[tail.length - 126] === 0x47
  ) {
    footerPos = tail.length - 160
  }
  if (tail.toString('latin1', footerPos, footerPos + 8) !== 'APETAGEX') return null
  const tagSize = tail.readUInt32LE(footerPos + 12)
  if (tagSize < 32 || tagSize > MAX_TAG_READ) return null
  const tagStart = fileSize - tailLen + footerPos + 32 - tagSize
  if (tagStart < 0) return null
  const tag = await readAt(tagStart, tagSize)
  return tag.length >= 32 ? tag : null
}

// ============================================================================
// 文件读取与封面提取
// ============================================================================

async function extractCoverFromFile(filePath: string, fileSize: number): Promise<EmbeddedCover | null> {
  const fd = await fsPromises.open(filePath, 'r')
  const readAt = async (pos: number, len: number): Promise<Buffer> => {
    if (len <= 0 || pos < 0 || pos >= fileSize) return Buffer.alloc(0)
    const safeLen = Math.min(len, fileSize - pos)
    const buf = Buffer.alloc(safeLen)
    const { bytesRead } = await fd.read(buf, 0, safeLen, pos)
    return bytesRead === safeLen ? buf : buf.subarray(0, bytesRead)
  }
  try {
    const ext = extname(filePath).toLowerCase()
    const head = await readAt(0, Math.min(fileSize, HEAD_FIRST_READ))
    if (head.length < 8) return null

    // 1) 头部直接命中：ID3v2 / FLAC / MP4(faststart) / WMA / 小封面
    let cover = extractEmbeddedCover(toU8(head), filePath)
    if (cover) return cover

    // 2) ID3v2 标签体超出 64KB：按 tagSize 精确补读
    const id3Size = probeId3v2TagSize(head)
    if (id3Size > 0) {
      const need = Math.min(10 + id3Size, MAX_TAG_READ, fileSize)
      if (need > head.length) {
        cover = extractEmbeddedCover(toU8(await readAt(0, need)), filePath)
        if (cover) return cover
      }
    }

    const magic = head.toString('latin1', 0, 4)

    // 3) FLAC：PICTURE 块可能排在较大 VORBIS_COMMENT / PADDING 之后
    if (magic === 'fLaC' && fileSize > head.length) {
      const more = await readAt(0, Math.min(fileSize, FLAC_RETRY_READ))
      cover = extractEmbeddedCover(toU8(more), filePath)
      if (cover) return cover
    }

    // 4) WMA：ASF header 超出 64KB 时按 headerSize 补读
    if (head[0] === 0x30 && head[1] === 0x26 && head[2] === 0xb2 && head[3] === 0x75) {
      const headerSize = u64leSafe(head, 16)
      if (headerSize > head.length) {
        const more = await readAt(0, Math.min(headerSize, MAX_TAG_READ, fileSize))
        cover = extractEmbeddedCover(toU8(more), filePath)
        if (cover) return cover
      }
    }

    // 5) WAV / AIFF / DFF：按 chunk 头 seek 定位 ID3 chunk
    if (magic === 'RIFF') {
      const tag = await readWavId3Block(readAt, fileSize)
      if (tag) {
        cover = extractEmbeddedCover(toU8(tag), filePath)
        if (cover) return cover
      }
    } else if (magic === 'FORM') {
      const tag = await readAiffId3Block(readAt, fileSize)
      if (tag) {
        cover = extractEmbeddedCover(toU8(tag), filePath)
        if (cover) return cover
      }
    } else if (magic === 'FRM8') {
      const tag = await readDffId3Block(readAt, fileSize)
      if (tag) {
        cover = extractEmbeddedCover(toU8(tag), filePath)
        if (cover) return cover
      }
    } else if (magic === 'DSD ' && head.length >= 28) {
      // 6) DSF：头部 offset 20 为 ID3v2 起始偏移（标签通常在文件尾），直接跳转读取
      const ptr = u64leSafe(head, 20)
      if (ptr > head.length && ptr + 10 <= fileSize) {
        const tag = await readId3v2At(readAt, ptr, fileSize)
        if (tag) {
          cover = extractEmbeddedCover(toU8(tag), filePath)
          if (cover) return cover
        }
      }
    }

    // 7) MP4 / M4A / M4B：moov 后置时按顶层 atom 大小定位
    const atomType = head.toString('latin1', 4, 8)
    if (MAGIC_MP4_TYPES.has(atomType) || MP4_EXTS.has(ext)) {
      const moov = await readMp4Moov(readAt, fileSize)
      if (moov) {
        cover = extractEmbeddedCover(toU8(moov), filePath)
        if (cover) return cover
      }
    }

    // 8) APEv2 尾部标签（封面以 Cover Art (Front) 项存放）
    if (
      APE_TAIL_EXTS.has(ext) ||
      magic === 'MAC ' || magic === 'wvpk' || magic === 'MPCK' || magic === 'tBaK' || magic === 'TTA1'
    ) {
      const tag = await readApeTailTag(readAt, fileSize)
      if (tag) {
        cover = extractEmbeddedCoverFromTail(toU8(tag), filePath)
        if (cover) return cover
      }
    }

    return null
  } finally {
    await fd.close()
  }
}

// ============================================================================
// 缓存目录管理
// ============================================================================

function isCacheEntryName(name: string, songId: string): boolean {
  if (!name.startsWith(`${songId}.`)) return false
  const suffix = name.slice(songId.length + 1).toLowerCase()
  return suffix === NONE_MARKER_SUFFIX.slice(1) || EMBEDDED_COVER_EXTS.includes(suffix)
}

/** 查找未过期的缓存：封面文件或空结果标记（mtime 不早于源文件修改时间） */
async function findFreshCache(
  embeddedDir: string,
  songId: string,
  srcMtimeMs: number,
): Promise<{ fresh: boolean; path: string | null }> {
  const names = await fsPromises.readdir(embeddedDir).catch(() => [] as string[])
  for (const name of names) {
    if (!isCacheEntryName(name, songId)) continue
    const full = join(embeddedDir, name)
    const st = await fsPromises.stat(full).catch(() => null)
    if (!st?.isFile()) continue
    // 源文件比缓存新 → 缓存过期（1ms 容差，规避文件系统时间精度差异）
    if (st.mtimeMs + 1 < srcMtimeMs) continue
    const suffix = name.slice(songId.length + 1).toLowerCase()
    return { fresh: true, path: suffix === 'none' ? null : full }
  }
  return { fresh: false, path: null }
}

async function removeCacheEntries(embeddedDir: string, songId: string): Promise<void> {
  const names = await fsPromises.readdir(embeddedDir).catch(() => [] as string[])
  for (const name of names) {
    if (!isCacheEntryName(name, songId)) continue
    await fsPromises.rm(join(embeddedDir, name), { force: true }).catch(() => {})
  }
}

/**
 * 提取内嵌封面并落盘到 `{coversDir}/embedded/{songId}.{ext}`。
 *
 * @returns 封面绝对路径；无内嵌封面 / 文件不可读 / 参数非法时返回 null
 */
export async function extractEmbeddedCoverToCache(
  filePath: string,
  songId: string,
  coversDir: string,
): Promise<string | null> {
  if (typeof filePath !== 'string' || !filePath || typeof songId !== 'string' || !SONG_ID_RE.test(songId)) {
    return null
  }
  const embeddedDir = join(coversDir, EMBEDDED_COVER_SUBDIR)
  const relDir = relative(coversDir, embeddedDir)
  if (relDir === '' || relDir.startsWith('..') || isAbsolute(relDir)) return null
  try {
    const srcStat = await fsPromises.stat(filePath)
    if (!srcStat.isFile() || srcStat.size <= 0) return null

    const cached = await findFreshCache(embeddedDir, songId, srcStat.mtimeMs)
    if (cached.fresh) return cached.path

    let cover: EmbeddedCover | null = null
    try {
      cover = await extractCoverFromFile(filePath, srcStat.size)
    } catch {
      cover = null
    }

    await fsPromises.mkdir(embeddedDir, { recursive: true })
    await removeCacheEntries(embeddedDir, songId)

    if (!cover || cover.data.length === 0) {
      // 写入空结果标记：同一源文件未变更时，后续扫描不再重复读取该文件
      await fsPromises.writeFile(join(embeddedDir, `${songId}${NONE_MARKER_SUFFIX}`), '')
      return null
    }

    const ext = EMBEDDED_COVER_EXTS.includes(cover.ext) ? cover.ext : 'jpg'
    const dest = join(embeddedDir, `${songId}.${ext}`)
    const relDest = relative(embeddedDir, dest)
    if (relDest === '' || relDest.startsWith('..') || isAbsolute(relDest)) return null
    await fsPromises.writeFile(dest, cover.data)
    return dest
  } catch {
    return null
  }
}

/** 删除某批歌曲的内嵌封面缓存（歌曲删除级联清理用） */
export async function removeEmbeddedCoverCache(songIds: readonly string[], coversDir: string): Promise<void> {
  if (!Array.isArray(songIds) || songIds.length === 0) return
  const embeddedDir = join(coversDir, EMBEDDED_COVER_SUBDIR)
  let names: string[]
  try {
    names = await fsPromises.readdir(embeddedDir)
  } catch {
    return
  }
  if (names.length === 0) return
  const ids = new Set(songIds.filter((id) => typeof id === 'string' && SONG_ID_RE.test(id)))
  if (ids.size === 0) return
  for (const name of names) {
    const dot = name.lastIndexOf('.')
    if (dot <= 0) continue
    const base = name.slice(0, dot)
    if (!ids.has(base)) continue
    const suffix = name.slice(dot + 1).toLowerCase()
    if (suffix !== 'none' && !EMBEDDED_COVER_EXTS.includes(suffix)) continue
    await fsPromises.rm(join(embeddedDir, name), { force: true }).catch(() => {})
  }
}
