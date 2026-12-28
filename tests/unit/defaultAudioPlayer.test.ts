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
  it('音频格式单一真源为 14 种，且设置页清单直接派生', () => {
    expect(AUDIO_EXTS).toHaveLength(14)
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
