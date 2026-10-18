/**
 * Electron E2E 全局前置：产出可运行的主进程 / preload / 渲染层产物
 *
 * E2E 直接以 file:// 加载 dist 产物（与生产加载方式一致，见 fixtures/electronApp.ts），
 * 因此必须先产出「最新且可被 Electron 加载」的构建，避免用例跑在过期或不可加载的产物上。
 * 本地快速迭代时可用 E2E_SKIP_BUILD=1 跳过 vite build，复用已有 dist（转换仍会执行，且是幂等的）。
 *
 * 注意：vite build 输出的 dist/electron/*.cjs 实际是 ESM 语法（lib 模式默认 formats=['es']），
 * Electron 以 CommonJS 加载会直接 SyntaxError，表现为 electron.launch() 静默超时，
 * 故这里必须调用与打包脚本共用的 ESM→CJS 转换（scripts/lib/esm-to-cjs.cjs）。
 */
import { execSync } from 'child_process'
import { existsSync, readFileSync } from 'fs'
import { createRequire } from 'module'
import { dirname, join, resolve } from 'path'
import { fileURLToPath } from 'url'

/** 仓库根目录（tests/e2e/electron → 上溯三层） */
const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

const nodeRequire = createRequire(import.meta.url)

export default function globalSetup(): void {
  if (process.env.E2E_SKIP_BUILD !== '1') {
    execSync('pnpm exec vite build', { cwd: PROJECT_ROOT, stdio: 'inherit' })
  }

  // tests/e2e/electron → 上溯三层到仓库根
  const { convertEsmToCjs } = nodeRequire('../../../scripts/lib/esm-to-cjs.cjs') as {
    convertEsmToCjs: () => boolean
  }
  console.log('\n🔄 Converting ESM → CJS...')
  convertEsmToCjs()

  // 产物自检：缺失或仍为 ESM 语法都直接在此失败，早于用例启动，避免 N 个用例集体超时
  const mainEntry = join(PROJECT_ROOT, 'dist', 'electron', 'index.cjs')
  if (!existsSync(mainEntry)) {
    throw new Error(`Electron 主进程产物缺失：${mainEntry}（请先执行 pnpm exec vite build）`)
  }
  if (/^\s*import\s/m.test(readFileSync(mainEntry, 'utf-8'))) {
    throw new Error(`主进程产物仍为 ESM 语法，ESM→CJS 转换未生效：${mainEntry}`)
  }
}
