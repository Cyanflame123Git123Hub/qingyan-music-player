/**
 * 歌词路径推断工具
 *
 * T24：扩展为「多格式候选」推断——支持 .lrc 与纯文本 .txt，
 * 并按「变体基名 × 扩展名」优先级展开候选列表。
 */

import { AUDIO_EXTS, extensionOf, isAudioFile } from '../../shared/audio-formats'
import { EDITABLE_LYRIC_EXTS, isLyricFile } from '../../shared/lyric-formats'
import { firstExistingRealPath, type StatResultLike } from './resolveExistingPath'

/** 生成 base 的候选基名变体（保持原有优先级）：
 *   1. 同名（base，最高优先级）
 *   2. 去掉 (feat. xxx) 注释
 *   3. 去掉 - title 后缀
 *   4. feat 分隔符规范化
 * variants[0] 恒为原 base；与 base 完全相同的后续变体被去重跳过。
 */
function baseVariants(base: string): string[] {
  const variantGenerators: Array<(b: string) => string> = [
    (b) => b,                                                  // 1. 同名（最高优先级）
    (b) => b.replace(/\s*\([^)]*feat\.?[^(]*\)[^)]*\)/gi, ''), // 2. 去 (feat. xxx)
    (b) => b.replace(/\s*-\s*[^-]+$/, ''),                    // 3. 去 - title 后缀
    (b) => b.replace(/[_\-\s]+feat[_\-\s]+/gi, ' '),          // 4. feat 分隔符规范化
  ]
  const out: string[] = []
  for (let i = 0; i < variantGenerators.length; i++) {
    const v = variantGenerators[i](base)
    // i===0 恒等变体直接采用；其余仅在与 base 不同（有实际变换）时纳入，避免重复候选
    if (i === 0 || v !== base) out.push(v)
  }
  return out
}

/**
 * T24：歌词候选路径列表——按优先级返回全部候选（含 .lrc 与 .txt）。
 * 展开顺序：变体基名（同名 → 去 feat → 去 -title → feat 规范化）
 *          × 扩展名（.lrc 优先于 .txt），逐变体输出。
 * 调用方（歌词加载 / 状态探测 / 手动关联后探测）应依次 stat 候选，取第一个「存在且非空」的。
 * 手动关联的 song.lyricPath 始终应置于候选最前（由调用方保证）。
 * 探测大小写不敏感（fs:stat-files 回退匹配目录条目并返回 realPath），
 * 命中路径经 firstExistingLyricFromStats / LyricExistenceService 取磁盘真实大小写。
 *
 * @param audioPath 音频文件绝对路径
 * @returns 候选歌词文件路径数组（可能为空）
 */
export function inferLyricPathCandidates(audioPath: string): string[] {
  if (!audioPath || typeof audioPath !== 'string') return []
  if (!isAudioFile(audioPath)) return []

  const ext = extensionOf(audioPath)
  const base = audioPath.slice(0, audioPath.length - ext.length)
  const variants = baseVariants(base)
  const out: string[] = []
  for (const v of variants) {
    // M1：候选格式来自共享格式表（可直接按文本读写的 .lrc / .txt / .md）；
    // .docx / .pdf 为只读提取格式，待主进程提取通道（M3/M4）接入后纳入候选
    for (const ext of EDITABLE_LYRIC_EXTS) out.push(`${v}${ext}`)
  }
  return out
}

/**
 * B5（历史入口，保持向后兼容）：返回「首选」歌词路径（恒为同名 .lrc）。
 * 入库 lyricPath 初值、统计「是否有歌词」等场景仍调用此函数；
 * 需要「多格式探测」时请改用 inferLyricPathCandidates。
 *
 * @param audioPath 音频文件绝对路径
 * @returns 首选歌词文件路径（base + .lrc），无法推断时返回 undefined
 */
export function inferLyricPath(audioPath: string): string | undefined {
  const cands = inferLyricPathCandidates(audioPath)
  return cands.length > 0 ? cands[0] : undefined
}

/**
 * T24：某首歌的全部歌词候选路径（去重、保持优先级）。
 * 手动关联的 lyricPath 始终置顶（用户显式绑定优先），其后是同名 / 变体推断候选。
 * @param lyricPath 手动关联的歌词路径（可选）
 * @param audioPath 音频文件路径
 */
export function lyricCandidatesFor(lyricPath: string | undefined, audioPath: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const push = (p: string | undefined) => {
    if (p && !seen.has(p)) { seen.add(p); out.push(p) }
  }
  push(lyricPath)
  for (const c of inferLyricPathCandidates(audioPath)) push(c)
  return out
}

/**
 * 歌词 → 同名音频候选路径（.lrc 双击分流用）。
 * 按 AUDIO_EXTS 顺序返回同基名的候选音频路径，调用方用 statFiles 取第一个存在且非空的。
 */
export function audioCandidatesForLyric(lyricPath: string): string[] {
  if (!lyricPath || typeof lyricPath !== 'string') return []
  if (!isLyricFile(lyricPath)) return []
  const ext = extensionOf(lyricPath)
  const base = lyricPath.slice(0, lyricPath.length - ext.length)
  return AUDIO_EXTS.map((e) => `${base}${e}`)
}

/**
 * 按候选优先级取首个命中的歌词磁盘真实路径；
 * fs:stat-files 大小写不敏感回退命中时通过 realPath 修正实际大小写。
 */
export function firstExistingLyricFromStats(
  candidates: readonly string[],
  stats: ReadonlyMap<string, StatResultLike>,
): string | undefined {
  return firstExistingRealPath(candidates, stats)
}
