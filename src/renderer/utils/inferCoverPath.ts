/**
 * 封面路径推断工具（与 inferLyricPath 对称）
 *
 * 从音频文件路径推断「同目录同名图片」候选路径，供封面图库"自动关联同名歌曲"
 * 使用：一首歌 01 - Artist - Title.mp3 对应同目录 01 - Artist - Title.<图片格式>。
 * 封面图片格式多样（与主进程 COVER_IMAGE_EXTS 白名单一致），故按扩展名优先级
 * 生成候选列表，由调用方用 statFiles 批量探测哪个真实存在，取第一个命中。
 */

/** 音频扩展名白名单（小写，含扩展名本身），与 inferLyricPath 同一集合 */
const AUDIO_EXT_RE = /\.(mp3|flac|wav|ogg|m4a|aac|wma|opus)$/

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
  const extMatch = audioPath.toLowerCase().match(AUDIO_EXT_RE)
  if (!extMatch) return []
  const base = audioPath.slice(0, audioPath.length - extMatch[0].length)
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
