/**
 * ESM → CJS 转换（Electron 主进程 / preload 构建产物）
 *
 * 背景：vite build 的 electron entry 实际以 ESM 形式写入 dist/electron/*.cjs
 * （lib 模式默认 formats=['es']，覆盖了 vite.config.ts 里的 rollupOptions.output.format），
 * 而 Electron 以 CommonJS 加载主进程与 preload，直接加载会报
 * `SyntaxError: Cannot use import statement outside a module`。
 *
 * 因此「打包前」（scripts/build-electron.cjs）与「E2E 启动前」
 * （tests/e2e/electron/global-setup.ts）都必须先完成这一步转换，
 * 转换逻辑集中在此处，避免两处各写一份导致行为漂移。
 */
const fs = require('fs')
const path = require('path')

/** 项目根目录（scripts/lib → 上溯两级） */
const projectRoot = path.resolve(__dirname, '..', '..')

/**
 * 解析 esbuild。
 *
 * pnpm 隔离安装下 esbuild 不在根 node_modules，实际落在
 * node_modules/.pnpm/esbuild@<版本>/node_modules/esbuild，按其主入口加载。
 */
function resolveEsbuild() {
  try {
    return require('esbuild')
  } catch {
    const pnpmDir = path.join(projectRoot, 'node_modules', '.pnpm')
    if (!fs.existsSync(pnpmDir)) return null
    // 按版本号倒序取最新（0.28.2 优先于 0.21.5）
    const esbuildDirs = fs
      .readdirSync(pnpmDir)
      .filter((d) => d.startsWith('esbuild@'))
      .sort()
      .reverse()
    for (const d of esbuildDirs) {
      const esbuildDir = path.join(pnpmDir, d, 'node_modules', 'esbuild')
      if (fs.existsSync(esbuildDir)) return require(path.join(esbuildDir, 'lib', 'main.js'))
    }
    return null
  }
}

/**
 * 把 dist/electron/{index,preload}.cjs 从 ESM 转为真正的 CJS。
 *
 * 关键点：esbuild 不能直接 outfile 覆盖原 ESM 源文件——in-place 覆盖时
 * 若 CJS 比 ESM 短，esbuild 会保留源文件末尾残留字节；若 CJS 比 ESM 长，
 * 写入偏移错位会让 ESM 源文件结尾的 `}` 等字节混入 CJS 文件首行，导致
 * 主进程 require 时 SyntaxError。因此先写到独立临时文件再覆盖原文件。
 *
 * @returns {boolean} 是否具备转换条件（esbuild 可用且产物目录存在）
 */
function convertEsmToCjs() {
  const esbuild = resolveEsbuild()
  const electronDir = path.join(projectRoot, 'dist', 'electron')
  if (!esbuild || !fs.existsSync(electronDir)) {
    console.log('  ⚠ esbuild not available, skipping ESM→CJS conversion')
    return false
  }

  for (const file of ['index.cjs', 'preload.cjs']) {
    const filePath = path.join(electronDir, file)
    if (!fs.existsSync(filePath)) continue
    const code = fs.readFileSync(filePath, 'utf8')
    // ESM 检测：文件中存在行首 import 语句（rollup CJS 输出不含 import 语句）
    const isEsm = /^\s*import\s/m.test(code)
    if (!isEsm) {
      console.log(`  ✓ ${file} 已是 CJS，跳过`)
      continue
    }
    const tmpPath = `${filePath}.tmp`
    const result = esbuild.buildSync({
      entryPoints: [filePath],
      bundle: true,
      format: 'cjs',
      platform: 'node',
      outfile: tmpPath,
      allowOverwrite: true,
      external: ['electron'],
      minify: false,
      target: 'esnext',
    })
    if (result.errors.length > 0) {
      console.error(`  ✗ esbuild error for ${file}:`, result.errors.map((e) => e.message).join('\n'))
      try {
        fs.unlinkSync(tmpPath)
      } catch {
        /* 清理失败可忽略 */
      }
    } else {
      // 先清空目标再写入，避免 Windows 下 clobber 时残留字节
      fs.writeFileSync(filePath, '')
      fs.copyFileSync(tmpPath, filePath)
      fs.unlinkSync(tmpPath)
      const converted = fs.readFileSync(filePath, 'utf8')
      const hasRequire = /require\(/.test(converted)
      const hasImport = /^import\s/m.test(converted)
      const firstLine = converted.split('\n')[0].slice(0, 60)
      console.log(
        `  ✓ ${file} → CJS (require: ${hasRequire}, import: ${hasImport}, size: ${Buffer.byteLength(converted)})`
      )
      console.log(`    首行: ${JSON.stringify(firstLine)}`)
    }
  }
  return true
}

module.exports = { convertEsmToCjs, projectRoot }
