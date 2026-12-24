/**
 * cache-cleaner - 可再生旧缓存清理（主进程，纯 fs 逻辑，可单测）
 *
 * 范围严格限定「可再生、非用户数据」：
 * - 崩溃转储 crashDumps（ELECTRON_CRASHPAD 崩溃转储，重启后可重新生成）
 * - 轮转旧日志 logs/*.log.old（超限轮转产物）
 * - 过期日志 logs/main-YYYY-MM-DD.log（超出保留天数，当天与最近 N 天保留）
 *
 * 明确不碰（用户数据）：封面（userData/covers）、曲库、设置、自动备份（backups）、
 * 授权白名单（allowed-roots.json）。Chromium 磁盘缓存经 session.clearCache() 由
 * IPC handler 侧清除（需 electron session，故不放本纯模块）。
 */

import { promises as fsp } from 'fs'
import { join } from 'path'
import { isRotatedLogFile, shouldPruneLogFile } from './log-policy'

export interface RemovedItem {
  label: string
  bytes: number
}

export interface CacheCleanResult {
  removedItems: RemovedItem[]
  totalRemovedBytes: number
}

/** 递归统计目录字节数；目录不存在返回 0 */
async function dirSize(dir: string): Promise<number> {
  let entries: import('fs').Dirent[]
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true })
  } catch {
    return 0
  }
  let total = 0
  for (const e of entries) {
    const full = join(dir, e.name)
    if (e.isDirectory()) total += await dirSize(full)
    else if (e.isFile()) {
      const st = await fsp.stat(full).catch(() => null)
      if (st) total += st.size
    }
  }
  return total
}

/**
 * 清除可再生的旧缓存文件（崩溃转储 + 轮转旧日志），返回被清除项与总字节数。
 * 目录不存在视为「无旧缓存」，静默跳过，不抛错。
 * @param crashDumpsDir 崩溃转储目录（app.getPath('crashDumps')）
 * @param logsDir 日志目录（userData/logs）
 */
export async function clearRegenerableCacheFiles(opts: {
  crashDumpsDir: string
  logsDir: string
  /** 判定日志过期用的当前时间（测试注入；默认 Date.now()） */
  nowMs?: number
  /** 按天日志保留天数（默认 7 天，含当天） */
  logRetentionDays?: number
}): Promise<CacheCleanResult> {
  const removedItems: RemovedItem[] = []
  const nowMs = opts.nowMs ?? Date.now()

  // 1) 崩溃转储：清空目录内容（含子目录），保留目录本身
  const crashBytes = await dirSize(opts.crashDumpsDir)
  try {
    const files = await fsp.readdir(opts.crashDumpsDir, { withFileTypes: true })
    for (const f of files) {
      await fsp.rm(join(opts.crashDumpsDir, f.name), { recursive: true, force: true }).catch(() => {})
    }
    if (crashBytes > 0) removedItems.push({ label: '崩溃转储', bytes: crashBytes })
  } catch {
    /* 目录不存在 = 无崩溃转储，正常 */
  }

  // 2) 旧日志：轮转产物 *.log.old 全删；按天日志只删超出保留期的（当天必留）
  let rotatedBytes = 0
  let expiredBytes = 0
  let expiredCount = 0
  try {
    const files = await fsp.readdir(opts.logsDir)
    for (const name of files) {
      const full = join(opts.logsDir, name)
      const st = await fsp.stat(full).catch(() => null)
      if (!st || !st.isFile()) continue
      if (isRotatedLogFile(name)) {
        rotatedBytes += st.size
        await fsp.unlink(full).catch(() => {})
        continue
      }
      if (shouldPruneLogFile(name, nowMs, opts.logRetentionDays)) {
        expiredBytes += st.size
        expiredCount++
        await fsp.unlink(full).catch(() => {})
      }
    }
    if (rotatedBytes > 0) removedItems.push({ label: '轮转旧日志', bytes: rotatedBytes })
    if (expiredBytes > 0) removedItems.push({ label: `过期日志 ${expiredCount} 份`, bytes: expiredBytes })
  } catch {
    /* logs 目录不存在 = 从未写日志，正常 */
  }

  return {
    removedItems,
    totalRemovedBytes: removedItems.reduce((s, x) => s + x.bytes, 0),
  }
}
