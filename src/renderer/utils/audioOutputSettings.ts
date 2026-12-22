/**
 * 音质输出策略（E2）
 *
 * 单一真源处理「直通档 / WASAPI 独占 / EQ / 跨淡出」之间的互斥关系，
 * 供设置页与 App 启动同步共用，规则可纯函数单测。
 *
 * 背景（E0.2 实测）：
 * - WASAPI 独占时设备不可共享，双实例跨淡出无法工作 → 独占开启必须禁用跨淡出；
 * - 开启 10 段 EQ 即进入浮点 DSP，不再 bit-perfect → 直通档同时关闭 EQ；
 * - 设备不支持独占时由主进程自动回退共享并广播提示，不静默强制。
 */

import type { MpvAudioOutputOptions } from '@/types/api'

export interface AudioOutputPolicyInput {
  directMode: boolean
  exclusive: boolean
  eqEnabled: boolean
  crossfadeDuration: number
  ao?: string
  device?: string
  format?: string
  samplerate?: number
}

export interface AudioOutputPolicyResult {
  output: MpvAudioOutputOptions
  eqEnabled: boolean
  crossfadeDuration: number
  /** 需要向用户说明的自动互斥调整 */
  notice: string | null
}

/** 空值（跟随源 / 自动设备）不写入 mpv 参数，保持真旁路 */
function optionalString(value: string | undefined): string | undefined {
  return value && value !== 'auto' ? value : undefined
}

export function resolveAudioOutputPolicy(input: AudioOutputPolicyInput): AudioOutputPolicyResult {
  const exclusive = input.directMode || input.exclusive
  const eqEnabled = exclusive ? false : input.eqEnabled
  const crossfadeDuration = exclusive ? 0 : Math.max(0, input.crossfadeDuration)
  const notices: string[] = []
  if (input.directMode && !input.exclusive) notices.push('直通档已开启 WASAPI 独占')
  if (exclusive && input.eqEnabled) notices.push('独占/直通档下已自动关闭 EQ，避免浮点 DSP 破坏直通')
  if (exclusive && input.crossfadeDuration > 0) notices.push('独占/直通档下已自动禁用跨淡出（设备不可共享）')

  const output: MpvAudioOutputOptions = {
    ...(input.ao && input.ao !== 'auto' ? { ao: input.ao } : {}),
    exclusive,
    ...(optionalString(input.device) ? { device: optionalString(input.device) } : {}),
    ...(optionalString(input.format) ? { format: optionalString(input.format) } : {}),
    ...(input.samplerate && input.samplerate > 0 ? { samplerate: input.samplerate } : {}),
  }
  return { output, eqEnabled, crossfadeDuration, notice: notices.length ? notices.join('；') : null }
}
