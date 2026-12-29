/**
 * 桌面背景效果切换与跨窗口同步守护
 *
 * 判别力：
 * - 主窗口切换效果 / 柱数 / 强调色后，镜像窗口经 storage 事件实时同步（persist 不跨窗自动水合）
 * - 非法/旧值归一化，与主 store merge 口径一致
 * - 桌面背景插件就地提供 10 种效果选择器，且与「可视化」页共享同一设置
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { useUIStore } from '@/stores/uiStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { FX_LABELS, FX_MODES } from '@/components/views/visualizerFx'
import {
  applyUIStateFromStorage,
  applySettingsStateFromStorage,
  installMirrorStoreSync,
  UI_STORAGE_KEY,
  SETTINGS_STORAGE_KEY,
} from '@/utils/mirrorStoreSync'

const themeView = readFileSync(
  resolve(process.cwd(), 'src/renderer/components/views/ThemeView.tsx'),
  'utf-8',
)
const desktopBgApp = readFileSync(
  resolve(process.cwd(), 'src/renderer/components/DesktopBackgroundApp.tsx'),
  'utf-8',
)

const uiPayload = (state: Record<string, unknown>) => JSON.stringify({ state })
const settingsPayload = (state: Record<string, unknown>) => JSON.stringify({ state })

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('镜像窗口跨窗口持久化同步', () => {
  it('同步效果模式与频谱密度，非法值按主 store 口径归一化', () => {
    applyUIStateFromStorage(uiPayload({ spectrumMode: 'butterfly', spectrumBarCount: 96 }))
    expect(useUIStore.getState().spectrumMode).toBe('butterfly')
    expect(useUIStore.getState().spectrumBarCount).toBe(96)

    applyUIStateFromStorage(uiPayload({ spectrumMode: 'legacy-unknown', spectrumBarCount: 999 }))
    expect(useUIStore.getState().spectrumMode).toBe('particles')
    expect(useUIStore.getState().spectrumBarCount).toBe(128)
  })

  it('损坏或空存储不污染镜像状态', () => {
    useUIStore.setState({ spectrumMode: 'planet', spectrumBarCount: 64 })
    applyUIStateFromStorage(null)
    applyUIStateFromStorage('{bad json')
    applyUIStateFromStorage(uiPayload({ spectrumMode: 'fire', spectrumBarCount: 'oops' }))
    expect(useUIStore.getState().spectrumMode).toBe('fire')
    expect(useUIStore.getState().spectrumBarCount).toBe(64)
  })

  it('同步强调色与减少动态效果，忽略非法主题预设', () => {
    applySettingsStateFromStorage(settingsPayload({
      theme: 'light', themePreset: 'forest', accentColor: '#ff5500', reduceMotion: true,
    }))
    expect(useSettingsStore.getState().theme).toBe('light')
    expect(useSettingsStore.getState().themePreset).toBe('forest')
    expect(useSettingsStore.getState().accentColor).toBe('#ff5500')
    expect(useSettingsStore.getState().reduceMotion).toBe(true)

    applySettingsStateFromStorage(settingsPayload({ themePreset: 'not-a-preset', accentColor: 123 }))
    expect(useSettingsStore.getState().themePreset).toBe('forest')
    expect(useSettingsStore.getState().accentColor).toBe('#ff5500')
  })

  it('仅在镜像窗口监听 storage，并实时应用主窗口写入的效果变更', () => {
    const listeners: Array<(e: StorageEvent) => void> = []
    const fakeWindow = {
      location: { pathname: '/desktop-background.html' },
      addEventListener: (_type: string, cb: (e: StorageEvent) => void) => listeners.push(cb),
      removeEventListener: (_type: string, cb: (e: StorageEvent) => void) => {
        const i = listeners.indexOf(cb)
        if (i >= 0) listeners.splice(i, 1)
      },
    }
    vi.stubGlobal('window', fakeWindow)

    const uninstall = installMirrorStoreSync()
    expect(listeners.length).toBe(1)

    // 主窗口切到「圆环频谱」并写入 localStorage
    useUIStore.getState().setSpectrumMode('circle')
    const stored = uiPayload({ ...useUIStore.getState(), spectrumMode: 'circle' })
    listeners[0]({ key: UI_STORAGE_KEY, newValue: stored } as StorageEvent)
    expect(useUIStore.getState().spectrumMode).toBe('circle')

    // 主窗口改强调色，壁纸层配色同步
    listeners[0]({ key: SETTINGS_STORAGE_KEY, newValue: settingsPayload({ accentColor: '#12ab34' }) } as StorageEvent)
    expect(useSettingsStore.getState().accentColor).toBe('#12ab34')

    // 无关键不触发状态变更
    listeners[0]({ key: 'some-other-key', newValue: uiPayload({ spectrumMode: 'radar' }) } as StorageEvent)
    expect(useUIStore.getState().spectrumMode).toBe('circle')

    uninstall()
    expect(listeners.length).toBe(0)
  })

  it('主窗口不安装 mirror 监听（避免自身写入回声）', () => {
    const listeners: Array<(e: StorageEvent) => void> = []
    vi.stubGlobal('window', {
      location: { pathname: '/index.html' },
      addEventListener: (_t: string, cb: (e: StorageEvent) => void) => listeners.push(cb),
      removeEventListener: () => {},
    })
    const uninstall = installMirrorStoreSync()
    expect(listeners.length).toBe(0)
    uninstall()
  })
})

describe('桌面背景插件效果入口', () => {
  it('个性主题提供包含全部 10 种效果的就地选择器，与可视化页共用 spectrumMode', () => {
    expect(themeView).toContain('aria-label="桌面背景效果"')
    expect(themeView).toContain('onChange={(e) => setSpectrumMode(e.target.value as SpectrumMode)}')
    expect(themeView).toContain('const spectrumMode = useUIStore((s) => s.spectrumMode)')
    // 由 FX_MODES 单一真源驱动全部 10 种效果（FX 特效 + 经典频谱分组）
    expect(themeView).toContain("FX_MODES.filter((m) => FX_LABELS[m].group === 'fx')")
    expect(themeView).toContain("FX_MODES.filter((m) => FX_LABELS[m].group === 'classic')")
    expect(themeView).toContain('FX_LABELS[m].label')
    expect(FX_MODES.length).toBe(Object.keys(FX_LABELS).length)
  })

  it('桌面背景窗口挂载跨窗口同步，并使用共享频谱密度', () => {
    expect(desktopBgApp).toContain('useMirrorStoreSync()')
    expect(desktopBgApp).toContain('const spectrumBarCount = useUIStore((s) => s.spectrumBarCount)')
    expect(desktopBgApp).toContain('barCount={spectrumBarCount}')
    expect(desktopBgApp).toContain('FX_LABELS[spectrumMode]?.label')
  })
})
