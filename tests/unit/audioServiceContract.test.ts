/**
 * E3：双引擎契约一致性
 * 从 IAudioService 源码提取全部成员，校验 AudioService（旧引擎回退）与
 * MpvAudioService（mpv 新引擎）都在原型上实现了同名方法 / 只读状态 getter。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { AudioService } from '@/services/AudioService'
import { MpvAudioService } from '@/services/MpvAudioService'

/** 从 IAudioService 接口体提取成员名（方法 + readonly 状态） */
function extractContractMembers(): string[] {
  const source = readFileSync(resolve(process.cwd(), 'src/renderer/services/IAudioService.ts'), 'utf8')
  const start = source.indexOf('export interface IAudioService')
  expect(start).toBeGreaterThanOrEqual(0)
  const body = source.slice(start)
  const names: string[] = []
  const pattern = /^\s{2}(?:readonly\s+)?([A-Za-z_]\w*)\s*(?:\(|:)/gm
  let match: RegExpExecArray | null
  while ((match = pattern.exec(body)) !== null) {
    names.push(match[1])
  }
  return names
}

describe('IAudioService 契约双引擎对齐（E3）', () => {
  const members = Array.from(new Set(extractContractMembers()))
  const audioProto = Object.getOwnPropertyNames(AudioService.prototype)
  const mpvProto = Object.getOwnPropertyNames(MpvAudioService.prototype)

  it('契约成员解析完整（含 R2/R5 新增的 isEngineConnected；onStateChange 为可选成员不计数）', () => {
    expect(members.length).toBe(31)
    expect(members).toContain('play')
    expect(members).toContain('setPreset')
    expect(members).toContain('getVisualizerDiagnostic')
    expect(members).toContain('isPlaying')
    expect(members).toContain('bufferedAhead')
    expect(members).toContain('isEngineConnected')
  })

  it('AudioService（旧引擎）实现全部契约成员', () => {
    const missing = members.filter((name) => !audioProto.includes(name))
    expect(missing).toEqual([])
  })

  it('MpvAudioService（mpv 引擎）实现全部契约成员', () => {
    const missing = members.filter((name) => !mpvProto.includes(name))
    expect(missing).toEqual([])
  })
})
