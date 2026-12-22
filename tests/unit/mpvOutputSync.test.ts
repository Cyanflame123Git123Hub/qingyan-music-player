/**
 * useMpvAudioOutputSync 独占回退同步测试
 *
 * 主进程广播「已自动回退共享模式」后：
 * - 设置页的独占 / 直通档同步关闭，避免 UI 仍显示独占而实际为共享；
 * - 不因 store 变化再次下发 exclusive=true，避免停掉刚恢复播放的 mpv。
 */

import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { useMpvAudioOutputSync } from '@/hooks/useMpvAudioOutputSync'
import { useSettingsStore } from '@/stores/settingsStore'
import { useAudioStore } from '@/stores/audioStore'
import type { MpvApi } from '@/types/api'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

function Harness() {
  useMpvAudioOutputSync()
  return null
}

describe('useMpvAudioOutputSync 独占失败回退', () => {
  let container: HTMLDivElement
  let root: Root
  let errorHandlers: Set<(message: string) => void>
  let setAudioOutput: ReturnType<typeof vi.fn>
  let setSpectrumEnabled: ReturnType<typeof vi.fn>

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    if (typeof (window as unknown as { HTMLIFrameElement?: unknown }).HTMLIFrameElement === 'undefined') {
      Object.defineProperty(window, 'HTMLIFrameElement', {
        value: class HTMLIFrameElement {},
        configurable: true,
      })
    }
    localStorage.clear()
    errorHandlers = new Set()
    setAudioOutput = vi.fn(async () => null)
    setSpectrumEnabled = vi.fn(async () => null)
    const api = {
      setAudioOutput,
      setSpectrumEnabled,
      onError: (cb: (message: string) => void) => {
        errorHandlers.add(cb)
        return () => { errorHandlers.delete(cb) }
      },
    } as unknown as MpvApi
    ;(window as unknown as { electronAPI: { mpv: MpvApi } }).electronAPI = { mpv: api }

    useSettingsStore.setState({
      audioEngine: 'mpv',
      mpvAudioOutput: { exclusive: true },
      mpvDirectMode: true,
      mpvSpectrumEnabled: true,
    })
    useAudioStore.setState({ eqEnabled: false, crossfadeDuration: 0 })

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => { root.render(React.createElement(Harness)) })
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    container.remove()
    delete (window as unknown as { electronAPI?: unknown }).electronAPI
  })

  it('收到独占自动回退广播后同步关闭独占与直通档，且不再次下发输出配置', async () => {
    expect(setAudioOutput).toHaveBeenCalledWith(expect.objectContaining({ exclusive: true }))
    setAudioOutput.mockClear()

    await act(async () => {
      for (const cb of errorHandlers) cb('WASAPI 独占模式不受当前音频设备支持，已自动回退共享模式')
    })

    const s = useSettingsStore.getState()
    expect(s.mpvAudioOutput.exclusive).toBe(false)
    expect(s.mpvDirectMode).toBe(false)
    // store 变化触发的 effect 重跑不应重新下发 exclusive（否则 mpv 被再次 stop）
    expect(setAudioOutput).not.toHaveBeenCalled()
  })
})
