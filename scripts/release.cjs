#!/usr/bin/env node
/**
 * release.cjs - 版本管理辅助 CLI（bump / tag / release）
 *
 * 子命令：
 *   pnpm release bump <major|minor|patch|prerelease>   更新 package.json 的 version 字段
 *   pnpm release tag    [版本]                          为当前（或指定）版本创建本地 git 轻量标签 vX.Y.Z
 *   pnpm release set <版本>                             直接设定 package.json 的 version（不改动 git）
 *   pnpm release release <major|minor|patch|prerelease> bump + 提交 CHANGELOG + 打标签（不推送）
 *
 * 设计原则（对应用户「暂不打标签 / 不强制 semver」的范围选择）：
 * - 所有 git 操作默认只在本地创建标签，绝不 push；--push 显式开启才推送标签。
 * - --dry-run 只打印将要做的事，不写任何文件、不建任何标签。
 * - 版本纯函数逻辑集中在 scripts/lib/version.cjs（可单测），本文件只负责 I/O 与 git。
 */

const { execSync } = require('child_process')
const fs = require('fs')
const path = require('path')

const projectRoot = path.resolve(__dirname, '..')
const { parseVersion, bumpVersion, nextPrerelease, isVersionString } = require('./lib/version.cjs')

function sh(cmd, opts = {}) {
  const output = execSync(cmd, {
    cwd: projectRoot,
    stdio: opts.capture ? 'pipe' : 'inherit',
    encoding: 'utf8',
    ...opts,
  })
  // stdio: 'inherit' 时 execSync 不返回捕获输出（为 null），只有 capture 模式才有字符串；
  // 统一返回 ''，避免对 null 调用 trim() 抛错（此前导致 tag/release 命令在 git 已成功后仍报错退出）
  return typeof output === 'string' ? output.trim() : ''
}
function readPkg() {
  const raw = fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8')
  return JSON.parse(raw)
}
function writePkg(pkg) {
  // 保持 2 空格缩进 + 末尾换行，避免 diff 噪音
  fs.writeFileSync(path.join(projectRoot, 'package.json'), JSON.stringify(pkg, null, 2) + '\n')
}
function currentGitHead() {
  try {
    return sh('git rev-parse --short HEAD', { capture: true })
  } catch {
    return '(unknown)'
  }
}

const USAGE = `用法：
  pnpm release bump <major|minor|patch|prerelease>   更新 package.json version
  pnpm release tag [版本]                            创建本地 git 轻量标签（默认取当前 package.json 版本）
  pnpm release set <版本>                            直接设定 package.json version
  pnpm release release <major|minor|patch|prerelease> bump + 提交 CHANGELOG + 打标签

  选项：
    --dry-run    只打印将要做的事，不写文件、不建标签
    --push       （tag/release）创建标签后推送到 origin（默认仅本地）`

function fail(msg) {
  console.error(`\n✗ ${msg}`)
  process.exit(1)
}

/** bump package.json 版本并打印，返回新版本 */
function doBump(part, dryRun) {
  const pkg = readPkg()
  const from = pkg.version
  if (!isVersionString(from)) fail(`当前版本 ${from} 无法解析`)
  let to
  try {
    to = part === 'prerelease' ? nextPrerelease(from) : bumpVersion(from, part)
  } catch (e) {
    fail(e.message)
  }
  console.log(`\n📈 bump: ${from} → ${to} (${part})`)
  if (dryRun) {
    console.log('   --dry-run：未写入 package.json')
    return to
  }
  pkg.version = to
  writePkg(pkg)
  console.log(`   ✓ 已更新 package.json version = ${to}`)
  return to
}

