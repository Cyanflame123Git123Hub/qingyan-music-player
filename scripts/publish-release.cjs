#!/usr/bin/env node
/**
 * publish-release.cjs - 资产传齐后自动发布 GitHub Release
 *
 * 流程（与 .github/workflows/release.yml 的 publish 作业同源）：
 *   1. 校验 tag 与 package.json 版本一致、CHANGELOG 版本节存在
 *   2. 校验本地资产齐全（三平台安装包 + 版本号匹配，防止误发旧包）
 *   3. 已发布 Release 直接拒绝；草稿则复用并刷新正文，否则新建草稿
 *   4. 逐个上传资产（同名覆盖），上传后核对远端资产传齐
 *   5. 资产传齐才解除草稿状态自动发布
 *
 * 用法：
 *   GITHUB_TOKEN=... node scripts/publish-release.cjs [--tag v2.5.30] [--assets-dir artifacts]
 *   node scripts/publish-release.cjs --dry-run
 *
 * 凭据仅从 GITHUB_TOKEN / GH_TOKEN 环境变量读取，不接收命令行参数。
 */

const fs = require('fs')
const path = require('path')
const { execSync } = require('child_process')
const {
  collectAssets,
  checkAssetsReady,
  buildReleaseNotes,
  parseRepoFromRemote,
} = require('./lib/release-assets.cjs')

const root = path.resolve(__dirname, '..')

const USAGE = `用法：node scripts/publish-release.cjs [选项]
  --tag <vX.Y.Z>          发布标签（默认 v + package.json version）
  --assets-dir <dir>      资产目录（默认 release）
  --notes-file <path>     Release 正文文件（默认由 CHANGELOG 生成）
  --repo <owner/repo>     目标仓库（默认取 origin remote 或 GITHUB_REPOSITORY）
  --dry-run               只打印计划，不调用 GitHub API
  --help                  显示帮助
`

function fail(msg) {
  console.error(`\n✗ ${msg}`)
  process.exit(1)
}

