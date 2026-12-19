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

import { useEffect, useState } from 'react'
import { useUIStore, type SpectrumMode } from '@/stores/uiStore'
import { useAudioStore, getAudioService } from '@/stores/audioStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { SpectrumVisualizer } from './SpectrumVisualizer'
import { Icon } from '@/components/Icon'

/** 可视化诊断探针（AudioService.getVisualizerDiagnostic 的返回值形状） */
interface VizDiag {
  sourceType: 'none' | 'blob' | 'local-media' | 'remote'
  analyserReady: boolean
  contextRunning: boolean
  hasSignal: boolean
  playing: boolean
}

/** 轮询采样诊断：播放中 1s 一次（分析器数据帧帧变化，1s 足以判定“长期无信号”）；暂停时只采一次 */
function useVisualizerDiagnostic(isPlaying: boolean): VizDiag | null {
  const [diag, setDiag] = useState<VizDiag | null>(null)
  useEffect(() => {
    const sample = () => {
      try {
        setDiag(getAudioService().getVisualizerDiagnostic())
      } catch {
        setDiag(null)
      }
    }
    sample()
    if (!isPlaying) return
    const id = setInterval(sample, 1000)
    return () => clearInterval(id)
  }, [isPlaying])
  return diag
}

/** 诊断面板文案：根据源类型区分“跨源 taint”与“上下文未就绪”两类无信号原因 */
function diagnosticMessage(diag: VizDiag): { level: 'warn' | 'info'; text: string } {
  if (diag.sourceType === 'local-media') {
    return {
      level: 'warn',
      text: '检测到音频源为跨源 local-media://（本地文件读取失败后回退，常见于单首 >512MB 的高解析无损 / 文件不在已授权目录）。Chromium 安全策略下 Web Audio 无法读取其频谱，故播放有声但频谱空白。建议：把该歌曲放入「已添加」的音乐文件夹且单首不超过 512MB，再播放一次。',
    }
  }
  if (!diag.contextRunning) {
    return {
      level: 'warn',
      text: '音频上下文尚未运行（自动播放策略可能拦截了 resume）。点击播放键 / 窗口任意处后再试一次即可恢复频谱。',
    }
  }
  if (!diag.analyserReady) {
    return {
      level: 'warn',
      text: '分析器尚未初始化。分析器在首次播放时建立，点击播放后约 1 秒内会呈现频谱。',
    }
  }
  return {
    level: 'warn',
    text: '播放中但暂无频谱信号：可能是音频流瞬时静默或解码中，稍候会自动恢复；若持续空白且源为 local-media，请参考上方“大文件 / 授权目录”提示。',
  }
}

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
  const spectrumBg = useSettingsStore((s) => s.spectrumBackgroundEnabled)
  const updateSetting = useSettingsStore((s) => s.updateSetting)
  // 诊断探针：播放中轮询分析器真实信号，把“静默/空白”变成可读状态
  const diag = useVisualizerDiagnostic(isPlaying)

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

      {/* 自诊断：把「静默/空白」变成可读状态。三类：
          1) 未播放/已暂停 → 正常静默基线，提示恢复播放即出频谱；
          2) 播放中但无信号 → 真异常，按源类型给出根因+可执行修复建议；
          3) 播放中且有信号 → 健康，绿色徽标。 */}
      {/* 1) 未播放/已暂停：静默基线属正常态 */}
      {!isPlaying && (
        <div style={{
          display: 'flex', alignItems: 'center', gap: 8, padding: '8px 14px', borderRadius: 10,
          background: 'var(--accent-light)', border: '1px solid var(--border-accent)',
          color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)', flexShrink: 0,
        }}>
          <Icon name="Info" size="xs" />
          {currentSong
            ? '当前已暂停：画布仅显示静默基线。恢复播放后，频谱会随音乐实时律动。'
            : '尚未播放歌曲：画布当前只显示静默基线。点击播放后，此处将呈现实时频谱效果。'}
        </div>
      )}

      {/* 2) 播放中但无信号：真异常，显示根因+修复建议 */}
      {isPlaying && diag && !diag.hasSignal && (
        <div style={{
          display: 'flex', alignItems: 'flex-start', gap: 10, padding: '10px 14px', borderRadius: 10,
          background: diag.sourceType === 'local-media' ? 'var(--danger-bg, rgba(255,80,80,.10))' : 'var(--accent-light)',
          border: '1px solid var(--danger-border, var(--border-accent))',
          color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)', flexShrink: 0, lineHeight: 1.7,
        }}>
          <Icon name="AlertTriangle" size="sm" />
          <span>
            <strong style={{ color: 'var(--danger, var(--accent))' }}>
              {diag.sourceType === 'local-media' ? '检测到跨源音频源（local-media://），Web Audio 无法读取频谱' : '播放中，但暂无频谱信号'}
            </strong>
            {diagnosticMessage(diag).text}
          </span>
        </div>
      )}

      {/* 3) 播放中且有信号：健康，绿色徽标 */}
      {isPlaying && diag?.hasSignal && (
        <span style={{
          display: 'inline-flex', alignItems: 'center', gap: 6, padding: '3px 10px', borderRadius: 999,
          background: 'var(--success-bg, rgba(52,200,123,.12))', border: '1px solid var(--success, #34c77b)',
          color: 'var(--success, #34c77b)', fontSize: 'var(--fs-xs)', fontWeight: 600, flexShrink: 0,
        }}>
          <Icon name="CheckCircle" size="xs" />
          频谱正常：{diag.sourceType === 'blob' ? '本地同源加载（Blob）' : '正常信号源'}
        </span>
      )}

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

      {/* 作为任意页面背景（可调用插件能力的总开关） */}
      <label style={{
        display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', borderRadius: 10, cursor: 'pointer',
        background: spectrumBg ? 'var(--accent-light)' : 'var(--glass-base)',
        border: `1px solid ${spectrumBg ? 'var(--border-accent)' : 'var(--border-glass)'}`,
        flexShrink: 0,
      }}>
        <input
          type="checkbox"
          checked={spectrumBg}
          onChange={(e) => updateSetting('spectrumBackgroundEnabled', e.target.checked)}
          style={{ width: 16, height: 16, accentColor: 'var(--accent)' }}
        />
        <span style={{ flex: 1, fontSize: 'var(--fs-sm)', color: 'var(--text-primary)' }}>
          <strong>把可视化作为任意页面背景</strong>
          <span style={{ display: 'block', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
            开启后，实时频谱以半透明背景层铺满整个应用（所有页面通用），颜色跟随主题强调色；关闭则回落主题默认背景。
          </span>
        </span>
        <Icon name={spectrumBg ? 'Check' : 'X'} size="sm" />
      </label>

      {/* 说明 */}
      <div style={{
        padding: '10px 14px', borderRadius: 10,
        background: 'var(--glass-base)', border: '1px solid var(--border-subtle)',
        fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', lineHeight: 1.7, flexShrink: 0,
      }}>
        · 效果（柱状 / 波形 / 圆形）全局生效：作为任意页面的半透明背景（由上方「背景」开关控制），双击本画布循环切换<br />
        · 播放页顶部内嵌频谱已移除，可视化统一由本页管理并作为全局背景呈现<br />
        · 未播放 / 暂停时画布只显示一条静默基线（肉眼几乎不可见），播放中才出实时频谱律动<br />
        · 动态背景的「音频律动」开关在 设置 → 外观 中调整（低频能量驱动背景呼吸缩放）
      </div>
    </div>
  )
}
