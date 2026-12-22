/**
 * 可视化诊断文案测试（mpv 引擎 / 实时频谱分析开关）
 */
import { describe, it, expect } from 'vitest'
import { diagnosticMessage } from '@/components/views/VisualizerView'

const base = {
  sourceType: 'mpv' as const,
  analyserReady: true,
  contextRunning: true,
  hasSignal: false,
  playing: true,
}

describe('diagnosticMessage（mpv 频谱开关同步）', () => {
  it('实时频谱分析关闭时给出明确原因与开启路径，而非含糊的“未就绪”', () => {
    const msg = diagnosticMessage(base, false)
    expect(msg.text).toContain('已')
    expect(msg.text).toContain('关闭「实时频谱分析」')
    expect(msg.text).not.toContain('未就绪')
  })

  it('频谱已开启但暂无信号时保留支路/瞬时静默说明', () => {
    const msg = diagnosticMessage(base, true)
    expect(msg.text).toContain('未就绪或当前音频瞬时静默')
  })
})
