/**
 * AudioQualitySection - 音质与输出设置（E2）
 *
 * 通过 settingsStore + useMpvAudioOutputSync 统一驱动主进程 mpv：
 * - 播放引擎切换（mpv / legacy 回退）；
 * - 直通档、WASAPI 独占、输出设备、采样格式/采样率；
 * - 独占 ↔ 跨淡出 ↔ EQ 互斥（由 resolveAudioOutputPolicy 单一真源裁决）；
 * - 实时频谱分析支路开关（关闭时主进程零开销）；
 * - 当前输出参数诊断与独占失败自动回退提示。
 */

import React from 'react'
import { useSettingsStore } from '@/stores/settingsStore'
import { useAudioStore } from '@/stores/audioStore'
import { resolveAudioOutputCapabilities, resolveAudioOutputPolicy } from '@/utils/audioOutputSettings'
import { usePlatform } from '@/hooks/usePlatform'
import type { MpvAudioDevice } from '@/types/api'

/** 下拉框仅保留布局约束：配色/边框/焦点态由 index.css 的全局 select 规则统一 */
const selectStyle: React.CSSProperties = {
  minWidth: 0, maxWidth: '100%',
}

const rowStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
  padding: '6px 0', fontSize: 'var(--fs-md)', color: 'var(--text-primary)',
}

const hintStyle: React.CSSProperties = {
  fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', lineHeight: 1.6,
  padding: '6px 0',
}

const checkboxStyle: React.CSSProperties = {
  width: 16, height: 16, accentColor: 'var(--accent)', flexShrink: 0,
}

/** 输出参数双列网格：宽屏两列两行、窄窗自动堆叠 */
const fieldGridStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(380px, 100%), 1fr))',
  gap: '0 20px',
  alignItems: 'center',
}

const fieldRowStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 8,
  padding: '6px 0', fontSize: 'var(--fs-md)', color: 'var(--text-primary)',
  minWidth: 0,
}

const fieldLabelStyle: React.CSSProperties = {
  flex: '0 0 84px',
}

const fieldSelectStyle: React.CSSProperties = {
  ...selectStyle,
  flex: 1,
  width: '100%',
}

