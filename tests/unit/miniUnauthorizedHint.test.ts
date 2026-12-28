/**
 * 迷你窗库外未授权文件回退提示守护（§10.2 顺序 2，静态解析，不依赖 DOM 运行时）
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'

function readSource(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf-8')
}

describe('迷你窗未授权文件可行动提示链路', () => {
  const ipc = readSource('src/main/ipc.ts')
  const preload = readSource('src/preload/index.ts')
  const api = readSource('src/renderer/types/api.ts')
  const mirror = readSource('src/renderer/utils/audioMirror.ts')
  const listeners = readSource('src/renderer/hooks/useAppEventListeners.ts')
  const mini = readSource('src/renderer/MiniPlayerApp.tsx')

  it('广播通道在主进程白名单、preload 与 API 类型中闭合', () => {
    expect(ipc).toContain("'audio-state:error'")
    expect(preload).toContain("ipcRenderer.on('audio-state:error'")
    expect(api).toContain('onAudioStateError:')
    expect(mirror).toContain("sendToMiniWindow('audio-state:error'")
  })

  it('主窗口监听 unauthorized 并同时提示主界面与迷你窗', () => {
    expect(listeners).toContain('onLoadFailed')
    expect(listeners).toContain("reason !== 'unauthorized'")
    expect(listeners).toContain('pushAudioError(hint)')
    expect(listeners).toContain('pushAudioMirrorError(reason)')
  })

  it('迷你窗保持展开显示提示，并提供「去添加目录」动作', () => {
    expect(mini).toContain('onAudioStateError')
    expect(mini).toContain("reason === 'unauthorized'")
    expect(mini).toContain('if (authHint || layoutMenuOpenRef.current || cardHoverRef.current) return')
    expect(mini).toContain('去添加目录')
    expect(mini).toContain('role="alert"')
  })
})
