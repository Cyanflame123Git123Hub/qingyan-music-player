/**
 * 发布工作流三端构建守护：三个独立 job 并行执行，各自独立 Runner 与超时，可单独重跑。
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

describe('release workflow 三端独立并行构建', () => {
  it('build-win / build-linux / build-mac 仅依赖 verify-version，互不等待', () => {
    // 不再使用并行矩阵壳与串行 needs 链，改为三个独立复用工作流作业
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
    expect(releaseYml).toMatch(/build-linux:[\s\S]*?needs: verify-version/)
    expect(releaseYml).toMatch(/build-mac:[\s\S]*?needs: verify-version/)
    // 构建 job 之间不得互相依赖（避免 macOS 等平台串行阻塞）
    expect(releaseYml).not.toContain('needs: [verify-version, build-win]')
    expect(releaseYml).not.toContain('needs: [verify-version, build-linux]')
    expect(releaseYml).toMatch(/publish:[\s\S]*?needs: \[verify-version, build-win, build-linux, build-mac\]/)
  })

  it('各平台配置独立超时，并复用单平台构建工作流', () => {
    expect(releaseYml).toMatch(/build-win:[\s\S]*?timeoutMinutes: 45/)
    expect(releaseYml).toMatch(/build-linux:[\s\S]*?timeoutMinutes: 45/)
    expect(releaseYml).toMatch(/build-mac:[\s\S]*?timeoutMinutes: 60/)

    expect(platformYml).toContain('workflow_call:')
    expect(platformYml).toContain('timeoutMinutes:')
    expect(platformYml).toContain('timeout-minutes: ${{ inputs.timeoutMinutes }}')
    expect(platformYml).toContain('runs-on: ${{ inputs.os }}')
    expect(platformYml).toContain("if: inputs.target == 'win'")
    expect(platformYml).toContain("if: inputs.target == 'linux'")
    expect(platformYml).toContain("if: inputs.target == 'mac'")
    expect(platformYml).toContain('pnpm build:${{ inputs.target }} -- --arch=${{ inputs.arch }}')
    expect(platformYml).toContain('name: installer-${{ inputs.target }}')
  })
})
