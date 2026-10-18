#!/usr/bin/env node
/**
 * 曲库快照完整性校验（D7 回归测试）
 *
 * 用法：
 *   node scripts/verify-library-integrity.cjs <snapshot.json>   # 审计一份曲库快照
 *   node scripts/verify-library-integrity.cjs --self-test       # 校验本脚本的规则引擎（CI 用）
 *   node scripts/verify-library-integrity.cjs                   # 自动查找默认快照，找不到则 SKIP
 *
 * 快照来源：应用「设置 → 数据维护 → 导出曲库快照」（library:export-snapshot）。
 * 快照格式：{ generatedAt, appVersion, songs: Song[], artists: Artist[], albums: Album[] }
 *
 * fixture（tests/fixtures/library/*.snapshot.json）在标准快照上增加 _meta 块：
 *   _meta.existingFiles  模拟文件系统视图：仅列出的路径被视为「存在」，
 *                        使 CI（无真实音频文件）能确定性复现 orphan / broken_cover 结果；
 *                        真实导出的快照无此字段，回退为真实 fs.existsSync。
 *   _meta.expect         --self-test 断言依据：各规则的预期命中数（缺省视为 0）。
 *
 * 校验规则与 src/renderer/services/MusicLibrary.ts 的 validate() 保持一致：
 *   orphan          歌曲文件不存在（改名/删除后的残留条目）
 *   stale_duration  duration === 0（时长未探测）
 *   missing_meta    artist === '未知艺术家'（ID3 标签缺失，退化为文件名推断）
 *   broken_cover    cover 路径对应文件不存在
 *   dup             同名且时长差 ≤ 1s 的重复条目（保留最早添加者）
 *
 * 退出码：审计模式下检出 orphan / dup（数据损坏级）返回 1，其余情况返回 0。
 */

const fs = require('fs')
const path = require('path')

/** 与 MusicLibrary.DURATION_TOLERANCE_SEC 保持一致 */
const DURATION_TOLERANCE_SEC = 1
/** 数据损坏级问题：检出即返回非零退出码 */
const FATAL_TYPES = new Set(['orphan', 'dup'])

/**
 * 纯规则引擎：对快照数据做五类校验（不触碰文件系统，除非传入 existsFn 默认实现）。
 * @param {object} snapshot 曲库快照
 * @param {{ existsFn?: (p: string) => boolean, skipFs?: boolean }} [options]
 * @returns {{ ok: boolean, issues: Array<{type: string, songId: string, detail: string}> }}
 */
function validateLibrary(snapshot, options = {}) {
  const { existsFn = defaultExists, skipFs = false } = options
  const issues = []
  const songs = Array.isArray(snapshot && snapshot.songs) ? snapshot.songs : []

  for (const s of songs) {
    if (!s || typeof s !== 'object') continue
    const songId = String(s.id ?? '?')

    if (!skipFs && typeof s.path === 'string' && !existsFn(s.path)) {
      issues.push({ type: 'orphan', songId, detail: `文件不存在：${s.path}` })
      continue // 孤儿条目不再继续其余检查（与 validate() 一致）
    }
    if (s.duration === 0 || s.duration === undefined || s.duration === null) {
      issues.push({ type: 'stale_duration', songId, detail: '时长未探测（duration=0）' })
    }
    if (s.artist === '未知艺术家') {
      issues.push({ type: 'missing_meta', songId, detail: '艺术家标签缺失，已退化为文件名推断' })
    }
    if (!skipFs && typeof s.cover === 'string' && s.cover && !existsFn(s.cover)) {
      issues.push({ type: 'broken_cover', songId, detail: `封面文件不存在：${s.cover}` })
    }
  }

  // 重复检测：保留最早 addedAt 的条目
  const sorted = [...songs].sort((a, b) => (a?.addedAt ?? 0) - (b?.addedAt ?? 0))
  const kept = []
  for (const s of sorted) {
    if (!s || typeof s !== 'object') continue
    if (kept.some((k) => isDuplicateSong(s, k))) {
      issues.push({
        type: 'dup',
        songId: String(s.id ?? '?'),
        detail: `与同名同长歌曲重复：${String(s.title ?? '')}`,
      })
    } else {
      kept.push(s)
    }
  }

  return { ok: issues.length === 0, issues }
}

/** 与 MusicLibrary.isDuplicateSong 一致：同名（忽略大小写/首尾空白）+ 时长差 ≤ 容差 */
function isDuplicateSong(a, b) {
  const ta = String(a.title ?? '').trim().toLowerCase()
  const tb = String(b.title ?? '').trim().toLowerCase()
  if (ta !== tb) return false
  const da = Number(a.duration) || 0
  const db = Number(b.duration) || 0
  if (da === 0 || db === 0) return false
  return Math.abs(da - db) <= DURATION_TOLERANCE_SEC
}

/** 默认文件存在性判定（真实文件系统） */
function defaultExists(p) {
  try {
    return fs.existsSync(p)
  } catch {
    return false
  }
}

