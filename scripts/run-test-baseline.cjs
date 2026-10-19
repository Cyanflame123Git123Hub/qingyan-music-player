/**
 * 运行全量单元测试并按基线清单对比失败集合。
 *
 * 直接 `pnpm test` 在存量失败未清理时会退出 1；该脚本改为：
 *   1) 先跑 Vitest 并产出 JSON；
 *   2) 再与 tests/baseline/known-failures.json 对比；
 *   3) 只有"基线外新增失败"才返回 1。
 *
 * 子进程使用 stdio: 'inherit'，避免受限环境对管道句柄的限制。
 */

const { spawnSync } = require('child_process')
const path = require('path')

const root = path.resolve(__dirname, '..')
const vitestEntry = path.join(root, 'node_modules', 'vitest', 'vitest.mjs')
const resultsFile = 'vitest-results.json'

const run = spawnSync(
  process.execPath,
  [vitestEntry, 'run', '--reporter=json', `--outputFile=${resultsFile}`],
  { cwd: root, stdio: 'inherit' },
)

if (run.error) {
  console.error(`[baseline] 启动 Vitest 失败：${run.error.message}`)
  process.exit(2)
}

const check = spawnSync(
  process.execPath,
  [path.join(__dirname, 'check-test-baseline.cjs'), resultsFile],
  { cwd: root, stdio: 'inherit' },
)

process.exit(check.status ?? 1)
