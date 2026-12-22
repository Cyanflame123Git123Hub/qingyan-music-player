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
import { useSettingsStore } from '@/stores/settingsStore'
import { EQ_PRESETS, EQ_PRESET_NAMES, EQ_FREQUENCIES } from '@/utils/eqPresets'
import { Icon } from '@/components/Icon'
import type { EQPreset } from '@/types'

interface EqPanelProps {
  /**
   * 关闭面板回调（弹出层使用）。
   * 关闭按钮与「启用」开关同处标题行右侧并按序排布，避免绝对定位覆盖开关。
   */
  onClose?: () => void
}

export function EqPanel({ onClose }: EqPanelProps) {
  const eqEnabled = useAudioStore((s) => s.eqEnabled)
  const eqPreset = useAudioStore((s) => s.eqPreset)
  const eqBands = useAudioStore((s) => s.eqBands)
  const setEQEnabled = useAudioStore((s) => s.setEQEnabled)
  const setEQPreset = useAudioStore((s) => s.setEQPreset)
  const setEQBand = useAudioStore((s) => s.setEQBand)
  // E2：mpv 引擎的直通档 / WASAPI 独占下 EQ 进入旁路，避免浮点 DSP 破坏直通；
  // 切到旧 Web Audio 引擎后不再受 mpv 输出策略约束（否则回退引擎会被误锁）。
  const audioEngine = useSettingsStore((s) => s.audioEngine)
  const mpvBypass = useSettingsStore((s) => s.mpvDirectMode || Boolean(s.mpvAudioOutput.exclusive))
  const directLocked = audioEngine === 'mpv' && mpvBypass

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
      {/* 标题 + 启用开关 + 关闭按钮（同一行顺序排布，不再绝对定位重叠） */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div style={{ fontSize: 'var(--fs-md)', fontWeight: 600, color: 'var(--text-primary)' }}>均衡器（EQ）</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>
            <input
              type="checkbox"
              checked={eqEnabled}
              disabled={directLocked}
              onChange={(e) => setEQEnabled(e.target.checked)}
              aria-label="启用均衡器"
              style={{ width: 15, height: 15, accentColor: 'var(--accent)' }}
            />
            启用
          </label>
          {onClose && (
            <button
              onClick={onClose}
              aria-label="关闭均衡器面板"
              style={{
                width: 22, height: 22, borderRadius: 4, flexShrink: 0,
                background: 'transparent', border: 'none', cursor: 'pointer',
                color: 'var(--text-muted)', display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}
              onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--bg-hover)'; e.currentTarget.style.color = 'var(--text-primary)' }}
              onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = 'var(--text-muted)' }}
            >
              <Icon name="X" size="xs" />
            </button>
          )}
        </div>
      </div>

      {/* 预设选择 */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {Object.keys(EQ_PRESETS).map((preset) => (
          <button
            key={preset}
            onClick={() => handlePreset(preset)}
            disabled={directLocked}
            className={eqPreset === preset ? 'glass-btn glass-btn--sm glass-btn--accent' : 'glass-btn glass-btn--sm'}
            style={{ flex: '1 1 auto', opacity: directLocked ? 0.5 : 1, cursor: directLocked ? 'not-allowed' : undefined }}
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
              disabled={!eqEnabled || directLocked}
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

      {directLocked ? (
        <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)' }}>
          直通档 / WASAPI 独占下 EQ 已旁路，关闭直通档与独占后可重新启用（避免浮点 DSP 破坏直通）
        </div>
      ) : !eqEnabled && (
        <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
          {audioEngine === 'mpv'
            ? '启用后方可调节频段；关闭 EQ 时 mpv 音频滤镜链完全清空，真旁路基带直通'
            : '启用后方可调节频段'}
        </div>
      )}
    </div>
  )
}

export default EqPanel
