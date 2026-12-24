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
  /** 本平台是否支持 WASAPI 独占（仅 Windows）；缺省 true，非 Windows 传 false */
  exclusiveSupported?: boolean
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

export interface AudioOutputDriverOption {
  /** mpv `--ao` 取值 */
  value: string
  label: string
}

export interface AudioOutputCapabilities {
  /** 是否支持 WASAPI 独占（仅 Windows；其他平台的 `--audio-exclusive` 是无效开关） */
  exclusiveSupported: boolean
  /** 本平台可选的输出驱动（不含「自动」）；平台未知时为空 */
  drivers: AudioOutputDriverOption[]
  /** 独占有何限制的说明文案（Windows 为空串） */
  exclusiveHint: string
}

/**
 * 平台能力：输出驱动与独占可用性。
 *
 * 与主进程 `audioOutputDrivers()`（`MpvController`）同一口径：Windows=WASAPI、
 * macOS=CoreAudio、Linux=PipeWire/ALSA；平台未知（app:get-info 未返回）时按支持独占处理，
 * 避免设置页在读取平台前闪一下置灰。
 */
export function resolveAudioOutputCapabilities(platform?: string): AudioOutputCapabilities {
  switch (platform) {
    case 'win32':
      return {
        exclusiveSupported: true,
        drivers: [{ value: 'wasapi', label: 'WASAPI' }],
        exclusiveHint: '',
      }
    case 'darwin':
      return {
        exclusiveSupported: false,
        drivers: [{ value: 'coreaudio', label: 'CoreAudio' }],
        exclusiveHint: 'WASAPI 独占仅 Windows 可用：macOS 走 CoreAudio 共享输出（由系统混音）',
      }
    case 'linux':
      return {
        exclusiveSupported: false,
        drivers: [
          { value: 'pipewire', label: 'PipeWire' },
          { value: 'alsa', label: 'ALSA' },
        ],
        exclusiveHint: 'WASAPI 独占仅 Windows 可用：Linux 走 PipeWire / ALSA 共享输出',
      }
    default:
      return { exclusiveSupported: true, drivers: [], exclusiveHint: '' }
  }
}

export function resolveAudioOutputPolicy(input: AudioOutputPolicyInput): AudioOutputPolicyResult {
  const exclusiveSupported = input.exclusiveSupported !== false
  const exclusive = exclusiveSupported && (input.directMode || input.exclusive)
  const eqEnabled = exclusive ? false : input.eqEnabled
  const crossfadeDuration = exclusive ? 0 : Math.max(0, input.crossfadeDuration)
  const notices: string[] = []
  if (!exclusiveSupported && (input.directMode || input.exclusive)) {
    notices.push('WASAPI 独占 / 直通档仅 Windows 可用，本平台已回退系统共享输出')
  }
  if (exclusiveSupported && input.directMode && !input.exclusive) notices.push('直通档已开启 WASAPI 独占')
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
