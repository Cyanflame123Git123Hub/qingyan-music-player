/**
 * release-assets.cjs - 发布资产纯逻辑（收集、完整性校验、Release 正文生成）
 *
 * 无 I/O 副作用的函数集中在此，便于单测；CLI 与 GitHub API 调用见 scripts/publish-release.cjs。
 */

const fs = require('fs')
const path = require('path')

/** 允许上传的资产后缀（与 release.yml 上传白名单一致） */
const ASSET_SUFFIXES = [
  '.exe',
  '.exe.blockmap',
  '.dmg',
  '.dmg.blockmap',
  '.AppImage',
  '.yml',
]

/** 必备三平台安装包后缀（上传后核对远端资产是否传齐） */
const REQUIRED_INSTALLER_SUFFIXES = ['.exe', '.dmg', '.AppImage']

/** 判断文件名是否属于允许上传的资产 */
function isAssetFile(name) {
  return ASSET_SUFFIXES.some((suffix) => name.endsWith(suffix))
}

/** 判断文件名是否为安装包（排除 .blockmap） */
function isInstallerFile(name) {
  return REQUIRED_INSTALLER_SUFFIXES.some((suffix) => name.endsWith(suffix))
}

/**
 * 收集资产目录中的有效文件（相对路径 / 绝对路径）。
 * @param {string} dir 资产根目录（如 release/ 或 artifacts/）
 * @returns {{ name: string, filePath: string, size: number }[]}
 */
function collectAssets(dir) {
  const result = []
  if (!fs.existsSync(dir)) return result
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (entry.isFile() && isAssetFile(entry.name)) {
        const stat = fs.statSync(full)
        if (stat.size > 0) {
          result.push({ name: entry.name, filePath: full, size: stat.size })
        }
      }
    }
  }
  walk(dir)
  // 同名文件（多平台目录）保留首个，避免重复上传
  const seen = new Set()
  return result.filter((a) => {
    if (seen.has(a.name)) return false
    seen.add(a.name)
    return true
  })
}

/**
 * 校验资产是否传齐：三平台安装包齐全，且文件名带目标版本号（防止误发旧版本包）。
 * @param {string[]} names 资产文件名列表（本地或远端）
 * @param {string} version 目标版本（如 2.5.30，不含 v）
 * @returns {{ ok: boolean, missing: string[], mismatched: string[] }}
 */
function checkAssetsReady(names, version) {
  const missing = []
  const mismatched = []
  for (const suffix of REQUIRED_INSTALLER_SUFFIXES) {
    const candidates = names.filter((n) => n.endsWith(suffix))
    if (candidates.length === 0) {
      missing.push(suffix)
    } else if (!candidates.some((n) => n.includes(version))) {
      mismatched.push(candidates.join(', '))
    }
  }
  return { ok: missing.length === 0 && mismatched.length === 0, missing, mismatched }
}

/**
 * 从 CHANGELOG 文本抽取指定版本节；找不到时回退 [Unreleased]。
 * @param {string} changelog
 * @param {string} version 目标版本（不含 v）
 * @returns {string}
 */
function extractChangelogSection(changelog, version) {
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const section = new RegExp(`^## \\[${escaped}\\]`, 'm').test(changelog)
    ? `[${version}]`
    : '[Unreleased]'
  const lines = changelog.split(/\r?\n/)
  const out = []
  let capture = false
  for (const line of lines) {
    if (capture && (/^## /.test(line) || /^---/.test(line)) && !line.includes(section)) break
    if (capture) out.push(line)
    if (/^## /.test(line) && line.includes(section)) {
      capture = true
      out.push(line)
    }
  }
  return out.slice(0, 80).join('\n').trim()
}

/**
 * 生成 Release 正文：实际产物下载名 + CHANGELOG 对应版本节。
 * @param {{ tag: string, version: string, assetNames: string[], changelog: string, builtAt?: string }} args
 */
function buildReleaseNotes({ tag, version, assetNames, changelog, builtAt }) {
  const installers = assetNames.filter(isInstallerFile).sort()
  const downloadLines = installers.map((name) => `- \`${name}\``)
  const notes = [
    `## ${tag}`,
    '',
    `构建时间：${builtAt || new Date().toISOString()}`,
    '',
    '### 下载',
    '',
    ...downloadLines,
    '',
    '### 更新记录',
    '',
    extractChangelogSection(changelog, version),
  ]
  return notes.join('\n').trim() + '\n'
}

/** 从 git remote URL 解析 owner/repo */
function parseRepoFromRemote(url) {
  if (!url) return null
  const cleaned = url.trim().replace(/\.git$/, '')
  const ssh = cleaned.match(/git@[^:]+:([^/]+)\/([^/]+)$/)
  if (ssh) return `${ssh[1]}/${ssh[2]}`
  const https = cleaned.match(/https?:\/\/[^/]+\/([^/]+)\/([^/]+)$/)
  if (https) return `${https[1]}/${https[2]}`
  return null
}

module.exports = {
  ASSET_SUFFIXES,
  REQUIRED_INSTALLER_SUFFIXES,
  isAssetFile,
  isInstallerFile,
  collectAssets,
  checkAssetsReady,
  extractChangelogSection,
  buildReleaseNotes,
  parseRepoFromRemote,
}
