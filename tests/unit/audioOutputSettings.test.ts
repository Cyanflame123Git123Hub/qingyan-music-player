/**
 * 音质输出互斥策略单测（E2）
 *
 * 验证直通档 / WASAPI 独占 / EQ / 跨淡出 / 跟随源参数的裁决规则。
 */

import { describe, it, expect } from 'vitest'
import { resolveAudioOutputPolicy } from '@/utils/audioOutputSettings'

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
