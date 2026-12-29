#!/usr/bin/env node
/**
 * cleanup-failed-runs.cjs - 一次删除 GitHub Actions 失败流程
 *
 * 仅删除运行记录与日志/产物，不影响代码、tag 与已发布 Release。
 * 凭据仅从 GITHUB_TOKEN / GH_TOKEN 环境变量读取，不接收命令行参数。
 *
 * 用法：
 *   GITHUB_TOKEN=... node scripts/cleanup-failed-runs.cjs [--dry-run] [--workflow Release]
 *   GITHUB_TOKEN=... node scripts/cleanup-failed-runs.cjs --all          # 清理所有工作流
 *   GITHUB_TOKEN=... node scripts/cleanup-failed-runs.cjs --repo owner/repo --pages 5
 */

const path = require('path')
const { execSync } = require('child_process')
const { parseRepoFromRemote } = require('./lib/release-assets.cjs')

const root = path.resolve(__dirname, '..')

const USAGE = `用法：node scripts/cleanup-failed-runs.cjs [选项]
  --repo <owner/repo>   目标仓库（默认取 GITHUB_REPOSITORY 或 origin remote）
  --workflow <name>     仅删除工作流名称包含该关键词的失败记录（默认 Release）
  --all                 清理所有工作流的失败记录（等价于 --workflow ''）
  --pages <n>           最多拉取的失败记录页数，每页 100 条（默认 3）
  --dry-run             只列出待删除记录，不执行删除
  --help                显示帮助
`

function fail(msg) {
  console.error(`\n✗ ${msg}`)
  process.exit(1)
}

function parseArgs(argv) {
  const opts = {
    repo: process.env.GITHUB_REPOSITORY || '',
    workflow: 'Release',
    pages: 3,
    dryRun: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') {
      console.log(USAGE)
      process.exit(0)
    }
    if (arg === '--dry-run') {
      opts.dryRun = true
      continue
    }
    if (arg === '--all') {
      opts.workflow = ''
      continue
    }
    const value = argv[++i]
    if (arg === '--repo') opts.repo = value || ''
    else if (arg === '--workflow') opts.workflow = value || ''
    else if (arg === '--pages') {
      const n = Number(value)
      if (!Number.isInteger(n) || n < 1 || n > 20) fail(`--pages 需为 1~20 的整数：${value}`)
      opts.pages = n
    } else fail(`未知参数：${arg}\n${USAGE}`)
  }
  return opts
}

function detectRepo() {
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY
  try {
    const url = execSync('git remote get-url origin', { cwd: root, encoding: 'utf8' })
    return parseRepoFromRemote(url)
  } catch {
    return null
  }
}

function makeClient(repo, token) {
  const apiBase = `https://api.github.com/repos/${repo}`
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'qingyan-music-player-cleanup',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  }

  async function request(url, options = {}) {
    const res = await fetch(url, {
      ...options,
      headers: { ...headers, ...(options.headers || {}) },
    })
    const text = await res.text()
    let data
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = text
    }
    if (!res.ok) {
      const message = data && typeof data === 'object' ? data.message : String(data)
      const err = new Error(`HTTP ${res.status} ${url}: ${message}`)
      err.status = res.status
      throw err
    }
    return data
  }

  return {
    listFailedRuns: (page) =>
      request(
        `${apiBase}/actions/runs?${new URLSearchParams({
          status: 'completed',
          conclusion: 'failure',
          per_page: '100',
          page: String(page),
        })}`,
      ),
    deleteRun: (id) => request(`${apiBase}/actions/runs/${id}`, { method: 'DELETE' }),
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const repo = opts.repo || detectRepo()
  if (!repo || !/^[^/]+\/[^/]+$/.test(repo)) fail(`无法解析仓库：${repo}`)
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN

  const client = makeClient(repo, token)
  const runs = []
  for (let page = 1; page <= opts.pages; page++) {
    const data = await client.listFailedRuns(page).catch((e) => fail(`拉取失败流程失败：${e.message}`))
    const batch = data.workflow_runs || []
    runs.push(...batch)
    if (batch.length < 100) break
  }

  // GitHub /actions/runs 的 conclusion 查询参数在部分场景不生效，客户端必须再过滤一次
  const failed = runs.filter((r) => r.conclusion === 'failure')
  const keyword = opts.workflow.trim().toLowerCase()
  const targets = keyword
    ? failed.filter((r) => (r.name || '').toLowerCase().includes(keyword))
    : failed

  console.log(
    `仓库：${repo}｜已扫描 completed 流程：${runs.length}｜失败流程：${failed.length}｜待删除：${targets.length}`,
  )
  if (targets.length === 0) {
    console.log('没有需要删除的失败流程')
    return
  }

  for (const run of targets) {
    console.log(
      `  - ${run.id}  ${run.name}  ${run.head_sha.slice(0, 7)}  ${run.created_at}` +
        (opts.dryRun ? '（dry-run）' : ''),
    )
  }

  if (opts.dryRun) {
    console.log('\n--dry-run：未执行删除')
    return
  }
  if (!token) fail('缺少 GITHUB_TOKEN / GH_TOKEN 环境变量（删除需仓库写权限）')

  let deleted = 0
  const errors = []
  for (const run of targets) {
    try {
      await client.deleteRun(run.id)
      deleted++
      console.log(`✓ 已删除 ${run.id} (${run.name})`)
    } catch (e) {
      errors.push(`${run.id}: ${e.message}`)
      console.error(`✗ 删除失败 ${run.id} (${run.name}): ${e.message}`)
      if (e.status === 401 || e.status === 403) break
    }
  }

  console.log(`\n完成：删除 ${deleted}/${targets.length}，失败 ${errors.length}`)
  if (errors.length) {
    console.error(errors.join('\n'))
    process.exitCode = 1
  }
}

main().catch((e) => fail(`未预期错误：${e.message}`))
