#!/usr/bin/env node
/**
 * 公开文档与凭据泄漏门禁
 *
 * 背景：公开仓库中一旦跟踪内部审计报告/改进计划/签名说明，即通过 GitHub、
 * 克隆与 fork 永久暴露（删除当前文件不能撤回历史）。本脚本做两件事：
 *   1. 白名单校验：docs/ 下仅允许 README.md、architecture.md、developer/**.md 与 user/**.md；
 *   2. 内容扫描：对公开文档与 README / CHANGELOG 扫描本机路径与常见凭据特征。
 *
 * 用法：node scripts/verify-public-docs.cjs（CI 中通过 pnpm verify:public-docs 调用）
 */
const { execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')

const projectRoot = path.resolve(__dirname, '..')

// docs/ 下允许公开跟踪的文件（新增用户文档统一放 docs/user/；VitePress 站点配置单独放行）
const ALLOWED_DOC_PATTERNS = [
  /^docs\/README\.md$/,
  /^docs\/architecture\.md$/,
  /^docs\/developer\/.+\.md$/,
  /^docs\/user\/.+\.md$/,
  /^docs\/\.vitepress\/config\.[cm]?[jt]s$/,
  /^docs\/\.vitepress\/theme\/.+$/,
  /^docs\/user\/public\/.+$/,
]

// 始终扫描的根文档
const ROOT_PUBLIC_FILES = ['README.md', 'CHANGELOG.md']

// 敏感特征（只写通用规则，不内嵌任何真实口令/令牌值）
const SENSITIVE_PATTERNS = [
  { label: 'Windows 用户目录绝对路径', re: /\b[A-Za-z]:[\\/]Users[\\/]/i },
  { label: '本机项目/数据目录绝对路径', re: /\b[A-Za-z]:[\\/](?:music player|23313|secrets)\b/i },
  { label: 'file:// 本机盘符路径', re: /file:\/\/\/[A-Za-z]:\//i },
  { label: '私钥块', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { label: 'GitHub Token', re: /\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{20,}\b/ },
  { label: 'AWS Access Key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: '通用 API Key 前缀', re: /\b(?:sk|pk)-[A-Za-z0-9_-]{20,}\b/ },
  { label: 'Google API Key', re: /\bAIza[0-9A-Za-z_-]{20,}\b/ },
  { label: '硬编码证书口令赋值', re: /(?:CSC_KEY_PASSWORD|pfxPassword)\s*[:=]\s*['"][^'"\s]+['"]/ },
]

function listTrackedDocs() {
  // -z 输出 NUL 分隔的原始路径，避免中文/空格被 git 转义加引号
  const out = execFileSync('git', ['ls-files', '-z', '--', 'docs'], {
    cwd: projectRoot,
    encoding: 'utf8',
  })
  return out.split('\0').filter(Boolean)
}

function isAllowedDoc(file) {
  return ALLOWED_DOC_PATTERNS.some((re) => re.test(file))
}

function scanFile(file) {
  const full = path.join(projectRoot, file)
  if (!fs.existsSync(full)) return []
  // 二进制图片不做文本特征扫描
  if (/\.(?:png|jpe?g|webp|gif|ico|bmp)$/i.test(file)) return []
  const text = fs.readFileSync(full, 'utf8')
  const hits = []
  for (const { label, re } of SENSITIVE_PATTERNS) {
    const lines = text.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      if (re.test(lines[i])) {
        // 不回显命中行内容，避免在 CI 日志里二次泄露
        hits.push(`${file}:${i + 1} 命中「${label}」`)
      }
    }
  }
  return hits
}

function main() {
  console.log('=== 公开文档与凭据泄漏门禁 ===')
  const trackedDocs = listTrackedDocs()
  const disallowed = trackedDocs.filter((f) => !isAllowedDoc(f))

  for (const f of trackedDocs) {
    console.log(`  ${isAllowedDoc(f) ? '✓' : '✗'} ${f}`)
  }

  if (disallowed.length > 0) {
    console.error('\nERROR: 以下内部文档不应被公开仓库跟踪（请移至 .workbuddy/private-docs/ 或私有仓库）：')
    for (const f of disallowed) console.error(`  - ${f}`)
    console.error('允许范围：docs/README.md、docs/architecture.md、docs/developer/**.md、docs/user/**.md、docs/user/public/**、docs/.vitepress/config.*、docs/.vitepress/theme/**')
    process.exit(1)
  }

  const scanTargets = [...new Set([...ROOT_PUBLIC_FILES, ...trackedDocs])]
  const hits = []
  for (const f of scanTargets) hits.push(...scanFile(f))
  if (hits.length > 0) {
    console.error('\nERROR: 公开文档中发现敏感特征（本机路径/凭据）：')
    for (const h of hits) console.error(`  - ${h}`)
    process.exit(1)
  }

  console.log(`\n✓ docs/ 跟踪文件 ${trackedDocs.length} 个，均在允许范围`)
  console.log(`✓ 已扫描 ${scanTargets.length} 个公开文件（${scanTargets.join(', ')}），未发现本机路径/凭据特征`)
  console.log('  （docs/.vitepress/dist 等构建产物不在允许范围）')
}

main()
