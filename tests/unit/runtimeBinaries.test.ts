/**
 * E3 / F4：运行时二进制解析与暂存（仅 mpv）
 * - resolveMpvBinary 优先级与三平台文件名校验
 * - scripts/lib/runtime-binaries.cjs 的源文件发现与暂存结果
 *   （F4 起不再随包 ffmpeg：频谱支路复用 mpv 编码模式输出 PCM）
 */
import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createRequire } from 'module'
import { resolveMpvBinary } from '@main/mpv/MpvController'

interface RuntimeBinariesLib {
  mpvBinaryName: (platform: string) => string
  findMpvSources: (root: string, nodePlatform: string) => string[]
  findMpvAppBundle: (root: string, nodePlatform: string) => string | null
  stageRuntimeBinaries: (
    root: string,
    opts?: { platform?: string; runtimeDir?: string; skip?: boolean }
  ) => { runtimeDir: string; mpv: string[]; totalBytes: number; skipped?: boolean }
}

const requireCjs = createRequire(import.meta.url)
const lib = requireCjs('../../scripts/lib/runtime-binaries.cjs') as RuntimeBinariesLib

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'qy-runtime-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // 忽略清理失败
    }
  }
})

describe('二进制路径解析优先级', () => {
  it('mpv：显式参数优先于环境变量与探测路径', () => {
    expect(resolveMpvBinary('custom-mpv', { env: { MPV_BINARY: 'env-mpv' } })).toBe('custom-mpv')
  })

  it('mpv：环境变量其次', () => {
    const result = resolveMpvBinary(undefined, {
      env: { MPV_BINARY: 'env-mpv' },
      exists: () => true,
      cwd: '/x',
      platform: 'win32',
    })
    expect(result).toBe('env-mpv')
  })

  it('mpv：Windows 优先 tools/mpv/mpv.exe，其次 resources/mpv/mpv.exe', () => {
    const fromCwd = resolveMpvBinary(undefined, {
      env: {},
      platform: 'win32',
      cwd: 'C:/project',
      resourcesPath: 'C:/installed/resources',
      exists: (p) => p === join('C:/project', 'tools', 'mpv', 'mpv.exe'),
    })
    expect(fromCwd).toBe(join('C:/project', 'tools', 'mpv', 'mpv.exe'))

    const fromResources = resolveMpvBinary(undefined, {
      env: {},
      platform: 'win32',
      cwd: 'C:/project',
      resourcesPath: 'C:/installed/resources',
      exists: (p) => p === join('C:/installed/resources', 'mpv', 'mpv.exe'),
    })
    expect(fromResources).toBe(join('C:/installed/resources', 'mpv', 'mpv.exe'))
  })

  it('mpv：macOS / Linux 使用无扩展名的 mpv', () => {
    const macBinary = join('/Applications/App.app/Contents/Resources', 'mpv', 'mpv')
    const mac = resolveMpvBinary(undefined, {
      env: {},
      platform: 'darwin',
      cwd: '/project',
      resourcesPath: '/Applications/App.app/Contents/Resources',
      exists: (p) => p === macBinary,
    })
    expect(mac).toBe(macBinary)

    const linux = resolveMpvBinary(undefined, {
      env: {},
      platform: 'linux',
      cwd: '/opt/app',
      resourcesPath: '/opt/app/resources',
      exists: () => false,
    })
    expect(linux).toBe('mpv')
  })

  it('mpv：macOS 优先解析随包 mpv.app 内的可执行文件', () => {
    const bundleExe = join('/Applications/App.app/Contents/Resources', 'mpv', 'mpv.app', 'Contents', 'MacOS', 'mpv')
    const resolved = resolveMpvBinary(undefined, {
      env: {},
      platform: 'darwin',
      cwd: '/project',
      resourcesPath: '/Applications/App.app/Contents/Resources',
      exists: (p) => p === bundleExe,
    })
    expect(resolved).toBe(bundleExe)
  })
})

