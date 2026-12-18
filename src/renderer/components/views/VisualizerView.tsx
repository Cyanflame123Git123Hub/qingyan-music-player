/**
 * VisualizerView - 可视化效果管理页
 *
 * 功能：
 * - 大画布实时预览当前可视化效果（播放中随音乐律动，未播放显示静默基线）
 * - 效果卡片：柱状频谱 / 波形曲线 / 圆形辐射，点击切换（持久化到 uiStore.spectrumMode）
 * - 双击画布循环切换（与播放页内嵌频谱行为一致）
 *
 * 可视化效果清单（SpectrumVisualizer 三种模式）就是本页的管理对象；
 * 播放页顶部的频谱与本页共享同一 spectrumMode 设置。
 */

import { useUIStore, type SpectrumMode } from '@/stores/uiStore'
import { useAudioStore } from '@/stores/audioStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { SpectrumVisualizer } from './SpectrumVisualizer'
import { Icon } from '@/components/Icon'

const MODE_META: Array<{ mode: SpectrumMode; label: string; desc: string; icon: string }> = [
  { mode: 'bars', label: '柱状频谱', desc: '经典柱状频谱，顶部带光点，默认效果', icon: 'BarChart3' },
  { mode: 'wave', label: '波形曲线', desc: '实时波形震荡曲线，上下对称镜像', icon: 'AudioWaveform' },
  { mode: 'circle', label: '圆形辐射', desc: '圆心向外辐射柱体，随节奏扩散', icon: 'Radar' },
]

const cardBtnS: React.CSSProperties = {
  display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start',
  textAlign: 'left', padding: '10px 14px', borderRadius: 10, cursor: 'pointer',
  transition: 'all var(--transition-fast)', fontSize: 'var(--fs-sm)',
}

export function VisualizerView() {
  const mode = useUIStore((s) => s.spectrumMode)
  const setMode = useUIStore((s) => s.setSpectrumMode)
  const isPlaying = useAudioStore((s) => s.isPlaying)
  const currentSong = useAudioStore((s) => s.currentSong)
  const accentColor = useSettingsStore((s) => s.accentColor)

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', gap: 16, paddingBottom: 'var(--player-bar-height)' }}>
      {/* 头部：标题 + 状态信息分层（核心状态突出，次要信息弱化） */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <h2 style={{ margin: 0, fontSize: 'var(--fs-lg)' }}>可视化</h2>
        <span
          style={{
            display: 'inline-flex', alignItems: 'center', gap: 6,
            padding: '3px 10px', borderRadius: 999,
            background: isPlaying ? 'var(--accent-light)' : 'var(--glass-subtle)',
            border: `1px solid ${isPlaying ? 'var(--border-accent)' : 'var(--border-subtle)'}`,
            color: isPlaying ? 'var(--accent)' : 'var(--text-muted)',
            fontSize: 'var(--fs-xs)', fontWeight: 600,
          }}
        >
          <Icon name={isPlaying ? 'Play' : 'Pause'} size="xs" />
          {isPlaying ? '播放中' : currentSong ? '已暂停' : '未播放'}
        </span>
        <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {currentSong ? `${currentSong.title} · ${currentSong.artist}` : '选择歌曲后此处显示实时效果'}
        </span>
      </div>

      {/* 大画布预览（高度随视口自适应，多端一致） */}
      <SpectrumVisualizer
        height="clamp(180px, 32vh, 320px)"
        barCount={56}
        color={accentColor}
        paused={!!currentSong && !isPlaying}
      />

      {/* 效果卡片 */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 12, flexShrink: 0 }}>
        {MODE_META.map((meta) => {
          const active = mode === meta.mode
          return (
            <button
              key={meta.mode}
              onClick={() => setMode(meta.mode)}
              aria-pressed={active}
              className="qy-pressable"
              style={{
                ...cardBtnS,
                background: active ? 'var(--accent-light)' : 'var(--glass-base)',
                border: `1px solid ${active ? 'var(--border-accent)' : 'var(--border-glass)'}`,
                color: active ? 'var(--accent)' : 'var(--text-primary)',
              }}
              onMouseEnter={(e) => { if (!active) e.currentTarget.style.borderColor = 'var(--border-highlight)' }}
              onMouseLeave={(e) => { if (!active) e.currentTarget.style.borderColor = 'var(--border-glass)' }}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
                <Icon name={meta.icon as never} size="sm" active={active} />
                {meta.label}
                {active && <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)' }}>使用中</span>}
              </span>
              <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{meta.desc}</span>
            </button>
          )
        })}
      </div>

      {/* 说明 */}
      <div style={{
        padding: '10px 14px', borderRadius: 10,
        background: 'var(--glass-base)', border: '1px solid var(--border-subtle)',
        fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', lineHeight: 1.7, flexShrink: 0,
      }}>
        · 双击上方画布可循环切换效果，选择会同步应用到播放页顶部频谱与迷你窗口<br />
        · 播放页顶部频谱与迷你窗口可视化共享同一效果设置，改这里即全局生效<br />
        · 动态背景的「音频律动」开关在 设置 → 外观 中调整（低频能量驱动背景呼吸缩放）
      </div>
    </div>
  )
}
