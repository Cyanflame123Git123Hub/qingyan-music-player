/**
 * cache-cleaner 单元测试（纯 fs 逻辑，无 electron 依赖）
 *
 * 验证 clearRegenerableCacheFiles 的行为边界：
 * - 崩溃转储目录清空（含子目录），目录本身保留
 * - 轮转旧日志 *.log.old 被删，当前日志 main-YYYY-MM-DD.log 保留
 * - 目录不存在时静默跳过、不抛错、返回 0
 * - 只删可再生项，绝不误伤其它文件（如 allowed-roots.json）
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readdirSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { clearRegenerableCacheFiles } from '@main/cache-cleaner'
import { dayLogTimestamp, shouldPruneLogFile } from '@main/log-policy'

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cache-cleaner-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('clearRegenerableCacheFiles', () => {
  it('清空崩溃转储目录（含子目录）并保留目录本身', async () => {
    const crash = join(root, 'crashDumps')
    mkdirSync(join(crash, 'nested'), { recursive: true })
    writeFileSync(join(crash, 'dump1.dmp'), 'x'.repeat(100))
    writeFileSync(join(crash, 'nested', 'dump2.dmp'), 'y'.repeat(50))

    const res = await clearRegenerableCacheFiles({
      crashDumpsDir: crash,
      logsDir: join(root, 'logs-missing'),
    })

    expect(readdirSync(crash)).toEqual([])
    // 崩溃转储项应计入释放字节（100 + 50）
    const crashItem = res.removedItems.find((i) => i.label === '崩溃转储')
    expect(crashItem?.bytes).toBe(150)
  })

  it('仅删轮转旧日志 *.log.old，保留保留期内的按天日志', async () => {
    const logs = join(root, 'logs')
    mkdirSync(logs, { recursive: true })
    writeFileSync(join(logs, 'main-2026-12-19.log'), 'current')
    writeFileSync(join(logs, 'main-2026-12-18.log.old'), 'rotated')
    writeFileSync(join(logs, 'main-2026-12-17.log.old'), 'rotated2')

    const res = await clearRegenerableCacheFiles({
      crashDumpsDir: join(root, 'crash-missing'),
      logsDir: logs,
      // 固定「当前时间」，避免测试随真实日期漂移
      nowMs: Date.UTC(2026, 11, 19, 12),
    })

    const remain = readdirSync(logs).sort()
    expect(remain).toEqual(['main-2026-12-19.log'])
    const logItem = res.removedItems.find((i) => i.label === '轮转旧日志')
    expect(logItem).toBeTruthy()
  })

  it('超出保留期的按天日志被清理，未到期的保留（当天必留）', async () => {
    const logs = join(root, 'logs')
    mkdirSync(logs, { recursive: true })
    writeFileSync(join(logs, 'main-2026-12-25.log'), 'today')
    writeFileSync(join(logs, 'main-2026-12-20.log'), 'recent')
    writeFileSync(join(logs, 'main-2026-12-10.log'), 'x'.repeat(10))
    writeFileSync(join(logs, 'main-2026-11-30.log'), 'y'.repeat(20))
    // 非本模块命名的文件绝不误删
    writeFileSync(join(logs, 'notes.txt'), 'keep')

    const res = await clearRegenerableCacheFiles({
      crashDumpsDir: join(root, 'none'),
      logsDir: logs,
      nowMs: Date.UTC(2026, 11, 25, 12),
      logRetentionDays: 7,
    })

    expect(readdirSync(logs).sort()).toEqual([
      'main-2026-12-20.log',
      'main-2026-12-25.log',
      'notes.txt',
    ])
    const expired = res.removedItems.find((i) => i.label.startsWith('过期日志'))
    expect(expired?.bytes).toBe(30)
  })

  it('日志保留策略：轮转产物总是清理，无法解析的文件名不清理', async () => {
    const now = Date.UTC(2026, 11, 25)
    expect(shouldPruneLogFile('main-2026-12-25.log.old', now)).toBe(true)
    expect(shouldPruneLogFile('main-2026-12-25.log', now)).toBe(false)
    expect(shouldPruneLogFile('main-2026-12-17.log', now)).toBe(true)
    expect(shouldPruneLogFile('main-2026-12-18.log', now)).toBe(false)
    expect(shouldPruneLogFile('notes.txt', now)).toBe(false)
    expect(shouldPruneLogFile('main-bad-name.log', now)).toBe(false)
    expect(dayLogTimestamp('main-2026-12-25.log')).toBe(Date.UTC(2026, 11, 25))
    expect(dayLogTimestamp('whatever.log')).toBeNull()
  })

  it('目录均不存在时静默返回 0，不抛错', async () => {
    const res = await clearRegenerableCacheFiles({
      crashDumpsDir: join(root, 'no-such-crash'),
      logsDir: join(root, 'no-such-logs'),
    })
    expect(res.removedItems).toEqual([])
    expect(res.totalRemovedBytes).toBe(0)
  })

  it('总释放字节数 = 各被清除项之和', async () => {
    const crash = join(root, 'crashDumps')
    const logs = join(root, 'logs')
    mkdirSync(crash, { recursive: true })
    mkdirSync(logs, { recursive: true })
    writeFileSync(join(crash, 'a.dmp'), '12345')
    writeFileSync(join(logs, 'old.log.old'), '12345678')

    const res = await clearRegenerableCacheFiles({ crashDumpsDir: crash, logsDir: logs })
    expect(res.totalRemovedBytes).toBe(res.removedItems.reduce((s, x) => s + x.bytes, 0))
    expect(res.totalRemovedBytes).toBe(13)
  })
})
