/**
 * ThemeView - 个性主题页（独立导航）
 *
 * 页面结构（按使用频率与语义分区，避免单一长卡片堆叠）：
 * - 页头：标题 + 主题配置导入 / 导出（首屏直达，不再埋在设置项中间）
 * - 主题外观：主题模式 / 主题预设 / 强调色 / 字体大小
 * - 显示设置 / 背景与动效：双栏自适应布局（可视化背景与沉浸模式收口于显示设置）
 * - 应用品牌：应用名称 / 推荐图标 / 上传图标 / 一键恢复默认
 */

import { useEffect, useState } from 'react'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUIStore, type SpectrumMode } from '@/stores/uiStore'
import { FX_LABELS, FX_MODES } from '@/components/views/visualizerFx'
import { THEME_PRESETS, ACCENT_SWATCHES } from '@/theme/presets'
import { FONT_BASE, FONT_MIN, FONT_MAX, FONT_STEP, clampFontSize } from '@/theme/fontScale'
import { sanitizeImportedTheme } from '@/theme/themeImport'
import { PRESET_BRAND_ICONS, renderPresetIconDataUrl, type PresetBrandIcon } from '@/utils/presetBrandIcons'
import type { BrandingShortcutResult } from '@/types/api'
import { Icon } from '@/components/Icon'
import { pageContainerStyle } from '@/components/layout/pageLayout'

/** P6：浏览器模式（无 Electron 桥）下桌面专属功能守卫，点击给出就地提示而非报错 */
function desktopOnly(setter: (msg: string) => void): boolean {
  if (!window.electronAPI) {
    setter('该功能仅在桌面应用中可用')
    return false
  }
  return true
}

interface AppInfo {
  version: string
  name: string
}

