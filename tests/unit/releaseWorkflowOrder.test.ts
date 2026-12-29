/**
 * 发布工作流三端构建顺序守护：严格按 Windows → Linux → macOS 串行执行。
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'

const releaseYml = readFileSync(
  resolve(process.cwd(), '.github/workflows/release.yml'),
  'utf-8',
)
const platformYml = readFileSync(
  resolve(process.cwd(), '.github/workflows/release-build-platform.yml'),
  'utf-8',
)

describe('release workflow 三端构建顺序', () => {
  it('按 Windows → Linux → macOS 顺序定义并逐个串行依赖', () => {
    // 不再使用并行矩阵构建，改为三个带 needs 链的复用工作流作业
    expect(releaseYml).not.toContain('matrix:')
    const winIdx = releaseYml.indexOf('  build-win:')
    const linuxIdx = releaseYml.indexOf('  build-linux:')
    const macIdx = releaseYml.indexOf('  build-mac:')
    const publishIdx = releaseYml.indexOf('  publish:')
    expect(winIdx).toBeGreaterThan(-1)
    expect(linuxIdx).toBeGreaterThan(winIdx)
    expect(macIdx).toBeGreaterThan(linuxIdx)
    expect(publishIdx).toBeGreaterThan(macIdx)

    expect(releaseYml).toMatch(/build-win:[\s\S]*?needs: verify-version/)
    expect(releaseYml).toMatch(/build-linux:[\s\S]*?needs: \[verify-version, build-win\]/)
    expect(releaseYml).toMatch(/build-mac:[\s\S]*?needs: \[verify-version, build-linux\]/)
    expect(releaseYml).toMatch(/publish:[\s\S]*?needs: \[verify-version, build-win, build-linux, build-mac\]/)
  })

  it('复用工作流按输入选择对应平台与 runner 并上传同名 artifact', () => {
    expect(platformYml).toContain('workflow_call:')
    expect(platformYml).toContain('runs-on: ${{ inputs.os }}')
    expect(platformYml).toContain("if: inputs.target == 'win'")
    expect(platformYml).toContain("if: inputs.target == 'linux'")
    expect(platformYml).toContain("if: inputs.target == 'mac'")
    expect(platformYml).toContain('pnpm build:${{ inputs.target }} -- --arch=${{ inputs.arch }}')
    expect(platformYml).toContain('name: installer-${{ inputs.target }}')
  })
})
