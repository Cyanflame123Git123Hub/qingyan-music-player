/**
 * verify-version.cjs - 版本一致性校验
 *
 * 校验「单一真源」是否贯穿构建链：
 * 1. package.json version 必须是可解析的 X.Y.Z[-prerelease]
 * 2. 若 dist/electron/index.cjs 存在（已构建），其内嵌版本须与 package.json 一致
 *    （vite.config 的 define 把 __APP_VERSION__ 编译期替换进主进程 bundle，
 *     构建后版本漂移 = 产物过期，需重新 vite build）
 * 3. 若 build-时间戳 等目录存在 electron-builder 产物的 app-update.yml，其 appId/name 须与 package.json 一致
 *
 * 退出码：0 = 一致 / 1 = 漂移或不合法。可用于 CI gate 与构建脚本前置检查。
 */

const fs = require('fs')
const path = require('path')
const { isVersionString, parseVersion } = require('./lib/version.cjs')

const root = path.resolve(__dirname, '..')

function readPkg() {
  return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
}

/**
 * 在构建产物中查找内嵌的版本字面量。
 * vite define 把 __APP_VERSION__ 编译期替换为 JSON.stringify(pkgVersion)，
 * 因此 dist 里会出现 "2.0.0-alpha" 这样的字符串常量。匹配带引号的 X.Y.Z[-pre] 字面量。
 */
function findEmbeddedVersions(file) {
  if (!fs.existsSync(file)) return []
  const content = fs.readFileSync(file, 'utf8')
  const re = /["'](\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)["']/g
  const seen = new Set()
  let m
  while ((m = re.exec(content)) !== null) seen.add(m[1])
  return [...seen]
}

function main() {
  const { version, name, build } = readPkg()
  console.log(`🔎 verify:version — package.json version = ${version}`)

  if (!isVersionString(version)) {
    console.error(`✗ 版本不合法：${version}（期望 X.Y.Z[-prerelease]）`)
    process.exit(1)
  }
  parseVersion(version) // 再解析一次确保数值段合法

  // 2. dist 主进程产物内嵌版本（若已构建）
  const mainEntry = path.join(root, 'dist', 'electron', 'index.cjs')
  if (fs.existsSync(mainEntry)) {
    const embedded = findEmbeddedVersions(mainEntry)
    if (embedded.includes(version)) {
      console.log(`   ✓ dist 内嵌版本包含 ${version}（与 package.json 一致）`)
    } else {
      console.error(
        `✗ 版本漂移：package.json=${version}，但 dist 内嵌版本字面量为 [${embedded.join(', ') || '（未找到）'}]`
      )
      console.error('  产物已过期：请重新 vite build 使构建内嵌版本与 package.json 对齐')
      process.exit(1)
    }
  } else {
    console.log('   · dist 未构建（跳过 embedded 校验）')
  }

  // 3. electron-builder 产物的 app-update.yml（若存在任一 build*/ 目录）
  const buildDirs = fs
    .readdirSync(root)
    .filter((d) => /^build(-.+)?$/.test(d) && fs.statSync(path.join(root, d)).isDirectory())
  let checked = 0
  for (const dir of buildDirs) {
    for (const sub of fs.readdirSync(path.join(root, dir))) {
      const ymlPath = path.join(root, dir, sub, 'app-update.yml')
      if (fs.existsSync(ymlPath)) {
        const yml = fs.readFileSync(ymlPath, 'utf8')
        if (yml.includes(name) || yml.includes(build.appId || '')) {
          checked++
        } else {
          console.error(`✗ ${path.join(dir, sub, 'app-update.yml')} 缺少 appId/name (${name})`)
          process.exit(1)
        }
      }
    }
  }
  if (checked > 0) console.log(`   ✓ ${checked} 个 electron-builder 产物含正确的 appId/name`)

  console.log(`\n✅ verify:version 通过：版本单一真源一致（${version}）`)
}

try {
  main()
} catch (e) {
  console.error(`✗ verify:version 失败：${e.message}`)
  process.exit(1)
}
