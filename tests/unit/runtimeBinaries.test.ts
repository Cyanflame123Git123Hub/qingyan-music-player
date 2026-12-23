/**
 * E3：运行时二进制解析与暂存（mpv / ffmpeg）
 * - resolveMpvBinary / resolveFfmpegBinary 优先级与三平台文件名校验
 * - scripts/lib/runtime-binaries.cjs 的源文件发现与暂存结果
 */
import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createRequire } from 'module'
import { resolveMpvBinary } from '@main/mpv/MpvController'
import { resolveFfmpegBinary } from '@main/mpv/SpectrumBridge'

interface RuntimeBinariesLib {
  mpvBinaryName: (platform: string) => string
  ffmpegBinaryName: (platform: string) => string
  findMpvSources: (root: string, nodePlatform: string) => string[]
  findMpvAppBundle: (root: string, nodePlatform: string) => string | null
  findFfmpegSource: (root: string, nodePlatform: string, arch: string) => string | null
  stageRuntimeBinaries: (
    root: string,
    opts?: { platform?: string; arch?: string; runtimeDir?: string }
  ) => { runtimeDir: string; mpv: string[]; ffmpeg: string[]; totalBytes: number }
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

  it('ffmpeg：显式与环境变量优先，缺失时回落到 PATH', () => {
    expect(resolveFfmpegBinary('custom-ffmpeg', { env: { FFMPEG_BINARY: 'env-ffmpeg' } })).toBe('custom-ffmpeg')
    expect(resolveFfmpegBinary(undefined, { env: { FFMPEG_BINARY: 'env-ffmpeg' } })).toBe('env-ffmpeg')
    expect(resolveFfmpegBinary(undefined, { env: {}, exists: () => false })).toBe('ffmpeg')
  })

  it('ffmpeg：查项目 tools/ffmpeg 与随包 resources/ffmpeg（含平台文件名）', () => {
    const winResource = resolveFfmpegBinary(undefined, {
      env: {},
      platform: 'win32',
      cwd: 'C:/project',
      resourcesPath: 'C:/app/resources',
      exists: (p) => p === join('C:/app/resources', 'ffmpeg', 'ffmpeg.exe'),
    })
    expect(winResource).toBe(join('C:/app/resources', 'ffmpeg', 'ffmpeg.exe'))

    const linuxTools = resolveFfmpegBinary(undefined, {
      env: {},
      platform: 'linux',
      cwd: '/project',
      resourcesPath: '/app/resources',
      exists: (p) => p === join('/project', 'tools', 'ffmpeg', 'ffmpeg'),
    })
    expect(linuxTools).toBe(join('/project', 'tools', 'ffmpeg', 'ffmpeg'))
  })
})

