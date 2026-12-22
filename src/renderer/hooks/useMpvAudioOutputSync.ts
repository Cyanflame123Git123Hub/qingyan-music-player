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
import { resolveAudioOutputPolicy } from '@/utils/audioOutputSettings'

export function useMpvAudioOutputSync(): void {
  const audioEngine = useSettingsStore((s) => s.audioEngine)
  const mpvAudioOutput = useSettingsStore((s) => s.mpvAudioOutput)
  const mpvDirectMode = useSettingsStore((s) => s.mpvDirectMode)
  const mpvSpectrumEnabled = useSettingsStore((s) => s.mpvSpectrumEnabled)
  const eqEnabled = useAudioStore((s) => s.eqEnabled)
  const crossfadeDuration = useAudioStore((s) => s.crossfadeDuration)

  const lastOutputRef = useRef<string>('')
  const lastSpectrumRef = useRef<boolean | null>(null)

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
  }, [audioEngine, mpvAudioOutput, mpvDirectMode, mpvSpectrumEnabled, eqEnabled, crossfadeDuration])
}