/** 创建本地 git 轻量标签；--push 才推送 */
function doTag(version, { dryRun, push } = {}) {
  if (!isVersionString(version)) fail(`无法为 ${version} 打标签（非合法版本）`)
  const tag = version.startsWith('v') ? version : `v${version}`
  // 检查标签是否已存在
  const existing = sh(`git tag -l "${tag}"`, { capture: true })
  if (existing) {
    console.log(`   ⚠ 标签 ${tag} 已存在，跳过创建（如需重建请先 git tag -d ${tag}）`)
    return tag
  }
  if (dryRun) {
    console.log(`   --dry-run：将创建本地标签 ${tag}`)
    return tag
  }
  sh(`git tag -a "${tag}" -m "Release ${tag}"`)
  console.log(`   ✓ 已创建本地标签 ${tag}`)
  if (push) {
    sh(`git push origin "${tag}"`)
    console.log(`   ✓ 已推送标签 ${tag} 到 origin`)
  } else {
    console.log(`   · 未推送（如需发布到远端：git push origin ${tag}）`)
  }
  return tag
}

function main() {
  const args = process.argv.slice(2)
  if (args.length === 0) {
    console.log(USAGE)
    return
  }
  const [cmd, ...rest] = args
  const dryRun = rest.includes('--dry-run')
  const push = rest.includes('--push')
  const valueArgs = rest.filter((a) => !a.startsWith('--'))

  switch (cmd) {
    case 'bump': {
      const part = valueArgs[0]
      if (!['major', 'minor', 'patch', 'prerelease'].includes(part)) {
        fail('bump 需要 major|minor|patch|prerelease 参数')
      }
      doBump(part, dryRun)
      return
    }
    case 'set': {
      const version = valueArgs[0]
      if (!isVersionString(version)) fail(`set 需要合法版本（如 2.0.0 / 2.0.0-alpha），收到 ${version}`)
      const pkg = readPkg()
      console.log(`\n🔧 set: ${pkg.version} → ${version}`)
      if (dryRun) {
        console.log('   --dry-run：未写入 package.json')
        return
      }
      pkg.version = version
      writePkg(pkg)
      console.log(`   ✓ 已更新 package.json version = ${version}`)
      return
    }
    case 'tag': {
      const version = valueArgs[0] || readPkg().version
      console.log(`\n🏷️  tag: ${version} @ ${currentGitHead()}`)
      doTag(version, { dryRun, push })
      return
    }
    case 'release': {
      const part = valueArgs[0]
      if (!['major', 'minor', 'patch', 'prerelease'].includes(part)) {
        fail('release 需要 major|minor|patch|prerelease 参数')
      }
      console.log(`\n🚀 release ${part} @ ${currentGitHead()}`)
      const version = doBump(part, dryRun)
      // 追加 CHANGELOG 占位（若存在）
      const changelog = path.join(projectRoot, 'CHANGELOG.md')
      if (fs.existsSync(changelog)) {
        const stamp = new Date().toISOString().slice(0, 10)
        // 与文件内既有条目 / 模板保持同一格式：`## [X.Y.Z] - YYYY-MM-DD`
        const entry = `\n## [${version}] - ${stamp}\n\n- 版本发布（${part}）\n`
        if (dryRun) {
          console.log('   --dry-run：将在 CHANGELOG.md 追加条目')
        } else {
          const current = fs.readFileSync(changelog, 'utf8')
          // 插到首个「正式版本」条目之前：跳过 [Unreleased]（它也是 `## [..]` 形式，
          // 旧实现会命中它，把发版条目插到 Unreleased 之上）。无正式版本段时追加到末尾。
          const anchor = current.search(/\n## \[(?!Unreleased)/)
          const next = anchor >= 0 ? current.slice(0, anchor) + entry + current.slice(anchor) : `${current}\n${entry}`
          fs.writeFileSync(changelog, next)
          console.log('   ✓ 已在 CHANGELOG.md 追加条目')
          sh('git add CHANGELOG.md package.json')
          sh(`git commit -m "chore(release): ${version}"`)
          console.log('   ✓ 已提交版本变更')
        }
      }
      doTag(version, { dryRun, push })
      console.log('\n✅ release 完成')
      return
    }
    default:
      fail(`未知子命令 ${cmd}\n\n${USAGE}`)
  }
}

try {
  main()
} catch (e) {
  fail(e.message || String(e))
}