/** 打印审计报告 */
function printReport(label, result) {
  const byType = {}
  for (const issue of result.issues) byType[issue.type] = (byType[issue.type] ?? 0) + 1
  console.log(`\n=== 曲库完整性校验：${label} ===`)
  console.log('问题总数:', result.issues.length)
  for (const type of [...FATAL_TYPES, 'stale_duration', 'missing_meta', 'broken_cover']) {
    if (byType[type]) console.log(`  ${type}: ${byType[type]}`)
  }
  for (const issue of result.issues.slice(0, 50)) {
    console.log(`  - [${issue.type}] ${issue.songId} ${issue.detail}`)
  }
  if (result.issues.length > 50) console.log(`  ...（省略 ${result.issues.length - 50} 条）`)
}

/** fixture 目录：tests/fixtures/library/*.snapshot.json */
const FIXTURE_DIR = path.join(__dirname, '..', 'tests', 'fixtures', 'library')

/** 统计各规则命中数 */
function countByType(issues) {
  const counts = {}
  for (const issue of issues) counts[issue.type] = (counts[issue.type] ?? 0) + 1
  return counts
}

/**
 * 从快照 _meta.existingFiles 构造模拟文件系统视图。
 * fixture 用它在无真实音频文件的 CI 环境确定性复现校验结果；
 * 真实导出的快照无此字段，回退到真实 fs.existsSync。
 */
function existsFnFromSnapshot(snapshot) {
  const meta = snapshot && snapshot._meta
  if (meta && Array.isArray(meta.existingFiles)) {
    const existing = new Set(meta.existingFiles)
    return { existsFn: (p) => existing.has(p), simulated: true }
  }
  return { existsFn: defaultExists, simulated: false }
}

/** 自检：加载全部 fixture，断言各规则计数与其 _meta.expect 声明一致 */
function runSelfTest() {
  if (!fs.existsSync(FIXTURE_DIR)) {
    console.error(`✗ fixture 目录不存在：${FIXTURE_DIR}`)
    return 1
  }
  const files = fs.readdirSync(FIXTURE_DIR).filter((f) => f.endsWith('.snapshot.json')).sort()
  if (files.length === 0) {
    console.error(`✗ 未找到 fixture（${FIXTURE_DIR} 下无 *.snapshot.json）`)
    return 1
  }
  const RULE_TYPES = ['orphan', 'dup', 'stale_duration', 'missing_meta', 'broken_cover']
  let failed = 0
  console.log('=== verify-library-integrity 自检（fixture 驱动）===')
  for (const file of files) {
    let snapshot
    try {
      snapshot = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, file), 'utf-8'))
    } catch (e) {
      console.error(`✗ ${file}: JSON 解析失败 → ${String(e)}`)
      failed++
      continue
    }
    const { existsFn } = existsFnFromSnapshot(snapshot)
    const result = validateLibrary(snapshot, { existsFn })
    const counts = countByType(result.issues)
    const expect = (snapshot._meta && snapshot._meta.expect) || {}
    const mismatches = RULE_TYPES.filter((t) => (counts[t] ?? 0) !== (expect[t] ?? 0))
    if (mismatches.length > 0) {
      failed++
      console.error(
        `✗ ${file}: 规则计数不符 → ${mismatches
          .map((t) => `${t} 期望${expect[t] ?? 0}/实际${counts[t] ?? 0}`)
          .join(', ')}`,
      )
    } else {
      console.log(`✓ ${file}: ${result.issues.length} 个问题与 _meta.expect 一致`)
    }
  }
  if (failed > 0) {
    console.error(`✗ 自检失败：${failed}/${files.length} 个 fixture 不符`)
    return 1
  }
  console.log(`✓ ${files.length} 个 fixture 全部符合预期`)
  return 0
}

function main() {
  const arg = process.argv[2]

  if (arg === '--self-test') {
    process.exit(runSelfTest())
  }

  const projectRoot = path.resolve(__dirname, '..')
  const defaultPath = path.join(projectRoot, 'library-snapshot.json')
  const snapshotPath = arg || defaultPath

  if (!fs.existsSync(snapshotPath)) {
    console.log(`SKIP: 未找到曲库快照（${snapshotPath}）`)
    console.log('提示：在应用「设置 → 数据维护 → 导出曲库快照」生成后，再执行本脚本审计。')
    process.exit(0)
  }

  let snapshot
  try {
    snapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf-8'))
  } catch (e) {
    console.error(`ERROR: 快照 JSON 解析失败：${String(e)}`)
    process.exit(1)
  }

  const { existsFn, simulated } = existsFnFromSnapshot(snapshot)
  const result = validateLibrary(snapshot, { existsFn })
  printReport(`${snapshotPath}${simulated ? '（模拟文件系统视图）' : ''}`, result)

  const fatal = result.issues.filter((i) => FATAL_TYPES.has(i.type))
  if (fatal.length > 0) {
    console.error(`✗ 检出 ${fatal.length} 条数据损坏级问题（orphan/dup）`)
    process.exit(1)
  }
  console.log(result.ok ? '✓ 曲库数据完整' : '⚠ 仅存在非损坏级告警（不影响一致性）')
}

main()