export function AudioQualitySection() {
  const audioEngine = useSettingsStore((s) => s.audioEngine)
  const mpvAudioOutput = useSettingsStore((s) => s.mpvAudioOutput)
  const mpvDirectMode = useSettingsStore((s) => s.mpvDirectMode)
  const mpvSpectrumEnabled = useSettingsStore((s) => s.mpvSpectrumEnabled)
  const updateSetting = useSettingsStore((s) => s.updateSetting)
  const eqEnabled = useAudioStore((s) => s.eqEnabled)
  const crossfadeDuration = useAudioStore((s) => s.crossfadeDuration)
  const isPlaying = useAudioStore((s) => s.isPlaying)

  const [devices, setDevices] = React.useState<MpvAudioDevice[]>([])
  const [params, setParams] = React.useState<Record<string, unknown> | null>(null)
  const [notice, setNotice] = React.useState<string | null>(null)
  const [paramsLoaded, setParamsLoaded] = React.useState(false)
  /** 播放中切换输出参数：mpv 需重启进程，期间播放短暂中断 */
  const [switching, setSwitching] = React.useState(false)

  const isMpv = audioEngine === 'mpv'
  const platform = usePlatform()
  const caps = resolveAudioOutputCapabilities(platform)
  const policy = resolveAudioOutputPolicy({
    directMode: mpvDirectMode,
    exclusive: !!mpvAudioOutput.exclusive,
    eqEnabled,
    crossfadeDuration,
    ao: mpvAudioOutput.ao,
    device: mpvAudioOutput.device,
    format: mpvAudioOutput.format,
    samplerate: mpvAudioOutput.samplerate,
    exclusiveSupported: caps.exclusiveSupported,
  })

  // 订阅主进程 mpv 错误（独占失败自动回退提示）
  React.useEffect(() => {
    if (!isMpv) return
    return window.electronAPI?.mpv?.onError?.((message) => {
      if (message.includes('独占') || message.includes('wasapi') || message.includes('audio')) {
        setNotice(message)
      }
    })
  }, [isMpv])

  const refreshDiagnostics = React.useCallback(async () => {
    const api = window.electronAPI?.mpv
    if (!api) return
    try {
      const [list, current] = await Promise.all([api.listAudioDevices(), api.getAudioParams()])
      setDevices(list)
      setParams(current)
    } catch {
      // 主进程尚未就绪时忽略，下次打开设置页可重试
    } finally {
      setParamsLoaded(true)
    }
  }, [])

  React.useEffect(() => {
    if (!isMpv) return
    const api = window.electronAPI?.mpv
    if (!api) return
    let cancelled = false
    Promise.all([api.listAudioDevices(), api.getAudioParams()])
      .then(([list, current]) => {
        if (cancelled) return
        setDevices(list)
        setParams(current)
        setParamsLoaded(true)
      })
      .catch(() => {
        if (!cancelled) setParamsLoaded(true)
      })
    return () => { cancelled = true }
  }, [isMpv])

  const patchOutput = (patch: Partial<typeof mpvAudioOutput>) => {
    updateSetting('mpvAudioOutput', { ...mpvAudioOutput, ...patch })
    // 播放中修改输出参数会重启 mpv 进程（主进程按新参数重载原曲目并恢复进度）：
    // 明确提示「短暂中断后自动恢复」，避免被误判为切换设备后卡停
    if (isPlaying && Object.keys(patch).length > 0) {
      setSwitching(true)
    }
  }

  // 切换提示自动消失：主进程重启 + 重载恢复通常在 1s 内完成
  React.useEffect(() => {
    if (!switching) return
    const timer = setTimeout(() => setSwitching(false), 4000)
    return () => clearTimeout(timer)
  }, [switching])

  const effectiveExclusive = Boolean(policy.output.exclusive)
  const displayNotice = policy.notice ?? notice
  // 设备列表里只有「自动选择」时视为没有可用输出设备（无声卡/耳机未连接）
  const hasOutputDevice = devices.some((d) => d.id !== 'auto')

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <label style={rowStyle}>
        <span style={{ flex: 1 }}>播放引擎</span>
        <select
          aria-label="播放引擎"
          value={audioEngine}
          onChange={(e) => updateSetting('audioEngine', e.target.value === 'legacy' ? 'legacy' : 'mpv')}
          style={{ ...selectStyle, flex: '0 1 380px', width: 380 }}
        >
          <option value="mpv">mpv 独立播放进程（推荐 · 真旁路 / WASAPI 独占）</option>
          <option value="legacy">旧 Web Audio（兼容回退）</option>
        </select>
      </label>
      <div style={hintStyle}>切换播放引擎需重启应用后生效；旧 Web Audio 引擎仅保留用于兼容回退。</div>

      {!isMpv && (
        <div style={hintStyle}>
          旧 Web Audio 引擎无法解码 WMA / APE / DSD(.dsf/.dff) / MKA / WV / AIFF 等格式，
          播放这些文件会提示切换引擎；需要播放请选择 mpv 引擎（内置 ffmpeg 全格式解码）。
        </div>
      )}

      {isMpv && (
        <>
          <label style={{ ...rowStyle, opacity: caps.exclusiveSupported ? 1 : 0.7 }}>
            <input
              type="checkbox"
              checked={caps.exclusiveSupported && mpvDirectMode}
              disabled={!caps.exclusiveSupported}
              onChange={(e) => {
                updateSetting('mpvDirectMode', e.target.checked)
                setNotice(null)
              }}
              style={checkboxStyle}
            />
            <span style={{ flex: 1 }}>直通档（关 EQ + WASAPI 独占，与跨淡出互斥）</span>
          </label>

          <label style={{ ...rowStyle, opacity: mpvDirectMode || !caps.exclusiveSupported ? 0.7 : 1 }}>
            <input
              type="checkbox"
              checked={effectiveExclusive && caps.exclusiveSupported}
              disabled={mpvDirectMode || !caps.exclusiveSupported}
              onChange={(e) => {
                patchOutput({ exclusive: e.target.checked })
                setNotice(null)
              }}
              style={checkboxStyle}
            />
            <span style={{ flex: 1 }}>WASAPI 独占输出（设备不支持时自动回退共享）</span>
          </label>

          {/* 独占/直通档仅 Windows 可用：非 Windows 置灰并写明原因，不留「能勾但无效」的开关 */}
          {!caps.exclusiveSupported && (
            <div style={hintStyle}>{caps.exclusiveHint}</div>
          )}

          {/* 独占 + 输出采样率跟随源：DSD 等超高采样率源大概率独占失败，提前说明回退行为与规避方式 */}
          {effectiveExclusive && caps.exclusiveSupported && !((mpvAudioOutput.samplerate ?? 0) > 0) && (
            <div style={hintStyle}>
              独占模式下输出采样率跟随源：DSD(.dsf/.dff) 解码后常为 352.8kHz 及以上，
              多数设备不支持该采样率，独占打开失败会自动回退共享输出并提示；
              如需保持独占，可在「输出采样率」固定为设备支持的值（如 48000 Hz）。
            </div>
          )}

          {/* 输出参数：宽屏双列并排，减少纵向拉长；窄窗（≤520px 内容宽）自动单列 */}
          <div style={fieldGridStyle}>
            <label style={fieldRowStyle}>
              <span style={fieldLabelStyle}>输出设备</span>
              <select
                aria-label="输出设备"
                value={mpvAudioOutput.device ?? 'auto'}
                onChange={(e) => patchOutput({ device: e.target.value })}
                style={fieldSelectStyle}
              >
                <option value="auto">自动选择</option>
                {devices.map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </select>
            </label>

            <label style={fieldRowStyle}>
              <span style={fieldLabelStyle}>输出驱动</span>
              <select
                aria-label="输出驱动"
                value={mpvAudioOutput.ao ?? 'auto'}
                onChange={(e) => patchOutput({ ao: e.target.value })}
                style={fieldSelectStyle}
              >
                <option value="auto">自动</option>
                {caps.drivers.map((d) => (
                  <option key={d.value} value={d.value}>{d.label}</option>
                ))}
                {/* 平台切换后旧设置可能指向本平台不存在的驱动：保留为可见项，避免下拉变空 */}
                {mpvAudioOutput.ao && mpvAudioOutput.ao !== 'auto'
                  && !caps.drivers.some((d) => d.value === mpvAudioOutput.ao) && (
                  <option value={mpvAudioOutput.ao}>{mpvAudioOutput.ao}（本平台不可用）</option>
                )}
              </select>
            </label>

            <label style={fieldRowStyle}>
              <span style={fieldLabelStyle}>输出位深</span>
              <select
                aria-label="输出位深"
                value={mpvAudioOutput.format ?? ''}
                onChange={(e) => patchOutput({ format: e.target.value })}
                style={fieldSelectStyle}
              >
                <option value="">跟随源（不转换）</option>
                <option value="s16">16 bit integer</option>
                <option value="s24">24 bit integer</option>
                <option value="s32">32 bit integer</option>
                <option value="float">32 bit float</option>
              </select>
            </label>

            <label style={fieldRowStyle}>
              <span style={fieldLabelStyle}>输出采样率</span>
              <select
                aria-label="输出采样率"
                value={String(mpvAudioOutput.samplerate ?? 0)}
                onChange={(e) => patchOutput({ samplerate: Number(e.target.value) })}
                style={fieldSelectStyle}
              >
                <option value="0">跟随源（不重采样）</option>
                <option value="44100">44100 Hz</option>
                <option value="48000">48000 Hz</option>
                <option value="96000">96000 Hz</option>
                <option value="192000">192000 Hz</option>
              </select>
            </label>
          </div>

          <label style={rowStyle}>
            <input
              type="checkbox"
              checked={mpvSpectrumEnabled}
              onChange={(e) => updateSetting('mpvSpectrumEnabled', e.target.checked)}
              style={checkboxStyle}
            />
            <span style={{ flex: 1 }}>实时频谱分析（可视化与桌面背景；关闭后零开销）</span>
          </label>

          {switching && (
            <div
              role="status"
              style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)', lineHeight: 1.6, padding: '4px 0' }}
            >
              正在重启输出并按新参数恢复播放，约 1 秒内自动继续…
            </div>
          )}

          {paramsLoaded && !hasOutputDevice && (
            <div
              role="alert"
              style={{ fontSize: 'var(--fs-xs)', color: 'var(--danger, var(--accent))', lineHeight: 1.6, padding: '4px 0' }}
            >
              未检测到可用的音频输出设备：请检查系统声音输出或耳机/音箱连接，否则播放将无声。
            </div>
          )}

          {displayNotice && (
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--danger, var(--accent))', lineHeight: 1.6, padding: '4px 0' }}>
              {displayNotice}
            </div>
          )}
          <div style={hintStyle}>
            独占/直通档开启时自动关闭 EQ 并禁用跨淡出；EQ 关闭且输出参数跟随源时 <code>af</code> 完全清空，实现真旁路基带直通。
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', paddingTop: 4 }}>
            <button onClick={() => void refreshDiagnostics()} className="glass-btn glass-btn--sm">
              刷新输出诊断
            </button>
            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
              {paramsLoaded
                ? params
                  ? `当前输出：${String(params.samplerate ?? '?')}Hz · ${String(params.format ?? '?')} · ${String(params['channel-count'] ?? '?')}ch`
                  : '当前无播放输出设备（尚未播放或设备不可用）'
                : '点击刷新以读取输出参数'}
            </span>
          </div>
        </>
      )}
    </div>
  )
}

export default AudioQualitySection