export function ThemeView() {
  const theme = useSettingsStore((s) => s.theme)
  const setTheme = useSettingsStore((s) => s.setTheme)
  const themePreset = useSettingsStore((s) => s.themePreset)
  const accentColor = useSettingsStore((s) => s.accentColor)
  const setAccentColor = useSettingsStore((s) => s.setAccentColor)
  const dynamicBackgroundEnabled = useSettingsStore((s) => s.dynamicBackgroundEnabled)
  const dynBgBlur = useSettingsStore((s) => s.dynBgBlur)
  const dynBgBrightness = useSettingsStore((s) => s.dynBgBrightness)
  const dynBgTransitionMs = useSettingsStore((s) => s.dynBgTransitionMs)
  const dynBgEffect = useSettingsStore((s) => s.dynBgEffect)
  const dynBgPulse = useSettingsStore((s) => s.dynBgPulse)
  const spectrumBackgroundEnabled = useSettingsStore((s) => s.spectrumBackgroundEnabled)
  const reduceMotion = useSettingsStore((s) => s.reduceMotion)
  const desktopBackgroundEnabled = useSettingsStore((s) => s.desktopBackgroundEnabled)
  // 极简模式（与标题栏按钮同源，设置页提供同等入口）
  const simpleMode = useSettingsStore((s) => s.simpleMode)
  const baseFontSize = useSettingsStore((s) => s.baseFontSize)
  const updateSetting = useSettingsStore((s) => s.updateSetting)
  /** 全屏沉浸模式为运行时开关，不持久化（避免刷新后误入沉浸层） */
  const spectrumImmersiveEnabled = useUIStore((s) => s.spectrumImmersiveEnabled)
  const setSpectrumImmersiveEnabled = useUIStore((s) => s.setSpectrumImmersiveEnabled)
  /** 桌面背景效果：与「可视化」页共用同一持久化设置，切换后壁纸层实时同步 */
  const spectrumMode = useUIStore((s) => s.spectrumMode)
  const setSpectrumMode = useUIStore((s) => s.setSpectrumMode)

  // ===== 品牌自定义（安装后）：应用名 / 图标 / 快捷方式 =====
  const [branding, setBrandingState] = useState<{ appName?: string; iconPath?: string; presetId?: string } | null>(null)
  const [brandNameDraft, setBrandNameDraft] = useState('')
  const [brandMsg, setBrandMsg] = useState<string | null>(null)
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  /** 正在应用的推荐图标 id：异步渲染/写盘期间禁用重复点击，避免状态竞态与画面抖动 */
  const [presetBusyId, setPresetBusyId] = useState<string | null>(null)
  /** 手动重建快捷方式：忙态 + 逐目标结果（桌面 / 开始菜单 / 任务栏固定） */
  const [shortcutRebuild, setShortcutRebuild] = useState<{ busy: boolean; result: BrandingShortcutResult | null }>({
    busy: false,
    result: null,
  })

  useEffect(() => {
    let cancelled = false
    void window.electronAPI?.getBranding?.()?.then((b) => {
      if (cancelled) return
      setBrandingState(b)
      setBrandNameDraft(b.appName ?? '')
    })?.catch(() => {})
    void window.electronAPI?.getAppInfo?.()?.then((info) => {
      if (!cancelled) setAppInfo(info)
    })?.catch(() => {})
    return () => { cancelled = true }
  }, [])

  const refreshAppInfo = () => {
    void window.electronAPI?.getAppInfo?.()?.then((info) => setAppInfo(info))?.catch(() => {})
  }

  /** 快捷方式写入可能部分失败，按主进程真实结果反馈，避免虚假"已更新" */
  const formatBrandResult = (
    res: { error?: string; shortcut?: { ok: boolean; updated: string[]; failed: Array<{ label: string; reason: string }> } },
    okMsg: string,
  ): string => {
    if (res.error) return res.error
    const sc = res.shortcut
    if (!sc || sc.ok) return okMsg
    const detail = sc.failed.map((f) => `${f.label}(${f.reason})`).join('、')
    return sc.updated.length === 0
      ? `已保存，但快捷方式未能更新：${detail}；应用名/图标已在标题栏、托盘与任务栏图标生效`
      : `已保存，但 ${sc.failed.length} 处快捷方式未能更新：${detail}；其余已生效`
  }

  const handleSaveBrandName = async () => {
    if (!desktopOnly(setBrandMsg)) return
    setBrandMsg(null)
    const res = await window.electronAPI.setBranding({ appName: brandNameDraft.trim() || null })
    setBrandingState(res)
    setBrandMsg(formatBrandResult(res, '已保存：桌面/开始菜单快捷方式已更新；任务栏已取消旧固定项并固定新快捷方式'))
    refreshAppInfo()
  }

  const handlePickPresetIcon = async (preset: PresetBrandIcon) => {
    if (!desktopOnly(setBrandMsg)) return
    if (presetBusyId) return
    setBrandMsg(null)
    setPresetBusyId(preset.id)
    try {
      let dataUrl: string
      try {
        dataUrl = await renderPresetIconDataUrl(preset)
      } catch {
        setBrandMsg(`「${preset.label}」图标加载失败，请稍后重试`)
        return
      }
      if (!dataUrl) {
        setBrandMsg('预设图标渲染失败')
        return
      }
      const res = await window.electronAPI.setBranding({ iconDataUrl: dataUrl, presetId: preset.id })
      setBrandingState(res)
      setBrandMsg(formatBrandResult(res, `已应用「${preset.label}」图标：通知栏、任务栏与快捷方式已同步`))
    } catch {
      setBrandMsg('图标应用失败，请稍后重试')
    } finally {
      setPresetBusyId(null)
    }
  }

  const handlePickBrandIcon = async () => {
    if (!desktopOnly(setBrandMsg)) return
    setBrandMsg(null)
    const paths = await window.electronAPI.openFiles(undefined, { '图标': ['ico', 'png'] })
    if (paths.length === 0) return
    const res = await window.electronAPI.setBranding({ iconPath: paths[0] })
    setBrandingState(res)
    setBrandMsg(formatBrandResult(res, '图标已更新：通知栏与主窗口任务栏即时生效；桌面/开始菜单/任务栏固定项图标已同步'))
  }

  const handleResetBrandingName = async () => {
    if (!desktopOnly(setBrandMsg)) return
    setBrandMsg(null)
    const res = await window.electronAPI.resetBrandingName()
    setBrandingState(res)
    setBrandNameDraft('')
    setBrandMsg(formatBrandResult(res, '已恢复默认应用名称，快捷方式名称已还原'))
    refreshAppInfo()
  }

  const handleResetBrandingIcon = async () => {
    if (!desktopOnly(setBrandMsg)) return
    setBrandMsg(null)
    const res = await window.electronAPI.resetBrandingIcon()
    setBrandingState(res)
    setBrandMsg(formatBrandResult(res, '已恢复默认图标，快捷方式图标已还原'))
    refreshAppInfo()
  }

  /**
   * 手动重建桌面 / 开始菜单 / 任务栏固定入口。
   * 主进程会先删除旧名 .lnk 再按当前品牌名与图标补写新入口，并逐目标回报结果，
   * 避免出现「旧入口被删掉、新入口没创建成功」却没有任何提示的情况。
   */
  const handleRebuildShortcuts = async () => {
    if (!desktopOnly(setBrandMsg)) return
    if (shortcutRebuild.busy) return
    setShortcutRebuild({ busy: true, result: null })
    try {
      const result = await window.electronAPI.rebuildBrandingShortcuts()
      setShortcutRebuild({ busy: false, result })
    } catch {
      setShortcutRebuild({ busy: false, result: { ok: false, updated: [], removed: [], failed: [], targets: [] } })
      setBrandMsg('重建快捷方式失败，请稍后重试')
    }
  }

  // ── 主题预设 & accent ──
  const handlePresetSelect = (id: import('@/types').ThemePreset) => {
    updateSetting('themePreset', id)
    const meta = THEME_PRESETS.find((p) => p.id === id)
    if (meta) setAccentColor(meta.accent)
  }

  // ── 主题导入 / 导出 ──
  const [themeImportMsg, setThemeImportMsg] = useState<string | null>(null)
  const handleExportTheme = () => {
    const s = useSettingsStore.getState()
    const data = JSON.stringify({
      theme: s.theme,
      themePreset: s.themePreset,
      accentColor: s.accentColor,
      dynBgBlur: s.dynBgBlur,
      dynBgBrightness: s.dynBgBrightness,
      dynBgTransitionMs: s.dynBgTransitionMs,
      dynBgEffect: s.dynBgEffect,
      dynBgPulse: s.dynBgPulse,
    }, null, 2)
    const blob = new Blob([data], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'theme-settings.json'
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleImportTheme = () => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.json,application/json'
    input.onchange = async () => {
      const file = input.files?.[0]
      if (!file) return
      try {
        const text = await file.text()
        const data = JSON.parse(text) as Record<string, unknown>
        const { patch, skipped } = sanitizeImportedTheme(data)
        const s = useSettingsStore.getState()
        if (patch.theme !== undefined) s.updateSetting('theme', patch.theme)
        if (patch.themePreset !== undefined) s.updateSetting('themePreset', patch.themePreset)
        if (patch.accentColor !== undefined) s.setAccentColor(patch.accentColor)
        if (patch.dynBgBlur !== undefined) s.updateSetting('dynBgBlur', patch.dynBgBlur)
        if (patch.dynBgBrightness !== undefined) s.updateSetting('dynBgBrightness', patch.dynBgBrightness)
        if (patch.dynBgTransitionMs !== undefined) s.updateSetting('dynBgTransitionMs', patch.dynBgTransitionMs)
        if (patch.dynBgEffect !== undefined) s.updateSetting('dynBgEffect', patch.dynBgEffect)
        if (patch.dynBgPulse !== undefined) s.updateSetting('dynBgPulse', patch.dynBgPulse)
        setThemeImportMsg(
          skipped.length > 0 ? `已导入（跳过非法项：${skipped.join('、')}）` : '主题导入成功',
        )
      } catch {
        setThemeImportMsg('导入失败：无效的主题文件')
      }
    }
    input.click()
  }

  const h3Style: React.CSSProperties = {
    fontSize: 'var(--fs-lg)', fontWeight: 600, color: 'var(--text-primary)',
    display: 'flex', alignItems: 'center', gap: 8, margin: '0 0 10px',
  }
  const cardStyle: React.CSSProperties = {
    background: 'var(--glass-base)',
    border: '1px solid var(--border-subtle)',
    borderRadius: 10,
    padding: 14,
  }
  const subLabelStyle: React.CSSProperties = {
    fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginBottom: 6,
  }
  const rowStyle: React.CSSProperties = {
    display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, cursor: 'pointer',
  }
  const checkboxStyle: React.CSSProperties = {
    width: 16, height: 16, accentColor: 'var(--accent)', flexShrink: 0,
  }
  const actionBtnStyle: React.CSSProperties = {
    display: 'inline-flex', alignItems: 'center', gap: 5,
  }

  const activePreset = PRESET_BRAND_ICONS.find((p) => p.id === branding?.presetId) ?? null
  const brandMsgIsError = !!brandMsg && /失败|未能更新|仅支持|过长|不能包含|保留名|点号结尾/.test(brandMsg)

  return (
    <div style={{ ...pageContainerStyle, gap: 14 }}>
      {/* 页头：标题 + 主题配置导入导出（提升到首屏顶部，避免埋在一堆设置项中间） */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <h2 aria-label="个性主题" style={{ fontSize: 'var(--fs-2xl)', fontWeight: 700, color: 'var(--text-primary)', margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
          <Icon name="Palette" size="md" style={{ color: 'var(--accent)' }} />
          个性主题
        </h2>
        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={handleImportTheme}
            className="glass-btn glass-btn--sm"
            style={actionBtnStyle}
            title="从 JSON 文件导入主题配置"
          >
            <Icon name="Upload" size="xs" /> 导入主题
          </button>
          <button
            type="button"
            onClick={handleExportTheme}
            className="glass-btn glass-btn--sm"
            style={actionBtnStyle}
            title="导出当前主题配置为 JSON"
          >
            <Icon name="Download" size="xs" /> 导出主题
          </button>
        </div>
      </div>
      {themeImportMsg && (
        <div
          role="status"
          style={{
            display: 'flex', alignItems: 'center', gap: 6, padding: '6px 10px', borderRadius: 8,
            background: 'var(--glass-base)', border: '1px solid var(--border-subtle)',
            fontSize: 'var(--fs-xs)',
            color: themeImportMsg.includes('失败') || themeImportMsg.includes('非法') ? 'var(--danger)' : 'var(--accent)',
          }}
        >
          <Icon name="Info" size="xs" style={{ flexShrink: 0 }} />
          {themeImportMsg}
        </div>
      )}

      {/* 主题外观：颜色与明暗模式集中呈现 */}
      <section style={cardStyle}>
        <h3 style={h3Style}>
          <Icon name="Palette" size="sm" style={{ color: 'var(--accent)' }} /> 主题外观
        </h3>

        {/* 主题模式三态 */}
        <div style={subLabelStyle}>主题模式</div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          <button onClick={() => setTheme('dark')} className={theme === 'dark' ? 'glass-btn glass-btn--accent' : 'glass-btn'}>暗色</button>
          <button onClick={() => setTheme('light')} className={theme === 'light' ? 'glass-btn glass-btn--accent' : 'glass-btn'}>亮色</button>
          <button onClick={() => setTheme('system')} className={theme === 'system' ? 'glass-btn glass-btn--accent' : 'glass-btn'}>跟随系统</button>
        </div>

        {/* 主题预设 */}
        <div style={subLabelStyle}>主题预设</div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          {THEME_PRESETS.map((p) => (
            <button
              key={p.id}
              onClick={() => handlePresetSelect(p.id)}
              className={themePreset === p.id ? 'glass-btn glass-btn--accent' : 'glass-btn'}
              style={{ display: 'flex', alignItems: 'center', gap: 6 }}
            >
              <span style={{
                width: 14, height: 14, borderRadius: '50%', background: p.accent, flexShrink: 0,
                border: themePreset === p.id ? '2px solid var(--text-on-accent, #fff)' : '1px solid var(--border-subtle)',
              }} />
              {p.name}
            </button>
          ))}
        </div>

        {/* 强调色板 */}
        <div style={subLabelStyle}>强调色</div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          {ACCENT_SWATCHES.map((c) => (
            <button
              key={c}
              onClick={() => setAccentColor(c)}
              style={{
                width: 24, height: 24, borderRadius: 6, background: c, cursor: 'pointer',
                border: accentColor === c ? '2px solid var(--text-on-accent, #fff)' : '1px solid var(--border-subtle)',
                outline: accentColor === c ? '2px solid var(--accent)' : 'none', outlineOffset: 2,
              }}
              title={c}
            />
          ))}
          <label style={{
            display: 'flex', alignItems: 'center', gap: 4,
            fontSize: 'var(--fs-xs)', color: 'var(--text-muted)',
            border: '1px dashed var(--border-subtle)', borderRadius: 6, padding: '2px 8px', cursor: 'pointer',
          }}>
            <input
              type="color"
              value={accentColor}
              onChange={(e) => setAccentColor(e.target.value)}
              style={{ width: 18, height: 18, border: 'none', background: 'transparent', cursor: 'pointer', padding: 0 }}
            />
            自定义
          </label>
        </div>

        {/* 字体大小（与颜色/预设同属主题外观设定） */}
        <div style={{ marginTop: 16 }}>
          <div style={subLabelStyle}>字体大小（{FONT_MIN}–{FONT_MAX}px，基准 {FONT_BASE}px）</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <input
              type="range" min={FONT_MIN} max={FONT_MAX} step={1}
              value={baseFontSize}
              aria-label="字体大小"
              onChange={(e) => updateSetting('baseFontSize', Number(e.target.value))}
              style={{ flex: '1 1 120px', minWidth: 100, accentColor: 'var(--accent)' }}
            />
            <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', minWidth: 40, textAlign: 'right', fontFamily: 'var(--font-mono)' }}>
              {baseFontSize}px
            </span>
            <button
              onClick={() => updateSetting('baseFontSize', clampFontSize(baseFontSize - FONT_STEP))}
              disabled={baseFontSize <= FONT_MIN}
              className="glass-btn glass-btn--sm"
              title={`减小 ${FONT_STEP}px`}
              aria-label="减小字体"
            >−{FONT_STEP}</button>
            <button
              onClick={() => updateSetting('baseFontSize', clampFontSize(baseFontSize + FONT_STEP))}
              disabled={baseFontSize >= FONT_MAX}
              className="glass-btn glass-btn--sm"
              title={`增大 ${FONT_STEP}px`}
              aria-label="增大字体"
            >+{FONT_STEP}</button>
            <button
              onClick={() => updateSetting('baseFontSize', FONT_BASE)}
              disabled={baseFontSize === FONT_BASE}
              className="glass-btn glass-btn--sm"
              title={`恢复默认 ${FONT_BASE}px`}
            >重置</button>
          </div>
          {/* 实时预览样张：正文 / 辅助 / 标题三档随调节即时缩放 */}
          <div style={{
            marginTop: 8, padding: '8px 12px', borderRadius: 6,
            background: 'var(--glass-base)', border: '1px solid var(--border-subtle)',
            display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: 8,
          }}>
            <span style={{ fontSize: 'var(--fs-md)', color: 'var(--text-primary)' }}>正文预览 青焰音乐日记</span>
            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>辅助文本 11px 基准</span>
            <span style={{ fontSize: 'var(--fs-xl)', color: 'var(--accent)', fontWeight: 600 }}>标题 18px 基准</span>
          </div>
        </div>
      </section>

      {/* 显示设置 / 背景与动效：双栏自适应布局，窄屏自动回落单栏 */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 14, alignItems: 'start' }}>
        <section style={cardStyle}>
          <h3 style={h3Style}>
            <Icon name="Monitor" size="sm" style={{ color: 'var(--accent)' }} /> 显示设置
          </h3>

          <label style={{ ...rowStyle, marginBottom: 0 }}>
            <input
              type="checkbox" checked={reduceMotion}
              onChange={(e) => updateSetting('reduceMotion', e.target.checked)}
              style={checkboxStyle}
            />
            <span style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-md)', flex: 1, minWidth: 0, lineHeight: 1.5 }}>
              减少动态效果（关闭界面动画与律动；默认跟随系统「动画效果」设置）
            </span>
          </label>

          <label style={{ ...rowStyle, marginBottom: 0, marginTop: 10 }}>
            <input
              type="checkbox" checked={simpleMode}
              onChange={(e) => updateSetting('simpleMode', e.target.checked)}
              style={checkboxStyle}
            />
            <span style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-md)', flex: 1, minWidth: 0, lineHeight: 1.5 }}>
              极简模式（主界面只保留歌曲列表与底部播放栏，隐藏侧边栏 / 筛选条 / 背景动效；也可在标题栏一键切换）
            </span>
          </label>

          {/* 从可视化页移入的两项显示设置（与可视化效果/密度分离，统一在此管理） */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 14 }}>
            <label style={{
              display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 10, cursor: 'pointer',
              background: spectrumBackgroundEnabled ? 'var(--accent-light)' : 'var(--glass-base)',
              border: `1px solid ${spectrumBackgroundEnabled ? 'var(--border-accent)' : 'var(--border-subtle)'}`,
            }}>
              <input
                type="checkbox" checked={spectrumBackgroundEnabled}
                onChange={(e) => updateSetting('spectrumBackgroundEnabled', e.target.checked)}
                style={checkboxStyle}
              />
              <span style={{ flex: 1, fontSize: 'var(--fs-sm)', color: 'var(--text-primary)' }}>
                <strong>把可视化作为任意页面背景</strong>
                <span style={{ display: 'block', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', lineHeight: 1.5 }}>
                  开启后，实时频谱以半透明背景层铺满整个应用（所有页面通用），颜色跟随主题强调色；可视化页大画布自动隐藏，避免重复渲染。
                </span>
              </span>
              <Icon name={spectrumBackgroundEnabled ? 'Check' : 'X'} size="sm" />
            </label>

            {/* 全屏沉浸模式（运行时开关，不持久化，避免刷新后误入沉浸层） */}
            <label style={{
              display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 10, cursor: 'pointer',
              background: spectrumImmersiveEnabled ? 'var(--accent-light)' : 'var(--glass-base)',
              border: `1px solid ${spectrumImmersiveEnabled ? 'var(--border-accent)' : 'var(--border-subtle)'}`,
            }}>
              <input
                type="checkbox" checked={spectrumImmersiveEnabled}
                onChange={(e) => setSpectrumImmersiveEnabled(e.target.checked)}
                style={checkboxStyle}
              />
              <span style={{ flex: 1, fontSize: 'var(--fs-sm)', color: 'var(--text-primary)' }}>
                <strong>全屏沉浸模式</strong>
                <span style={{ display: 'block', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', lineHeight: 1.5 }}>
                  开启后隐藏所有应用 UI，仅保留全幅频谱画布与轻量控制层（Esc 退出）；关闭则恢复常规界面。
                </span>
              </span>
              <Icon name={spectrumImmersiveEnabled ? 'Check' : 'X'} size="sm" />
            </label>
          </div>
        </section>

        <section style={cardStyle}>
          <h3 style={h3Style}>
            <Icon name="Sparkles" size="sm" style={{ color: 'var(--accent)' }} /> 背景与动效
          </h3>

          <label style={rowStyle}>
            <input
              type="checkbox" checked={dynamicBackgroundEnabled}
              onChange={(e) => updateSetting('dynamicBackgroundEnabled', e.target.checked)}
              style={checkboxStyle}
            />
            <span style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-md)', flex: 1, minWidth: 0, lineHeight: 1.5 }}>
              动态背景（播放时将当前歌曲封面作为应用背景）
            </span>
          </label>

          {/* 动态背景参数（仅在启用时展开） */}
          {dynamicBackgroundEnabled && (
            <div style={{
              display: 'flex', flexDirection: 'column', gap: 10,
              padding: '10px 12px', borderRadius: 6,
              background: 'var(--glass-base)', border: '1px solid var(--border-subtle)', marginBottom: 12,
            }}>
              <div>
                <div style={subLabelStyle}>效果模式</div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {([
                    { id: 'blur', label: '模糊' },
                    { id: 'clear', label: '清晰压暗' },
                    { id: 'gradient', label: '渐变' },
                  ] as const).map((m) => (
                    <button
                      key={m.id}
                      onClick={() => updateSetting('dynBgEffect', m.id)}
                      className={dynBgEffect === m.id ? 'glass-btn glass-btn--sm glass-btn--accent' : 'glass-btn glass-btn--sm'}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', minWidth: 48 }}>模糊量</span>
                <input type="range" min={0} max={60} step={2} value={dynBgBlur}
                  onChange={(e) => updateSetting('dynBgBlur', parseInt(e.target.value))}
                  style={{ flex: 1, minWidth: 80, accentColor: 'var(--accent)' }} />
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', minWidth: 28, textAlign: 'right' }}>{dynBgBlur}px</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', minWidth: 48 }}>亮度</span>
                <input type="range" min={0.3} max={1.2} step={0.05} value={dynBgBrightness}
                  onChange={(e) => updateSetting('dynBgBrightness', parseFloat(e.target.value))}
                  style={{ flex: 1, minWidth: 80, accentColor: 'var(--accent)' }} />
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', minWidth: 28, textAlign: 'right' }}>{Math.round(dynBgBrightness * 100)}%</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', minWidth: 48 }}>过渡时长</span>
                <input type="range" min={400} max={1500} step={100} value={dynBgTransitionMs}
                  onChange={(e) => updateSetting('dynBgTransitionMs', parseInt(e.target.value))}
                  style={{ flex: 1, minWidth: 80, accentColor: 'var(--accent)' }} />
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', minWidth: 28, textAlign: 'right' }}>{dynBgTransitionMs}ms</span>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input type="checkbox" checked={dynBgPulse}
                  onChange={(e) => updateSetting('dynBgPulse', e.target.checked)}
                  style={checkboxStyle} />
                <span style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-md)', flex: 1, minWidth: 0, lineHeight: 1.5 }}>音频律动（低频驱动呼吸缩放）</span>
              </label>
            </div>
          )}

          <label style={{ ...rowStyle, marginBottom: 0, opacity: window.electronAPI ? 1 : 0.55 }}>
            <input
              type="checkbox" checked={desktopBackgroundEnabled} disabled={!window.electronAPI}
              onChange={(e) => {
                updateSetting('desktopBackgroundEnabled', e.target.checked)
                window.electronAPI?.setDesktopBackgroundEnabled(e.target.checked)
              }}
              style={checkboxStyle}
            />
            <span style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-md)', flex: 1, minWidth: 0, lineHeight: 1.5 }}>
              桌面背景插件（系统级桌面层：频谱 + 歌词铺在壁纸层，鼠标完全穿透、不抢焦点，不遮挡其他软件；需在「音质与输出」开启实时频谱分析）
            </span>
          </label>

          {/* 桌面层不接收鼠标事件，无法双击画布切换效果：在此提供就地切换，与「可视化」页实时同步 */}
          {desktopBackgroundEnabled && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', paddingLeft: 24 }}>
              <label htmlFor="desktop-bg-effect" style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
                桌面背景效果
              </label>
              <select
                id="desktop-bg-effect"
                aria-label="桌面背景效果"
                value={spectrumMode}
                onChange={(e) => setSpectrumMode(e.target.value as SpectrumMode)}
                style={{ flex: '0 1 220px', minWidth: 0, maxWidth: '100%' }}
              >
                <optgroup label="FX 特效">
                  {FX_MODES.filter((m) => FX_LABELS[m].group === 'fx').map((m) => (
                    <option key={m} value={m}>{FX_LABELS[m].label}</option>
                  ))}
                </optgroup>
                <optgroup label="经典频谱">
                  {FX_MODES.filter((m) => FX_LABELS[m].group === 'classic').map((m) => (
                    <option key={m} value={m}>{FX_LABELS[m].label}</option>
                  ))}
                </optgroup>
              </select>
              <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', lineHeight: 1.5 }}>
                壁纸层鼠标穿透，无法直接点击画布切换；也可在「可视化」页切换，效果实时同步
              </span>
            </div>
          )}
        </section>
      </div>

      {/* 应用品牌（原「设置 → 应用品牌」） */}
      <section style={cardStyle}>
        <h3 style={h3Style}>
          <Icon name="Monitor" size="sm" style={{ color: 'var(--accent)' }} /> 应用品牌
        </h3>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input
              value={brandNameDraft}
              onChange={(e) => setBrandNameDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void handleSaveBrandName() }}
              placeholder="自定义应用名（留空恢复默认）"
              maxLength={60}
              aria-label="自定义应用名"
              style={{
                flex: 1, minWidth: 0, background: 'var(--glass-strong)',
                border: '1px solid var(--border-subtle)', borderRadius: 8,
                padding: '7px 10px', color: 'var(--text-primary)', fontSize: 'var(--fs-md)', outline: 'none',
              }}
            />
            <button
              onClick={() => void handleSaveBrandName()}
              style={{
                background: 'var(--accent)', border: 'none', color: 'var(--text-on-accent)',
                borderRadius: 8, padding: '7px 16px', fontSize: 'var(--fs-md)',
                fontWeight: 600, cursor: 'pointer', flexShrink: 0,
              }}
            >
              保存名称
            </button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>系统推荐图标（点击即应用）</div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              {PRESET_BRAND_ICONS.map((p) => {
                const active = branding?.presetId === p.id
                // 只有正在应用的那一个进入忙态：此前把整组图标一起 disabled + opacity 0.6，
                // 点任意一个都会让其它图标同时变暗再恢复，看起来就是「点了另一个也跟着闪」
                const busy = presetBusyId === p.id
                const isImagePreset = Boolean(p.imageUrl)
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => void handlePickPresetIcon(p)}
                    disabled={busy}
                    aria-busy={busy}
                    title={`应用${p.label}图标`}
                    aria-label={`应用${p.label}图标`}
                    aria-pressed={active}
                    style={{
                      width: 38, height: 38, borderRadius: 9, cursor: busy ? 'wait' : 'pointer',
                      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                      fontSize: 'var(--fs-xl)', lineHeight: 1, color: '#fff',
                      padding: isImagePreset ? 0 : undefined,
                      overflow: isImagePreset ? 'hidden' : undefined,
                      background: isImagePreset
                        ? 'transparent'
                        : `linear-gradient(135deg, ${p.bgFrom}, ${p.bgTo})`,
                      // 固定 1px 边框宽度：激活态改用外扩 ring（不影响布局），避免切换时图标内容 1px 抖动
                      border: '1px solid var(--border-subtle)',
                      boxShadow: active
                        ? '0 0 0 2px var(--accent), 0 0 0 4px var(--accent-light)'
                        : busy
                          ? '0 0 0 2px var(--accent-light)'
                          : '0 0 0 1px transparent',
                      transition: 'box-shadow var(--transition-fast)',
                    }}
                  >
                    {isImagePreset ? (
                      <img
                        src={p.imageUrl}
                        alt=""
                        draggable={false}
                        style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                      />
                    ) : p.emoji}
                  </button>
                )
              })}
            </div>
            {/* 当前图标状态固定占位：切换前后高度不变，避免状态文字出现/消失造成跳动 */}
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', minHeight: 18, lineHeight: '18px' }}>
              {branding?.iconPath
                ? (activePreset ? `当前：系统推荐图标「${activePreset.label}」` : '当前：上传的自定义图标')
                : '当前：默认图标'}
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <button onClick={() => void handlePickBrandIcon()} className="glass-btn">
                上传自定义图标（.ico / .png）
              </button>
              <button onClick={() => void handleResetBrandingName()} className="glass-btn">
                恢复默认名称
              </button>
              <button onClick={() => void handleResetBrandingIcon()} className="glass-btn">
                恢复默认图标
              </button>
            </div>
          </div>

          {/* 快捷方式入口：显式重建（删除旧名入口 → 按当前品牌名与图标补写新入口） */}
          <div style={{
            display: 'flex', flexDirection: 'column', gap: 6,
            paddingTop: 10, borderTop: '1px solid var(--border-subtle)',
          }}>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>桌面与开始菜单快捷方式</div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <button
                onClick={() => void handleRebuildShortcuts()}
                className="glass-btn"
                disabled={shortcutRebuild.busy}
                title="先删除旧名称的桌面/开始菜单入口，再按当前应用名与图标创建新入口"
              >
                {shortcutRebuild.busy ? '重建中…' : '重建快捷方式'}
              </button>
              <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', lineHeight: 1.5 }}>
                保存名称或图标后若入口未出现，可点此显式重建（逐项显示桌面/开始菜单结果）
              </span>
            </div>
            {shortcutRebuild.result && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 'var(--fs-xs)' }}>
                {shortcutRebuild.result.targets && shortcutRebuild.result.targets.length > 0 ? (
                  shortcutRebuild.result.targets.map((t) => (
                    <div key={t.label} style={{ color: t.ok ? 'var(--text-secondary)' : 'var(--danger)' }}>
                      {t.ok ? '✅' : '⚠️'} {t.label}：{t.detail}
                    </div>
                  ))
                ) : (
                  <div style={{ color: 'var(--text-secondary)' }}>
                    已处理 {shortcutRebuild.result.updated.length} 个入口
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 品牌结果区预留固定行高，提示出现/消失不推动下方说明文本 */}
          <div style={{ fontSize: 'var(--fs-xs)', minHeight: 18, lineHeight: '18px', color: brandMsgIsError ? 'var(--danger)' : 'var(--accent)' }}>
            {brandMsg ?? ''}
          </div>

          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', lineHeight: 1.6 }}>
            · 名称生效范围：标题栏、主窗口 OS 标题、通知栏（托盘）提示、桌面与开始菜单快捷方式（含安装器子目录，旧名入口同步清理）<br />
            · 图标生效范围：通知栏（24×24 PNG）、主窗口任务栏、桌面/开始菜单/任务栏固定项快捷方式（PNG 自动转多尺寸 ICO）<br />
            · 任务栏固定项：先取消旧固定项，再固定新快捷方式，避免旧项残留；若 Explorer 缓存未刷新，可右键桌面「刷新」或注销重登<br />
            · 当前应用名：{(appInfo?.name || '青焰音乐日记')} {appInfo ? `v${appInfo.version}` : ''}<br />
            · 安装前自定义：构建时传 --app-name="名称" --app-icon=图标.ico 或 .png（仅改品牌展示名、安装侧栏文字与图标，不改系统层）<br />
            · 品牌与系统层分离：可执行文件名、安装目录、文件关联、默认应用列表与卸载项固定为 MusicPlayer，不随自定义品牌名变化；一键恢复默认会清空名称、图标与快捷方式残留，回落「{appInfo?.name || '青焰音乐日记'}」
          </div>
        </div>
      </section>
    </div>
  )
}

export default ThemeView
