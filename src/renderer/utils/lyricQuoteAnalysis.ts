/**
 * lyricQuoteAnalysis - 歌词金句分析
 *
 * 对歌词逐行打分，挑出情感浓度 / 意象最强的句子作为卡片金句，并给出可读的分析结论；
 * 当整首歌词都没有可分析的句子（全是制作人名单、语气词、超长念白）时，
 * 退化为「随机抽样」——Fisher-Yates 洗牌，不再固定取开头几行。
 *
 * 纯函数、零依赖，便于单测（rng 可注入，测试里可给定确定性随机源）。
 */

/** 参与分析的最小行结构（LyricLine 的子集，便于测试注入） */
export interface QuoteLineLike {
  text: string
}

/** 金句分析结果 */
export interface QuoteAnalysis {
  /** 选中的行索引（升序，保持歌词原顺序） */
  indexes: number[]
  /** 是否为随机兜底（没有任何句子能通过分析） */
  random: boolean
  /** 分析结论（卡片模态展示用） */
  summary: string
  /** 命中的意象关键词（按入选句中出现次数排序，最多 3 个） */
  keywords: string[]
}

/** 情感 / 意象词表：命中越多越像金句（长短词混排，长词在前减少被短词重复命中） */
const IMAGERY = [
  '远方', '永远', '孤独', '回忆', '青春', '自由', '温柔', '遗憾', '想念', '时间',
  '岁月', '世界', '未来', '背影', '拥抱', '故乡', '人间', '烟火', '盛夏', '黄昏',
  '天空', '流浪', '答案', '故事', '眼泪', '月光', '星光', '夏天', '冬天', '春天',
  '爱', '心', '梦', '光', '夜', '风', '雨', '雪', '月', '星', '海', '花', '泪', '痛',
]

/** 制作人名单行（作词：xxx / 作曲: xxx / OP : xxx 等），不参与金句与随机兜底 */
const CREDIT_PREFIX = /^\s*(作词|作曲|编曲|词曲|词|曲|制作人|监制|出品|录音|混音|母带|吉他|贝斯|鼓手|和声|弦乐|键盘|演唱|原唱|翻唱|策划|统筹|发行|企划|OP|SP|ISRC|LRC|歌词制作)\s*[:：/／]/i

/** 修辞句式：比喻、祈愿、呼告——金句高频结构 */
const RHETORIC = /像|仿佛|好像|如同|若|愿|如果|让我|请你|别让/

/** 去除空白 / 标点 / 符号后的有效文字（用于长度判定与去重键） */
function meaningfulText(text: string): string {
  return text.replace(/[\s\p{P}\p{S}]/gu, '')
}

function isCreditLine(text: string): boolean {
  return CREDIT_PREFIX.test(text)
}

/** 单句打分：长度适中 + 意象词 + 修辞 + 人称对话感 + 问叹收尾 */
function scoreLine(text: string): { score: number; keywords: string[] } {
  const len = meaningfulText(text).length
  // 长度：2–5 字（口号式短句）偏弱；6–24 字最像金句；25 字以上偏念白
  let score = len <= 5 ? 1.5 : len <= 24 ? 4 : 2
  const keywords = IMAGERY.filter((w) => text.includes(w))
  score += Math.min(keywords.length * 2, 4)
  if (RHETORIC.test(text)) score += 1.5
  const pronouns = (text.match(/[你我]/g) ?? []).length
  score += Math.min(pronouns * 0.8, 1.6)
  if (/[？?！!]$/.test(text)) score += 0.5
  return { score, keywords }
}

/** 从候选池里随机取 count 个索引：部分 Fisher-Yates，返回升序索引 */
function randomPick(pool: number[], count: number, rng: () => number): number[] {
  const arr = [...pool]
  const n = Math.min(count, arr.length)
  for (let i = 0; i < n; i++) {
    // rng 约定返回 [0,1)；夹取上界防止注入的随机源返回 1 时越界
    const j = Math.min(arr.length - 1, i + Math.floor(rng() * (arr.length - i)))
    const tmp = arr[i]
    arr[i] = arr[j]
    arr[j] = tmp
  }
  return arr.slice(0, n).sort((a, b) => a - b)
}

/**
 * 分析歌词并挑选金句。
 *
 * @param lines 歌词行（只需 text；时间戳字段会被忽略）
 * @param maxN  最多挑选几句（默认 4）
 * @param rng   随机源（默认 Math.random；测试可注入固定序列）
 * @returns 选中行索引（升序）+ 分析结论；无有效歌词时 indexes 为空
 */
export function analyzeQuoteLines(
  lines: QuoteLineLike[],
  maxN = 4,
  rng: () => number = Math.random,
): QuoteAnalysis {
  const limit = Math.max(1, Math.floor(maxN))
  /** 可打分候选（长度适中、去重、非制作人名单） */
  const scored: Array<{ index: number; score: number; keywords: string[] }> = []
  /** 随机兜底池：所有有效文字行（不限长度，去重） */
  const loosePool: number[] = []
  const seenScored = new Set<string>()
  const seenLoose = new Set<string>()

  lines.forEach((line, index) => {
    const raw = (line?.text ?? '').trim()
    if (!raw || isCreditLine(raw)) return
    const meaningful = meaningfulText(raw)
    if (!meaningful) return
    if (!seenLoose.has(meaningful)) {
      seenLoose.add(meaningful)
      loosePool.push(index)
    }
    // 金句候选：至少 2 个有效字、不超过 44 字（避开语气词与整段念白），同文去重
    if (meaningful.length < 2 || meaningful.length > 44) return
    if (seenScored.has(meaningful)) return
    seenScored.add(meaningful)
    scored.push({ index, ...scoreLine(raw) })
  })

  // 分析不出任何句子：随机挑（不再固定取开头几行）
  if (scored.length === 0) {
    if (loosePool.length === 0) {
      return { indexes: [], random: false, summary: '暂无可分析的歌词', keywords: [] }
    }
    const indexes = randomPick(loosePool, limit, rng)
    return {
      indexes,
      random: true,
      summary: `未找到显著金句，随机挑选 ${indexes.length} 句`,
      keywords: [],
    }
  }

  // 按分数降序取前 N（同分按出现顺序），再还原成歌词原顺序
  const top = [...scored]
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)
  const indexes = top.map((c) => c.index).sort((a, b) => a - b)

  // 意象词按入选句命中次数归并，取前三作为分析标签
  const keywordCount = new Map<string, number>()
  for (const c of top) {
    for (const w of c.keywords) keywordCount.set(w, (keywordCount.get(w) ?? 0) + 1)
  }
  const keywords = [...keywordCount.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([w]) => w)

  const avg = top.reduce((sum, c) => sum + c.score, 0) / top.length
  const mood = avg >= 7 ? '情感浓度高' : avg >= 5 ? '情绪线清晰' : '意象碎片'
  const summary = `${mood} · 选出 ${indexes.length} 句${keywords.length ? ` · 意象 ${keywords.join('、')}` : ''}`

  return { indexes, random: false, summary, keywords }
}
