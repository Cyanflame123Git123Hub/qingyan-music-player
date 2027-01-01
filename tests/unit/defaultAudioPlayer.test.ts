/**
 * 设为默认音频播放器与格式清单守护
 *
 * - 格式来源唯一：设置页格式清单从 AUDIO_EXTS 派生，与安装期文件关联一致
 * - 运行时不静默改默认程序：仅 Windows 打开系统「默认应用」设置由用户确认
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AUDIO_EXTS } from '../../src/shared/audio-formats'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')

describe('设为默认音频播放器', () => {
  it('音频格式单一真源为 25 种，且设置页清单直接派生', () => {
    expect(AUDIO_EXTS).toHaveLength(25)
    // 第二批扩容格式确实在单一真源中（设置页、扫描、关联表全部由此派生）
    for (const ext of ['.m4b', '.aif', '.aifc', '.oga', '.wv', '.tak', '.tta', '.mpc', '.caf', '.ac3', '.dts']) {
      expect(AUDIO_EXTS).toContain(ext)
    }
    const settings = read('src/renderer/components/views/SettingsView.tsx')
    expect(settings).toContain("import { AUDIO_EXTS } from '../../../shared/audio-formats'")
    expect(settings).toContain("AUDIO_EXTS.map((ext) => ext.slice(1).toUpperCase()).join(' / ')")
    expect(settings).toContain('支持播放格式：{SUPPORTED_AUDIO_LABEL}')
  })

  it('设置页提供默认播放器入口，明确不静默修改默认程序', () => {
    const settings = read('src/renderer/components/views/SettingsView.tsx')
    expect(settings).toContain('设为默认音频播放器')
    expect(settings).toContain('打开系统默认应用设置')
    expect(settings).toContain('应用不会静默修改默认程序')
    expect(settings).toContain('window.electronAPI?.openDefaultApps?.()')
  })

  it('主进程仅 Windows 打开固定系统设置 URI，不接受渲染层传参', () => {
    const ipc = read('src/main/ipc.ts')
    expect(ipc).toContain("ipcMain.handle('shell:open-default-apps', () => {")
    expect(ipc).toContain("if (process.platform !== 'win32') return false")
    expect(ipc).toContain("shell.openExternal('ms-settings:defaultapps')")
  })

  it('preload 与渲染层类型暴露 openDefaultApps', () => {
    expect(read('src/preload/index.ts')).toContain("ipcRenderer.invoke('shell:open-default-apps')")
    expect(read('src/renderer/types/api.ts')).toContain('openDefaultApps?: () => Promise<boolean>')
  })
})

describe('品牌层与系统层命名分离', () => {
  it('系统层标识固定为 MusicPlayer，安装脚本与构建配置统一', () => {
    const pkg = JSON.parse(read('package.json')) as {
      build: {
        productName: string
        artifactName: string
        win: { executableName: string }
        nsis: { include: string }
      }
    }
    expect(pkg.build.productName).toBe('MusicPlayer')
    expect(pkg.build.win.executableName).toBe('MusicPlayer')
    expect(pkg.build.artifactName).toContain('MusicPlayer')
    expect(pkg.build.nsis.include).toBe('assets/build/installer.nsh')

    const nsh = read('assets/build/installer.nsh')
    expect(nsh).toContain('InstallDir "$PROGRAMFILES64')
    expect(nsh).toContain('"ApplicationName" "MusicPlayer"')
    expect(nsh).toContain('MusicPlayer.exe,0')
    expect(nsh).toContain('系统层标识恒为 MusicPlayer')
  })

  it('--app-name 仅注入品牌层 QY_APP_NAME，不覆盖系统层 productName', () => {
    const build = read('scripts/build-electron.cjs')
    expect(build).toContain('process.env.QY_APP_NAME = customName')
    expect(build).not.toContain('--config.productName=')
    expect(read('vite.config.ts')).toContain('__BUILD_APP_NAME__: JSON.stringify(buildAppName)')
    expect(read('src/main/branding.ts')).toContain("const FALLBACK_APP_NAME = '青焰音乐日记'")
  })

  it('用户可见文案明确区分系统层标识与可自定义的品牌名', () => {
    expect(read('src/renderer/components/views/SettingsView.tsx')).toContain('系统层标识，固定不随品牌名变化')
    expect(read('src/renderer/components/views/HelpView.tsx')).toContain('系统层标识，与可自定义的品牌名分离')
    expect(read('src/renderer/components/views/ThemeView.tsx')).toContain('品牌与系统层分离')
    expect(read('docs/user/guide/personalization.md')).toContain('品牌与系统层分离')
  })

  it('安装向导侧栏位图为隔离构建产物，自定义品牌名不污染 assets/build', () => {
    const pkg = JSON.parse(read('package.json')) as {
      build: { nsis: { installerSidebar: string; uninstallerSidebar: string } }
    }
    expect(pkg.build.nsis.installerSidebar).toBe('.build-sidebar/installerSidebar.bmp')
    expect(pkg.build.nsis.uninstallerSidebar).toBe('.build-sidebar/uninstallerSidebar.bmp')
    expect(read('scripts/generate-installer-sidebar.cjs')).toContain("path.join(__dirname, '../.build-sidebar')")
    const ignore = read('.gitignore')
    expect(ignore).toContain('/.build-sidebar/')
    expect(ignore).toContain('/assets/build/installerSidebar.bmp')
    expect(ignore).toContain('/assets/build/uninstallerSidebar.bmp')
  })
})
