/**
 * 封面路径推断工具（与 inferLyricPath 对称）
 *
 * 从音频文件路径推断「同目录同名图片」候选路径，供封面图库"自动关联同名歌曲"
 * 使用：一首歌 01 - Artist - Title.mp3 对应同目录 01 - Artist - Title.<图片格式>。
 * 封面图片格式多样（与主进程 COVER_IMAGE_EXTS 白名单一致），故按扩展名优先级
 * 生成候选列表，由调用方用 statFiles 批量探测哪个真实存在，取第一个命中。
 * 探测大小写不敏感（fs:stat-files 会回退匹配目录条目并返回 realPath），
 * 命中路径经 firstExistingCoverFromStats 取磁盘真实大小写，供 local-media 协议读取。
 */

import { extensionOf, isAudioFile } from '../../shared/audio-formats'
import { firstExistingRealPath, type StatResultLike } from './resolveExistingPath'

/**
 * 封面图片扩展名优先级（与主进程 song:save-cover 的 COVER_IMAGE_EXTS 对齐）。
 * jpg 最常用于封面，置于最前；探测时按此顺序取第一个存在的候选。
 */
export const COVER_CANDIDATE_EXTS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif']

/**
 * 推断音频文件同目录的「同名图片」候选路径列表。
 * 无法推断（路径为空 / 非音频扩展名）时返回空数组。
 *
 * @param audioPath 音频文件绝对路径
 * @returns 按扩展名优先级排列的候选图片路径（可能全部不存在，需调用方探测）
 */
export function inferCoverCandidates(audioPath: string): string[] {
  if (!audioPath || typeof audioPath !== 'string') return []
  if (!isAudioFile(audioPath)) return []
  const audioExt = extensionOf(audioPath)
  const base = audioPath.slice(0, audioPath.length - audioExt.length)
  return COVER_CANDIDATE_EXTS.map((ext) => `${base}.${ext}`)
}

/** 取第一个真实存在的候选图片路径；无命中返回 undefined（需传入已探测的存在性 Map） */
export function firstExistingCover(
  audioPath: string,
  exists: (path: string) => boolean,
): string | undefined {
  for (const candidate of inferCoverCandidates(audioPath)) {
    if (exists(candidate)) return candidate
  }
  return undefined
}

/**
 * 目录级封面候选文件名（按优先级）：专辑目录里常见的通用封面命名。
 * 优先级低于同名图片、高于内嵌封面——用户显式放入目录的封面意图更明确，
 * 且命中目录封面可省去读取音频文件提取内嵌封面的 I/O。
 */
export const FOLDER_COVER_BASES = ['cover', 'folder', 'front', 'album', 'albumart'] as const

/** 目录级封面使用的图片扩展名（按优先级） */
const FOLDER_COVER_EXTS = ['jpg', 'jpeg', 'png', 'webp'] as const

/** 取路径所在目录（同时兼容 / 与 \\ 分隔符） */
function dirOf(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  return idx > 0 ? filePath.slice(0, idx) : ''
}

/**
 * 推断音频文件所在目录的常见封面候选路径（cover.jpg / folder.jpg / front.jpg ...）。
 * 非音频路径返回空数组。
 */
export function inferFolderCoverCandidates(audioPath: string): string[] {
  if (!audioPath || typeof audioPath !== 'string') return []
  if (!isAudioFile(audioPath)) return []
  const dir = dirOf(audioPath)
  if (!dir) return []
  const sep = audioPath.includes('\\') && !audioPath.includes('/') ? '\\' : '/'
  const out: string[] = []
  for (const base of FOLDER_COVER_BASES) {
    for (const ext of FOLDER_COVER_EXTS) out.push(`${dir}${sep}${base}.${ext}`)
  }
  return out
}

/**
 * 按候选优先级取首个命中的封面磁盘真实路径；
 * fs:stat-files 大小写不敏感回退命中时通过 realPath 修正实际大小写。
 */
export function firstExistingCoverFromStats(
  candidates: readonly string[],
  stats: ReadonlyMap<string, StatResultLike>,
): string | undefined {
  return firstExistingRealPath(candidates, stats)
}
