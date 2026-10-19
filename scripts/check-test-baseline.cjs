/**
 * 测试基线对比（存量失败 allowlist）
 *
 * 用途：仓库存在一批与本次改动无关的存量失败用例。把它们固化在
 * `tests/baseline/known-failures.json` 后，PR 只需关注"新增失败"：
 *   - 出现基线之外的失败 → 退出码 1（阻断合并）
 *   - 基线中的用例被修复 → 仅提示，可手动从清单移除
 *
 * 用法：
 *   node node_modules/vitest/vitest.mjs run --reporter=json --outputFile=vitest-results.json
 *   node scripts/check-test-baseline.cjs vitest-results.json
 * 或直接：
 *   pnpm test:baseline
 */

const fs = require('fs')
const path = require('path')

const root = path.resolve(__dirname, '..')
const resultsPath = path.resolve(root, process.argv[2] || 'vitest-results.json')
const baselinePath = path.resolve(
  root,
  process.argv[3] || 'tests/baseline/known-failures.json',
)

function readJson(filePath, label) {
  if (!fs.existsSync(filePath)) {
    console.error(`[baseline] 找不到${label}：${filePath}`)
    process.exit(2)
  }
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch (error) {
    console.error(`[baseline] 解析${label}失败：${error.message}`)
    process.exit(2)
  }
}

const results = readJson(resultsPath, '测试结果')
const baseline = readJson(baselinePath, '基线清单')
const known = new Set(
  (baseline.failures || []).map((failure) => failure.fullName || failure.title),
)

const current = []
for (const file of results.testResults || []) {
  for (const assertion of file.assertionResults || []) {
    if (assertion.status !== 'failed') continue
    current.push({
      fullName: assertion.fullName || assertion.title,
      title: assertion.title,
      file: path.relative(root, file.name).split(path.sep).join('/'),
    })
  }
}

const currentNames = new Set(current.map((item) => item.fullName))
const newFailures = current.filter((item) => !known.has(item.fullName))
const fixed = [...known].filter((name) => !currentNames.has(name))

const summary = results.numTotalTests
  ? `共 ${results.numTotalTests} 项，失败 ${results.numFailedTests ?? current.length} 项`
  : `失败 ${current.length} 项`
console.log(`[baseline] ${summary}；基线允许 ${known.size} 项`)

if (fixed.length > 0) {
  console.log(`[baseline] 已修复 ${fixed.length} 项（可从清单移除）：`)
  for (const name of fixed) console.log(`  - ${name}`)
}

if (newFailures.length > 0) {
  console.error(`[baseline] 发现 ${newFailures.length} 项基线外新增失败：`)
  for (const failure of newFailures) {
    console.error(`  - ${failure.file} :: ${failure.title}`)
  }
  process.exit(1)
}

console.log('[baseline] 无基线外新增失败 ✅')
