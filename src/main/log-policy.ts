/**
 * 日志文件保留策略（纯函数，无 electron 依赖，供 runtime 与 cache-cleaner 共用）
 *
 * 目的：日志是排查卡顿 / 崩溃 / 扫描失败的取证通道，但必须有界——
 * 轮转产物（*.log.old）每次清理都删，按天日志只保留最近 N 天。
 */

/** 按天日志文件名：main-YYYY-MM-DD.log */
const DAY_LOG_RE = /^main-(\d{4})-(\d{2})-(\d{2})\.log$/

/** 轮转产物后缀（超限轮转生成） */
const ROTATED_RE = /\.log\.old$/

/** 按天日志保留天数（含当天） */
export const LOG_RETENTION_DAYS = 7

/** 是否为轮转旧日志（*.log.old） */
export function isRotatedLogFile(fileName: string): boolean {
  return ROTATED_RE.test(fileName)
}

/**
 * 按天日志的日期（当天 0 点，epoch ms）；不符合命名规则返回 null。
 * 无法解析的文件名一律不清理（宁可留着也不误删）。
 */
export function dayLogTimestamp(fileName: string): number | null {
  const m = DAY_LOG_RE.exec(fileName)
  if (!m) return null
  const ts = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return Number.isFinite(ts) ? ts : null
}

/**
 * 该日志文件是否应被清理：
 * - *.log.old → 总是清理（轮转产物）
 * - main-YYYY-MM-DD.log → 早于保留期的清理（当天与最近 N 天保留）
 * - 其它文件 → 不清理（不碰用户或其它模块的文件）
 */
export function shouldPruneLogFile(
  fileName: string,
  nowMs: number,
  retentionDays: number = LOG_RETENTION_DAYS,
): boolean {
  if (isRotatedLogFile(fileName)) return true
  const day = dayLogTimestamp(fileName)
  if (day === null) return false
  const cutoff = nowMs - Math.max(1, retentionDays) * 24 * 60 * 60 * 1000
  return day < cutoff
}
