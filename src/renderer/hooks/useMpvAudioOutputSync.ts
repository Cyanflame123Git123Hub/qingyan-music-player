/**
 * useMpvAudioOutputSync - 音质设置与主进程 mpv 引擎的单一同步点（E2）
 *
 * 监听设置页的音质字段与 audioStore 的 EQ/跨淡出状态，用统一策略处理
 * 「直通档 / WASAPI 独占 / EQ / 跨淡出」互斥，并按差异下发 IPC：
 * - 输出参数未变时不调用 setAudioOutput，避免误停正在播放的 mpv 进程；
 * - 频谱开关未变时不重启 PCM 分析支路；
 * - audioEngine 同步写入 localStorage，供 getAudioService() 选择引擎。
 */

import { useEffect, useRef } from 'react'
import { AUDIO_ENGINE_STORAGE_KEY, useAudioStore } from '@/stores/audioStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { resolveAudioOutputCapabilities, resolveAudioOutputPolicy } from '@/utils/audioOutputSettings'
import { usePlatform } from '@/hooks/usePlatform'

export function useMpvAudioOutputSync(): void {
  const audioEngine = useSettingsStore((s) => s.audioEngine)
  const mpvAudioOutput = useSettingsStore((s) => s.mpvAudioOutput)
  const mpvDirectMode = useSettingsStore((s) => s.mpvDirectMode)
  const mpvSpectrumEnabled = useSettingsStore((s) => s.mpvSpectrumEnabled)
  const eqEnabled = useAudioStore((s) => s.eqEnabled)
  const crossfadeDuration = useAudioStore((s) => s.crossfadeDuration)
  const platform = usePlatform()

  const lastOutputRef = useRef<string>('')
  const lastSpectrumRef = useRef<boolean | null>(null)

  useEffect(() => {
    const api = window.electronAPI?.mpv
    if (!api) return
    // 主进程独占被设备拒绝时会自动回退共享并广播错误：同步回设置项（否则界面仍勾选「独占」，
    // 与真实输出不符），同时预写 lastOutputRef，避免 store 变化后再次下发 exclusive=true
    // 把刚恢复播放的 mpv 进程又一次停掉。
    return api.onError((message) => {
      if (!message.includes('自动回退共享')) return
      const settings = useSettingsStore.getState()
      if (!settings.mpvAudioOutput.exclusive && !settings.mpvDirectMode) return
      const audio = useAudioStore.getState()
      const nextOutput = { ...settings.mpvAudioOutput, exclusive: false }
      const nextPolicy = resolveAudioOutputPolicy({
        directMode: false,
        exclusive: false,
        eqEnabled: audio.eqEnabled,
        crossfadeDuration: audio.crossfadeDuration,
        ao: nextOutput.ao,
        device: nextOutput.device,
        format: nextOutput.format,
        samplerate: nextOutput.samplerate,
      })
      lastOutputRef.current = JSON.stringify(nextPolicy.output)
      // 原子更新：独占与直通档同时回退，避免中间态触发一次多余的 setAudioOutput
      useSettingsStore.setState({
        mpvAudioOutput: nextOutput,
        ...(settings.mpvDirectMode ? { mpvDirectMode: false } : {}),
      })
    })
  }, [])

  useEffect(() => {
    try {
      if (localStorage.getItem(AUDIO_ENGINE_STORAGE_KEY) !== audioEngine) {
        localStorage.setItem(AUDIO_ENGINE_STORAGE_KEY, audioEngine)
      }
    } catch {
      // 隐私模式忽略
    }
    if (audioEngine !== 'mpv') return
    const api = window.electronAPI?.mpv
    if (!api) return

    const policy = resolveAudioOutputPolicy({
      directMode: mpvDirectMode,
      exclusive: !!mpvAudioOutput.exclusive,
      eqEnabled,
      crossfadeDuration,
      ao: mpvAudioOutput.ao,
      device: mpvAudioOutput.device,
      format: mpvAudioOutput.format,
      samplerate: mpvAudioOutput.samplerate,
      exclusiveSupported: resolveAudioOutputCapabilities(platform).exclusiveSupported,
    })

    const audio = useAudioStore.getState()
    if (audio.eqEnabled !== policy.eqEnabled) audio.setEQEnabled(policy.eqEnabled)
    if (audio.crossfadeDuration !== policy.crossfadeDuration) {
      audio.setCrossfadeDuration(policy.crossfadeDuration)
    }
    const settings = useSettingsStore.getState()
    if (settings.mpvAudioOutput.exclusive !== Boolean(policy.output.exclusive)) {
      settings.updateSetting('mpvAudioOutput', {
        ...settings.mpvAudioOutput,
        exclusive: Boolean(policy.output.exclusive),
      })
    }
    // 非 Windows 平台没有 WASAPI 独占：直通档失去依附，回落到普通共享输出
    if (settings.mpvDirectMode && !resolveAudioOutputCapabilities(platform).exclusiveSupported) {
      settings.updateSetting('mpvDirectMode', false)
    }

    const serialized = JSON.stringify(policy.output)
    if (serialized !== lastOutputRef.current) {
      lastOutputRef.current = serialized
      void api.setAudioOutput(policy.output).catch(() => {
        // 主进程尚未就绪或输出不支持时错误已由 mpv:error 广播
      })
    }
    if (lastSpectrumRef.current !== mpvSpectrumEnabled) {
      lastSpectrumRef.current = mpvSpectrumEnabled
      void api.setSpectrumEnabled(mpvSpectrumEnabled).catch(() => {
        // 同上
      })
    }
  }, [audioEngine, mpvAudioOutput, mpvDirectMode, mpvSpectrumEnabled, eqEnabled, crossfadeDuration, platform])
}