function parseArgs(argv) {
  const opts = {
    tag: '',
    assetsDir: 'release',
    notesFile: '',
    repo: process.env.GITHUB_REPOSITORY || '',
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
    const value = argv[++i]
    if (arg === '--tag') opts.tag = value || ''
    else if (arg === '--assets-dir') opts.assetsDir = value || ''
    else if (arg === '--notes-file') opts.notesFile = value || ''
    else if (arg === '--repo') opts.repo = value || ''
    else fail(`未知参数：${arg}\n${USAGE}`)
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

function makeGitHubClient(repo, token) {
  const apiBase = `https://api.github.com/repos/${repo}`
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'qingyan-music-player-publish',
  }

  async function request(url, options = {}) {
    const res = await fetch(url, {
      ...options,
      headers: { ...headers, ...(options.headers || {}) },
    })
    const text = await res.text()
    let data = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = text
    }
    if (!res.ok) {
      const message = data && typeof data === 'object' ? data.message : String(data)
      throw new Error(`HTTP ${res.status} ${url}: ${message}`)
    }
    return data
  }

  return {
    getReleaseByTag: (tag) =>
      request(`${apiBase}/releases/tags/${encodeURIComponent(tag)}`).catch((e) => {
        if (/HTTP 404 /.test(e.message)) return null
        throw e
      }),
    createDraft: (body) =>
      request(`${apiBase}/releases`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    updateDraft: (id, body) =>
      request(`${apiBase}/releases/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    deleteAsset: (id) => request(`${apiBase}/releases/assets/${id}`, { method: 'DELETE' }),
    uploadAsset: async (releaseId, asset) => {
      const existing = await request(`${apiBase}/releases/${releaseId}/assets?per_page=100`)
      const dup = (existing || []).find((a) => a.name === asset.name)
      if (dup) await request(`${apiBase}/releases/assets/${dup.id}`, { method: 'DELETE' })
      const url = `https://uploads.github.com/repos/${repo}/releases/${releaseId}/assets?name=${encodeURIComponent(asset.name)}`
      // 大文件上传偶发 502/504 或连接中断，最多重试 3 次
      const buffer = fs.readFileSync(asset.filePath)
      const maxAttempts = 3
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        let err = null
        try {
          const res = await fetch(url, {
            method: 'POST',
            headers: {
              ...headers,
              'Content-Type': 'application/octet-stream',
              'Content-Length': String(asset.size),
            },
            body: buffer,
          })
          const text = await res.text()
          if (res.ok) return JSON.parse(text)
          let message = text
          try {
            message = JSON.parse(text).message || text
          } catch {
            // 保留原始响应文本
          }
          err = new Error(`HTTP ${res.status} 上传 ${asset.name} 失败: ${message}`)
          // 4xx 属请求/权限错误，重试不会成功
          if (res.status < 500) throw err
        } catch (e) {
          err = e
          if (/HTTP 4\d\d /.test(e.message)) throw e
        }
        if (attempt === maxAttempts) throw err
        console.warn(`  ↻ ${asset.name} 上传失败（${err.message}），第 ${attempt}/${maxAttempts} 次重试`)
        await new Promise((r) => setTimeout(r, 1500 * attempt))
      }
    },
    getRelease: (id) => request(`${apiBase}/releases/${id}`),
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  const version = pkg.version
  const tag = opts.tag || `v${version}`
  const tagVersion = tag.startsWith('v') ? tag.slice(1) : tag

  if (!/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag)) {
    fail(`标签格式不合法：${tag}（期望 vX.Y.Z[-prerelease]）`)
  }
  if (tagVersion !== version) {
    fail(`版本不一致：tag=${tagVersion} 但 package.json version=${version}`)
  }

  const assetsDir = path.resolve(root, opts.assetsDir)
  const assets = collectAssets(assetsDir)
  const localCheck = checkAssetsReady(assets.map((a) => a.name), version)
  if (!localCheck.ok) {
    fail(
      `资产未传齐，拒绝发布：\n` +
        `  缺少安装包：${localCheck.missing.join(', ') || '无'}\n` +
        `  版本不匹配：${localCheck.mismatched.join(', ') || '无'}\n` +
        `  目录：${assetsDir}`,
    )
  }

  const changelog = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8')
  const notes = opts.notesFile
    ? fs.readFileSync(path.resolve(root, opts.notesFile), 'utf8')
    : buildReleaseNotes({ tag, version, assetNames: assets.map((a) => a.name), changelog })
  const repo = opts.repo || detectRepo()
  const isPrerelease = tag.includes('-')
  const title = `青焰音乐日记 ${tag}`

  console.log(`发布标签：${tag}（版本 ${version}，仓库 ${repo || '(未解析)'}）`)
  console.log(`资产目录：${assetsDir}（${assets.length} 个文件，三平台安装包齐全）`)
  for (const a of assets) console.log(`  - ${a.name} (${a.size} B)`)

  if (opts.dryRun) {
    console.log('\n--dry-run：校验通过，未创建/发布 Release')
    return
  }

  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN
  if (!token) fail('缺少 GITHUB_TOKEN / GH_TOKEN 环境变量')
  if (!repo || !/^[^/]+\/[^/]+$/.test(repo)) fail(`无法解析仓库：${repo}`)

  const client = makeGitHubClient(repo, token)
  const existing = await client.getReleaseByTag(tag).catch((e) => fail(`查询 Release 失败：${e.message}`))
  if (existing && !existing.draft) {
    fail(`${tag} 已发布且为不可变 Release，禁止重跑；请 bump 新版本号`)
  }

  let release
  if (existing) {
    console.log(`\n复用草稿 Release：${tag} (#${existing.id})`)
    release = await client
      .updateDraft(existing.id, { name: title, body: notes, prerelease: isPrerelease })
      .catch((e) => fail(`刷新草稿失败：${e.message}`))
  } else {
    console.log(`\n创建草稿 Release：${tag}`)
    release = await client
      .createDraft({
        tag_name: tag,
        name: title,
        body: notes,
        draft: true,
        prerelease: isPrerelease,
        target_commitish: process.env.GITHUB_SHA || undefined,
      })
      .catch((e) => fail(`创建草稿失败：${e.message}`))
  }

  for (const asset of assets) {
    console.log(`上传资产：${asset.name}`)
    await client.uploadAsset(release.id, asset).catch((e) => fail(`上传资产失败：${e.message}`))
  }

  const final = await client.getRelease(release.id).catch((e) => fail(`核对远端资产失败：${e.message}`))
  const remoteNames = (final.assets || []).map((a) => a.name)
  const remoteCheck = checkAssetsReady(remoteNames, version)
  if (!remoteCheck.ok) {
    fail(
      `远端资产未传齐，保留草稿不发布：\n` +
        `  缺少安装包：${remoteCheck.missing.join(', ') || '无'}\n` +
        `  版本不匹配：${remoteCheck.mismatched.join(', ') || '无'}`,
    )
  }

  console.log(`\n远端资产已传齐（${remoteNames.length} 个），发布 Release：${tag}`)
  const published = await client
    .updateDraft(release.id, { draft: false })
    .catch((e) => fail(`发布草稿失败：${e.message}`))
  console.log(`✅ 发布完成：${published.html_url}`)
}

main().catch((e) => fail(`未预期错误：${e.message}`))