describe('scripts/lib/runtime-binaries.cjs 暂存逻辑', () => {
  it('平台文件名规则与运行时解析同源', () => {
    expect(lib.mpvBinaryName('win32')).toBe('mpv.exe')
    expect(lib.mpvBinaryName('darwin')).toBe('mpv')
    expect(lib.mpvBinaryName('linux')).toBe('mpv')
    expect(lib.ffmpegBinaryName('win32')).toBe('ffmpeg.exe')
    expect(lib.ffmpegBinaryName('darwin')).toBe('ffmpeg')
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

  it('findFfmpegSource 兼容 npm 提升布局与 pnpm .pnpm 布局', () => {
    const root = makeTempDir()
    // npm 提升布局
    const top = join(root, 'node_modules', '@ffmpeg-installer', 'win32-x64')
    mkdirSync(top, { recursive: true })
    writeFileSync(join(top, 'ffmpeg.exe'), 'ff')
    expect(lib.findFfmpegSource(root, 'win32', 'x64')).toBe(join(top, 'ffmpeg.exe'))

    // pnpm 布局
    const root2 = makeTempDir()
    const pnpmPkg = join(
      root2, 'node_modules', '.pnpm', '@ffmpeg-installer+darwin-arm64@4.1.5',
      'node_modules', '@ffmpeg-installer', 'darwin-arm64'
    )
    mkdirSync(pnpmPkg, { recursive: true })
    writeFileSync(join(pnpmPkg, 'ffmpeg'), 'ff')
    expect(lib.findFfmpegSource(root2, 'darwin', 'arm64')).toBe(join(pnpmPkg, 'ffmpeg'))
    expect(lib.findFfmpegSource(root2, 'linux', 'x64')).toBeNull()
  })

  it('未显式指定 arch 时跟随宿主架构（保证 mac arm64 CI 取 darwin-arm64）', () => {
    const root = makeTempDir()
    mkdirSync(join(root, 'tools', 'mpv'), { recursive: true })
    writeFileSync(join(root, 'tools', 'mpv', 'mpv'), Buffer.alloc(2048, 1))
    const pkgDir = join(root, 'node_modules', '@ffmpeg-installer', `darwin-${process.arch}`)
    mkdirSync(pkgDir, { recursive: true })
    writeFileSync(join(pkgDir, 'ffmpeg'), Buffer.alloc(1024, 3))
    const result = lib.stageRuntimeBinaries(root, { platform: 'mac' })
    expect(existsSync(join(result.runtimeDir, 'mpv', 'mpv'))).toBe(true)
    expect(existsSync(join(result.runtimeDir, 'ffmpeg', 'ffmpeg'))).toBe(true)
  })

  it('macOS mpv.app 整包暂存（含 Frameworks），不拆散动态库', () => {
    const root = makeTempDir()
    const appDir = join(root, 'tools', 'mpv', 'mpv.app', 'Contents')
    mkdirSync(join(appDir, 'MacOS'), { recursive: true })
    mkdirSync(join(appDir, 'Frameworks'), { recursive: true })
    writeFileSync(join(appDir, 'MacOS', 'mpv'), Buffer.alloc(2048, 1))
    writeFileSync(join(appDir, 'Frameworks', 'libmpv.dylib'), Buffer.alloc(4096, 2))
    const pkgDir = join(root, 'node_modules', '@ffmpeg-installer', 'darwin-arm64')
    mkdirSync(pkgDir, { recursive: true })
    writeFileSync(join(pkgDir, 'ffmpeg'), Buffer.alloc(1024, 3))

    expect(lib.findMpvAppBundle(root, 'darwin')).toBe(join(root, 'tools', 'mpv', 'mpv.app'))
    const result = lib.stageRuntimeBinaries(root, { platform: 'mac', arch: 'arm64' })
    expect(existsSync(join(result.runtimeDir, 'mpv', 'mpv.app', 'Contents', 'MacOS', 'mpv'))).toBe(true)
    expect(existsSync(join(result.runtimeDir, 'mpv', 'mpv.app', 'Contents', 'Frameworks', 'libmpv.dylib'))).toBe(true)
    expect(result.totalBytes).toBe(2048 + 4096 + 1024)
    expect(result.mpv[0]).toContain('mpv.app')
  })

  it('stageRuntimeBinaries 复制 mpv 与 ffmpeg 并统计体积', () => {
    const root = makeTempDir()
    mkdirSync(join(root, 'tools', 'mpv'), { recursive: true })
    writeFileSync(join(root, 'tools', 'mpv', 'mpv.exe'), Buffer.alloc(2048, 1))
    writeFileSync(join(root, 'tools', 'mpv', 'd3dcompiler_43.dll'), Buffer.alloc(512, 2))
    const ffmpegDir = join(root, 'node_modules', '@ffmpeg-installer', 'win32-x64')
    mkdirSync(ffmpegDir, { recursive: true })
    writeFileSync(join(ffmpegDir, 'ffmpeg.exe'), Buffer.alloc(1024, 3))

    const result = lib.stageRuntimeBinaries(root, { platform: 'win', arch: 'x64' })
    expect(existsSync(join(result.runtimeDir, 'mpv', 'mpv.exe'))).toBe(true)
    expect(existsSync(join(result.runtimeDir, 'mpv', 'd3dcompiler_43.dll'))).toBe(true)
    expect(existsSync(join(result.runtimeDir, 'ffmpeg', 'ffmpeg.exe'))).toBe(true)
    expect(readdirSync(join(result.runtimeDir, 'mpv')).sort()).toEqual(['d3dcompiler_43.dll', 'mpv.exe'])
    expect(result.totalBytes).toBe(2048 + 512 + 1024)
    expect(result.mpv.length).toBe(2)
    expect(result.ffmpeg.length).toBe(1)
  })

  it('缺少必要二进制时抛出带处置指令的错误', () => {
    const root = makeTempDir()
    mkdirSync(join(root, 'tools', 'mpv'), { recursive: true })
    writeFileSync(join(root, 'tools', 'mpv', 'mpv.exe'), 'mpv')
    expect(() => lib.stageRuntimeBinaries(root, { platform: 'win', arch: 'x64' })).toThrow(/ffmpeg-installer/)

    const root2 = makeTempDir()
    expect(() => lib.stageRuntimeBinaries(root2, { platform: 'mac', arch: 'arm64' })).toThrow(/mpv/)
    expect(() => lib.stageRuntimeBinaries(root2, { platform: 'bsd', arch: 'x64' })).toThrow(/不支持的打包平台/)
  })
})
