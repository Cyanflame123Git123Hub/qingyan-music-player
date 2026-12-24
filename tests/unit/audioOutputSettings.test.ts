/**
 * 音质输出互斥策略单测（E2）
 *
 * 验证直通档 / WASAPI 独占 / EQ / 跨淡出 / 跟随源参数的裁决规则。
 */

import { describe, it, expect } from 'vitest'
import { resolveAudioOutputCapabilities, resolveAudioOutputPolicy } from '@/utils/audioOutputSettings'

const base = {
  directMode: false,
  exclusive: false,
  eqEnabled: false,
  crossfadeDuration: 0,
}

describe('resolveAudioOutputPolicy', () => {
  it('默认状态：真旁路且无附加输出参数', () => {
    const r = resolveAudioOutputPolicy(base)
    expect(r.output).toEqual({ exclusive: false })
    expect(r.notice).toBeNull()
  })

  it('独占开启：自动关闭 EQ 并禁用跨淡出，给出提示', () => {
    const r = resolveAudioOutputPolicy({ ...base, exclusive: true, eqEnabled: true, crossfadeDuration: 3 })
    expect(r.output.exclusive).toBe(true)
    expect(r.eqEnabled).toBe(false)
    expect(r.crossfadeDuration).toBe(0)
    expect(r.notice).toContain('已自动关闭 EQ')
    expect(r.notice).toContain('已自动禁用跨淡出')
  })

  it('直通档：强制独占、关 EQ、禁跨淡出', () => {
    const r = resolveAudioOutputPolicy({ ...base, directMode: true, eqEnabled: true, crossfadeDuration: 2 })
    expect(r.output.exclusive).toBe(true)
    expect(r.eqEnabled).toBe(false)
    expect(r.crossfadeDuration).toBe(0)
    expect(r.notice).toContain('直通档已开启 WASAPI 独占')
  })

  it('跟随源参数（auto / 空位深 / 0 采样率）不写入 mpv 参数，避免重采样', () => {
    const r = resolveAudioOutputPolicy({
      ...base,
      ao: 'auto', device: 'auto', format: '', samplerate: 0,
    })
    expect(r.output).toEqual({ exclusive: false })
  })

  it('显式设备、位深与采样率透传', () => {
    const r = resolveAudioOutputPolicy({
      ...base,
      ao: 'wasapi', device: 'wasapi/{dev}', format: 's24', samplerate: 96000,
    })
    expect(r.output).toEqual({
      ao: 'wasapi', exclusive: false, device: 'wasapi/{dev}', format: 's24', samplerate: 96000,
    })
  })
})

describe('resolveAudioOutputCapabilities（F2 跨平台）', () => {
  it('Windows 支持 WASAPI 独占，驱动仅 WASAPI', () => {
    const caps = resolveAudioOutputCapabilities('win32')
    expect(caps.exclusiveSupported).toBe(true)
    expect(caps.drivers).toEqual([{ value: 'wasapi', label: 'WASAPI' }])
    expect(caps.exclusiveHint).toBe('')
  })

  it('macOS 用 CoreAudio、Linux 用 PipeWire/ALSA，均不支持独占并给出原因', () => {
    const mac = resolveAudioOutputCapabilities('darwin')
    expect(mac.exclusiveSupported).toBe(false)
    expect(mac.drivers.map((d) => d.value)).toEqual(['coreaudio'])
    expect(mac.exclusiveHint).toContain('仅 Windows')

    const linux = resolveAudioOutputCapabilities('linux')
    expect(linux.exclusiveSupported).toBe(false)
    expect(linux.drivers.map((d) => d.value)).toEqual(['pipewire', 'alsa'])
    expect(linux.exclusiveHint).toContain('仅 Windows')
  })

  it('平台未知（app:get-info 未返回）时不置灰独占，驱动列表为空', () => {
    const caps = resolveAudioOutputCapabilities('')
    expect(caps.exclusiveSupported).toBe(true)
    expect(caps.drivers).toEqual([])
  })
})

describe('resolveAudioOutputPolicy · 非 Windows 平台', () => {
  it('独占/直通档不可用：强制共享输出，且不误关 EQ / 跨淡出', () => {
    const r = resolveAudioOutputPolicy({
      ...base, directMode: true, eqEnabled: true, crossfadeDuration: 3, exclusiveSupported: false,
    })
    expect(r.output.exclusive).toBe(false)
    expect(r.eqEnabled).toBe(true)
    expect(r.crossfadeDuration).toBe(3)
    expect(r.notice).toContain('仅 Windows')
    expect(r.notice).not.toContain('直通档已开启 WASAPI 独占')
  })
})
