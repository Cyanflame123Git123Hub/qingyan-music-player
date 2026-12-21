/**
 * EqPanel - 均衡器调节面板（自包含）
 *
 * T11：从「设置 → 均衡器 (EQ)」section 抽出的独立组件，供底部播放栏
 * EQ 按钮点击弹出使用。EQ 状态仍由 audioStore 持久化（行为不变），
 * 设置页不再内置 EQ section。
 *
 * 内容：预设选择（8 种）+ 启用开关 + 10 频段竖向滑条（-12 ~ +12 dB）。
 */

import { useAudioStore } from '@/stores/audioStore'
import { EQ_PRESETS, EQ_PRESET_NAMES, EQ_FREQUENCIES } from '@/utils/eqPresets'
import type { EQPreset } from '@/types'

export function EqPanel() {
  const eqEnabled = useAudioStore((s) => s.eqEnabled)
  const eqPreset = useAudioStore((s) => s.eqPreset)
  const eqBands = useAudioStore((s) => s.eqBands)
  const setEQEnabled = useAudioStore((s) => s.setEQEnabled)
  const setEQPreset = useAudioStore((s) => s.setEQPreset)
  const setEQBand = useAudioStore((s) => s.setEQBand)

  const handlePreset = (preset: string) => {
    // setEQPreset 内部已批量写 10 个滤波器（AudioService.setPreset），
    // 无需再逐频段 setEQBand（否则 11 次 store set + 11 遍滤波器写 + 11 次重渲染）
    setEQPreset(preset as EQPreset)
  }

  const handleBand = (index: number, value: number) => {
    setEQBand(index, value)
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, width: 'min(92vw, 420px)', padding: 14, background: 'var(--glass-panel)', border: '1px solid var(--border-glass)', borderRadius: 12, backdropFilter: 'blur(16px)', boxShadow: 'var(--shadow-glass-md)' }}>
      {/* 标题 + 启用开关 */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ fontSize: 'var(--fs-md)', fontWeight: 600, color: 'var(--text-primary)' }}>均衡器（EQ）</div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>
          <input
            type="checkbox"
            checked={eqEnabled}
            onChange={(e) => setEQEnabled(e.target.checked)}
            aria-label="启用均衡器"
            style={{ width: 15, height: 15, accentColor: 'var(--accent)' }}
          />
          启用
        </label>
      </div>

      {/* 预设选择 */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {Object.keys(EQ_PRESETS).map((preset) => (
          <button
            key={preset}
            onClick={() => handlePreset(preset)}
            className={eqPreset === preset ? 'glass-btn glass-btn--sm glass-btn--accent' : 'glass-btn glass-btn--sm'}
            style={{ flex: '1 1 auto' }}
          >
            {EQ_PRESET_NAMES[preset] || preset}
          </button>
        ))}
      </div>

      {/* 频段滑条 */}
      <div style={{ display: 'flex', gap: 4, alignItems: 'flex-end', height: 110 }}>
        {Array.from(EQ_FREQUENCIES).map((freq, i) => (
          <div key={freq} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flex: 1, gap: 4 }}>
            <input
              type="range"
              min={-12}
              max={12}
              step={0.5}
              value={eqBands[i]?.gain ?? 0}
              onChange={(e) => handleBand(i, parseFloat(e.target.value))}
              disabled={!eqEnabled}
              aria-label={`均衡器 ${freq}Hz`}
              style={{ writingMode: 'vertical-lr', direction: 'rtl', height: 76, accentColor: 'var(--accent)' }}
              title={`${freq}Hz: ${eqBands[i]?.gain ?? 0}dB`}
            />
            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
              {freq >= 1000 ? `${freq / 1000}k` : freq}
            </span>
          </div>
        ))}
      </div>

      {!eqEnabled && (
        <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
          启用后方可调节频段
        </div>
      )}
    </div>
  )
}

export default EqPanel