describe('scripts/lib/runtime-binaries.cjs 暂存逻辑', () => {
  it('平台文件名规则与运行时解析同源', () => {
    expect(lib.mpvBinaryName('win32')).toBe('mpv.exe')
    expect(lib.mpvBinaryName('darwin')).toBe('mpv')
    expect(lib.mpvBinaryName('linux')).toBe('mpv')
  })

  it('Windows 发现 mpv.exe，缺失 dll 时仍可打包', () => {
    const root = makeTempDir()
    mkdirSync(join(root, 'tools', 'mpv'), { recursive: true })
    writeFileSync(join(root, 'tools', 'mpv', 'mpv.exe'), 'fake-mpv')
    const sources = lib.findMpvSources(root, 'win32')
    expect(sources).toEqual([join(root, 'tools', 'mpv', 'mpv.exe')])
  })

  it('非 Windows 找不到对应平台二进制时返回空列表', () => {
    const root = makeTempDir()
    mkdirSync(join(root, 'tools', 'mpv'), { recursive: true })
    writeFileSync(join(root, 'tools', 'mpv', 'mpv.exe'), 'only-win')
    expect(lib.findMpvSources(root, 'darwin')).toEqual([])
    expect(lib.findMpvSources(root, 'linux')).toEqual([])
  })

  it('macOS mpv.app 整包暂存（含 Frameworks），不拆散动态库', () => {
    const root = makeTempDir()
    const appDir = join(root, 'tools', 'mpv', 'mpv.app', 'Contents')
    mkdirSync(join(appDir, 'MacOS'), { recursive: true })
    mkdirSync(join(appDir, 'Frameworks'), { recursive: true })
    writeFileSync(join(appDir, 'MacOS', 'mpv'), Buffer.alloc(2048, 1))
    writeFileSync(join(appDir, 'Frameworks', 'libmpv.dylib'), Buffer.alloc(4096, 2))

    expect(lib.findMpvAppBundle(root, 'darwin')).toBe(join(root, 'tools', 'mpv', 'mpv.app'))
    const result = lib.stageRuntimeBinaries(root, { platform: 'mac' })
    expect(existsSync(join(result.runtimeDir, 'mpv', 'mpv.app', 'Contents', 'MacOS', 'mpv'))).toBe(true)
    expect(existsSync(join(result.runtimeDir, 'mpv', 'mpv.app', 'Contents', 'Frameworks', 'libmpv.dylib'))).toBe(true)
    expect(result.totalBytes).toBe(2048 + 4096)
    expect(result.mpv[0]).toContain('mpv.app')
  })

  it('stageRuntimeBinaries 只暂存 mpv（F4 起不再随包 ffmpeg）', () => {
    const root = makeTempDir()
    mkdirSync(join(root, 'tools', 'mpv'), { recursive: true })
    writeFileSync(join(root, 'tools', 'mpv', 'mpv.exe'), Buffer.alloc(2048, 1))
    writeFileSync(join(root, 'tools', 'mpv', 'd3dcompiler_43.dll'), Buffer.alloc(512, 2))

    const result = lib.stageRuntimeBinaries(root, { platform: 'win' })
    expect(existsSync(join(result.runtimeDir, 'mpv', 'mpv.exe'))).toBe(true)
    expect(existsSync(join(result.runtimeDir, 'mpv', 'd3dcompiler_43.dll'))).toBe(true)
    expect(readdirSync(join(result.runtimeDir, 'mpv')).sort()).toEqual(['d3dcompiler_43.dll', 'mpv.exe'])
    expect(result.totalBytes).toBe(2048 + 512)
    expect(result.mpv.length).toBe(2)
    // 不再暂存 ffmpeg 目录（extraResources 也已移除该映射）
    expect(existsSync(join(result.runtimeDir, 'ffmpeg'))).toBe(false)
  })

  it('CI 结构验证模式（skip）不落盘任何二进制', () => {
    const root = makeTempDir()
    const result = lib.stageRuntimeBinaries(root, { platform: 'win', skip: true })
    expect(result.skipped).toBe(true)
    expect(result.totalBytes).toBe(0)
    expect(existsSync(join(result.runtimeDir, 'mpv'))).toBe(false)
  })

  it('缺少必要二进制时抛出带处置指令的错误', () => {
    const root = makeTempDir()
    expect(() => lib.stageRuntimeBinaries(root, { platform: 'win' })).toThrow(/tools\/mpv/)
    expect(() => lib.stageRuntimeBinaries(root, { platform: 'mac' })).toThrow(/mpv/)
    expect(() => lib.stageRuntimeBinaries(root, { platform: 'bsd' })).toThrow(/不支持的打包平台/)
  })
})
