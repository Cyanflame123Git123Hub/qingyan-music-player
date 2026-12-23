/**
 * A3（AUD-018）构建目标解析回归
 * - --target=mac|linux 必须真正切平台（原缺陷：--platform 缺省 win 且优先于 --target，仍走 --win）
 * - 显式 --platform 优先；非法/空平台立即失败；非 win 平台拒绝 Windows 专属输出形态
 */
import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'

interface BuildPlanOk {
  ok: true
  buildPlatform: 'win' | 'mac' | 'linux'
  arch?: string
  rawTarget: string
  buildTarget: string
  outputForm: string
  builderArgs: string
}

interface BuildTargetLib {
  resolveBuildTarget: (argv?: string[]) => BuildPlanOk | { ok: false; error: string }
  electronDistZipName: (electronVersion: string, platform: string, arch?: string) => string
}

const requireCjs = createRequire(import.meta.url)
const { resolveBuildTarget, electronDistZipName } = requireCjs('../../scripts/lib/build-target.cjs') as BuildTargetLib

describe('scripts/lib/build-target.cjs 构建目标解析（A3/AUD-018）', () => {
  it('未指定平台时缺省 win / nsis', () => {
    expect(resolveBuildTarget([])).toMatchObject({
      ok: true,
      buildPlatform: 'win',
      rawTarget: 'nsis',
      buildTarget: 'nsis',
      outputForm: 'nsis',
      builderArgs: '--win',
    })
  })

  it('--target=mac 真正切到 mac（回归：曾仍走 --win）', () => {
    expect(resolveBuildTarget(['--target=mac'])).toMatchObject({
      ok: true,
      buildPlatform: 'mac',
      outputForm: 'nsis',
      builderArgs: '--mac --config.mac.target=dmg',
    })
  })

  it('--target=linux 真正切到 linux（回归）', () => {
    expect(resolveBuildTarget(['--target=linux'])).toMatchObject({
      ok: true,
      buildPlatform: 'linux',
      builderArgs: '--linux --config.linux.target=AppImage',
    })
  })

  it('显式 --platform 优先于 --target 平台语义', () => {
    expect(resolveBuildTarget(['--target=mac', '--platform=linux'])).toMatchObject({
      ok: true,
      buildPlatform: 'linux',
      builderArgs: '--linux --config.linux.target=AppImage',
    })
  })

  it('Windows 输出形态保留：--target=portable / dir 对应 win', () => {
    expect(resolveBuildTarget(['--target=portable'])).toMatchObject({
      ok: true,
      buildPlatform: 'win',
      outputForm: 'portable',
      builderArgs: '--win --config.win.target=portable',
    })
    const dir = resolveBuildTarget(['--platform=win', '--target=dir'])
    expect(dir).toMatchObject({ ok: true, buildPlatform: 'win', outputForm: 'dir', builderArgs: '--win --dir' })
  })

  it('非 win 平台拒绝 portable / dir', () => {
    for (const argv of [
      ['--platform=mac', '--target=portable'],
      ['--platform=linux', '--target=dir'],
    ]) {
      const plan = resolveBuildTarget(argv)
      expect(plan.ok).toBe(false)
      if (!plan.ok) expect(plan.error).toContain('仅支持 Windows')
    }
  })

  it('非法或空 --platform 立即失败', () => {
    for (const argv of [['--platform=freebsd'], ['--platform=']]) {
      const plan = resolveBuildTarget(argv)
      expect(plan.ok).toBe(false)
      if (!plan.ok) expect(plan.error).toContain('非法构建平台')
    }
  })

  it('--arch 透传 builder 架构旗标并进入构建计划', () => {
    expect(resolveBuildTarget(['--target=mac', '--arch=arm64'])).toMatchObject({
      ok: true,
      buildPlatform: 'mac',
      arch: 'arm64',
      builderArgs: '--mac --arm64 --config.mac.target=dmg',
    })
    expect(resolveBuildTarget(['--target=linux', '--arch=x64'])).toMatchObject({
      ok: true,
      buildPlatform: 'linux',
      arch: 'x64',
      builderArgs: '--linux --x64 --config.linux.target=AppImage',
    })
    const noArch = resolveBuildTarget(['--target=mac'])
    expect(noArch.ok && noArch.arch).toBeUndefined()
  })

  it('非法或空 --arch 立即失败', () => {
    for (const argv of [['--arch=ia32'], ['--arch=']]) {
      const plan = resolveBuildTarget(argv)
      expect(plan.ok).toBe(false)
      if (!plan.ok) expect(plan.error).toContain('非法构建架构')
    }
  })

  it('离线 Electron zip 名按平台与架构映射', () => {
    expect(electronDistZipName('44.13.3', 'win')).toBe('electron-v44.13.3-win32-x64.zip')
    expect(electronDistZipName('44.13.3', 'mac')).toBe('electron-v44.13.3-darwin-x64.zip')
    expect(electronDistZipName('44.13.3', 'mac', 'arm64')).toBe('electron-v44.13.3-darwin-arm64.zip')
    expect(electronDistZipName('44.13.3', 'linux')).toBe('electron-v44.13.3-linux-x64.zip')
  })
})
