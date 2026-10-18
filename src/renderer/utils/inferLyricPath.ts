/**
 * 歌词路径推断工具
 */

/** 音频扩展名白名单（小写，含扩展名本身） */
const AUDIO_EXT_RE = /\.(mp3|flac|wav|ogg|m4a|aac|wma|opus)$/

/**
 * B5：歌词路径推断——从音频文件路径生成 LRC 路径。
 * 变体匹配按优先级排序：
 *   1. 同名（base + .lrc）
 *   2. 去掉 (feat. xxx) 注释
 *   3. 去掉 - title 后缀
 *   4. feat 分隔符规范化
 * 每个变体与原始 base 比较，跳过"无变化"的变体，返回第一个有效 LRC 路径。
 *
 * @param audioPath 音频文件绝对路径
 * @returns LRC 歌词文件路径，若无法推断则返回 undefined
 */
export function inferLyricPath(audioPath: string): string | undefined {
  if (!audioPath || typeof audioPath !== 'string') return undefined

  const extMatch = audioPath.toLowerCase().match(AUDIO_EXT_RE)
  if (!extMatch) return undefined

  // 去掉扩展名得到 base（如 /music/song.mp3 → /music/song）
  const base = audioPath.slice(0, audioPath.length - extMatch[0].length)

  // B5：变体生成器列表（函数形式，语义清晰）
  // 第一个生成器是恒等函数（同名），必须直接采用，不能被 "v === base" 跳过
  const variantGenerators: Array<(b: string) => string> = [
    (b) => b,                                           // 1. 同名（最高优先级）
    (b) => b.replace(/\s*\([^)]*feat\.?[^(]*\)[^)]*\)/gi, ''), // 2. 去 (feat. xxx)
    (b) => b.replace(/\s*-\s*[^-]+$/, ''),              // 3. 去 - title 后缀
    (b) => b.replace(/[_\-\s]+feat[_\-\s]+/gi, ' '),   // 4. feat 分隔符规范化
  ]

  for (let i = 0; i < variantGenerators.length; i++) {
    const v = variantGenerators[i](base)
    if (i === 0) {
      // 恒等变体（同名）：直接返回，这是最高优先级
      return `${v}.lrc`
    }
    if (v === base) continue
    return `${v}.lrc`
  }

  return `${base}.lrc`
}
