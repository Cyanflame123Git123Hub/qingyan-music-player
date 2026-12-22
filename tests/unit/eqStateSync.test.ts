/**
 * EQ 状态同步测试
 *
 * 锁定「面板显示 ↔ 音频服务实际状态」一致：
 * - 选择预设时同步刷新 eqBands（滑条不再停留在旧值）；
 * - 关闭 EQ 必须真正旁路（下发 0 dB 全平 / mpv 侧清空 af），不能只改 UI 开关；
 * - 重新启用时恢复预设与面板保存的自定义频段。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { useAudioStore, getAudioService, AUDIO_ENGINE_STORAGE_KEY } from '@/stores/audioStore'
import { EQ_PRESETS } from '@/utils/eqPresets'

function flatBands() {
  return Array.from({ length: 10 }, (_, i) => ({ frequency: i, gain: 0 }))
}

describe('EQ 面板与音频服务状态同步', () => {
  let svc: ReturnType<typeof getAudioService>
  let presetSpy: ReturnType<typeof vi.spyOn>
  let bandSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    localStorage.setItem(AUDIO_ENGINE_STORAGE_KEY, 'legacy')
    useAudioStore.getState().destroy()
    useAudioStore.setState({ eqEnabled: false, eqPreset: 'default', eqBands: flatBands() })
    svc = getAudioService()
    presetSpy = vi.spyOn(svc, 'setPreset')
    bandSpy = vi.spyOn(svc, 'setBand')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    useAudioStore.getState().destroy()
  })

  it('选择预设时 eqBands 同步刷新为预设增益，并下发给音频服务', () => {
    useAudioStore.setState({ eqEnabled: true })
    presetSpy.mockClear()
    useAudioStore.getState().setEQPreset('bass')
    expect(useAudioStore.getState().eqBands.map((b) => b.gain)).toEqual(EQ_PRESETS.bass)
    expect(presetSpy).toHaveBeenCalledWith('bass')
  })

  it('关闭 EQ 向服务下发 0 dB 全平（真旁路），而非只改开关', () => {
    const bassBands = EQ_PRESETS.bass.map((gain, i) => ({ frequency: i, gain }))
    useAudioStore.setState({ eqEnabled: true, eqPreset: 'bass', eqBands: bassBands })
    presetSpy.mockClear()
    useAudioStore.getState().setEQEnabled(false)
    expect(presetSpy).toHaveBeenCalledWith('default')
  })

  it('重新启用时恢复当前预设并补齐自定义频段', () => {
    const custom = EQ_PRESETS.bass.map((gain, i) => ({ frequency: i, gain: i === 0 ? 4 : gain }))
    useAudioStore.setState({ eqEnabled: false, eqPreset: 'bass', eqBands: custom })
    presetSpy.mockClear()
    bandSpy.mockClear()
    useAudioStore.getState().setEQEnabled(true)
    expect(presetSpy).toHaveBeenCalledWith('bass')
    expect(bandSpy).toHaveBeenCalledWith(0, 4)
    expect(bandSpy).not.toHaveBeenCalledWith(1, EQ_PRESETS.bass[1])
  })
})
