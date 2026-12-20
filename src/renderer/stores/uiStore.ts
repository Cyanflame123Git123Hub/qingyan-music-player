/**
 * Zustand Store - UI 状态
 */

import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export type ViewKey = 'diary' | 'player' | 'playlist' | 'library' | 'settings' | 'lyrics' | 'covers' | 'visualizer'
/**
 * 可视化效果模式（visualizerFx 引擎的 7 种效果）。
 * 旧版曾为 'bars' | 'wave' | 'circle'（低可见度已废弃）；迁移兼容见 UIStore.merge。
 */
export type SpectrumMode =
  | 'particles' | 'waterfall' | 'planet' | 'fire' | 'butterfly' | 'radar' | 'clock'

interface UIStore {
  // 导航
  activeTab: ViewKey | null
  sidebarCollapsed: boolean
  searchQuery: string
  miniWindowVisible: boolean
  /** 迷你窗口最后保存的屏幕坐标 */
  miniWindowPos: { x: number; y: number }
  spectrumMode: SpectrumMode
  spectrumHintDismissed: boolean
  /** 可视化全屏沉浸模式：隐藏应用 UI，仅保留背景化频谱画布 */
  spectrumImmersiveEnabled: boolean
  /** 画布渲染层诊断块是否已被用户关闭（持久化）；关闭后不再显示该诊断卡 */
  canvasDiagDismissed: boolean

  // 布局
  sidebarWidth: number
  playerCollapsed: boolean
  audioError: string | null

  // Actions
  setTab: (tab: ViewKey) => void
  toggleSidebar: () => void
  collapseSidebar: () => void
  expandSidebar: () => void
  togglePlayerCollapsed: () => void
  setSearchQuery: (query: string) => void
  clearSearch: () => void
  setMiniWindowVisible: (visible: boolean) => void
  setMiniWindowPos: (pos: { x: number; y: number }) => void
  setSpectrumMode: (mode: SpectrumMode) => void
  cycleSpectrumMode: () => void
  setSpectrumImmersiveEnabled: (enabled: boolean) => void
  dismissSpectrumHint: () => void
  /** 关闭画布渲染层诊断块（持久化） */
  dismissCanvasDiag: () => void
  pushAudioError: (message: string) => void
  clearAudioError: () => void
}

const SPECTRUM_MODES: SpectrumMode[] = ['particles', 'waterfall', 'planet', 'fire', 'butterfly', 'radar', 'clock']

/** 旧版模式 → 新版映射（localStorage 迁移兜底：旧持久化值不再属于新联合类型） */
export function normalizeSpectrumMode(v: unknown): SpectrumMode {
  if (v === 'bars' || v === 'wave') return 'particles'
  if (v === 'circle') return 'radar'
  if (SPECTRUM_MODES.includes(v as SpectrumMode)) return v as SpectrumMode
  return 'particles'
}

export const useUIStore = create<UIStore>()(
  persist(
    (set) => ({
      // 日记为默认首页（用户设定）：未选择过视图时落在 diary
      activeTab: 'diary',
      sidebarCollapsed: false,
      playerCollapsed: false,
      searchQuery: '',
      miniWindowVisible: false,
      miniWindowPos: { x: 0, y: 0 },
      spectrumMode: 'particles',
      spectrumHintDismissed: false,
      spectrumImmersiveEnabled: false,
      canvasDiagDismissed: false,
      sidebarWidth: 240,
      audioError: null,

      setTab: (tab) => set({ activeTab: tab }),

      toggleSidebar: () =>
        set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),

      collapseSidebar: () => set({ sidebarCollapsed: true }),

      expandSidebar: () => set({ sidebarCollapsed: false }),

      togglePlayerCollapsed: () => set((s) => ({ playerCollapsed: !s.playerCollapsed })),

      setSearchQuery: (searchQuery) => set({ searchQuery }),

      clearSearch: () => set({ searchQuery: '' }),

      setMiniWindowVisible: (miniWindowVisible) => set({ miniWindowVisible }),

      setMiniWindowPos: (miniWindowPos) => set({ miniWindowPos }),

      setSpectrumMode: (spectrumMode) => set({ spectrumMode }),

      cycleSpectrumMode: () =>
        set((s) => {
          const idx = SPECTRUM_MODES.indexOf(s.spectrumMode)
          const next = SPECTRUM_MODES[(idx + 1) % SPECTRUM_MODES.length]
          return { spectrumMode: next, spectrumHintDismissed: true }
        }),

      setSpectrumImmersiveEnabled: (spectrumImmersiveEnabled) => set({ spectrumImmersiveEnabled }),

      dismissSpectrumHint: () => set({ spectrumHintDismissed: true }),

      dismissCanvasDiag: () => set({ canvasDiagDismissed: true }),

      pushAudioError: (message) => set({ audioError: message }),

      clearAudioError: () => set({ audioError: null }),
    }),
    {
      name: 'qingyan-ui',
      partialize: (s) => ({
        spectrumMode: s.spectrumMode,
        spectrumHintDismissed: s.spectrumHintDismissed,
        miniWindowPos: s.miniWindowPos,
        playerCollapsed: s.playerCollapsed,
        canvasDiagDismissed: s.canvasDiagDismissed,
      }),
      // miniWindowVisible 已改为纯运行时镜像（主进程为真相源，启动问询 + 广播纠正）：
      // 旧版本曾把它写入磁盘，rehydrate 时会把过期的 true 带回来导致「切换无反应」，
      // 故 merge 时强制归零，旧持久化键自然废弃
      merge: (persisted, current) => {
        const merged = { ...current, ...((persisted ?? {}) as Partial<UIStore>) }
        // 旧持久化 spectrumMode（bars/wave/circle）归一化到新版 7 模式，非法值回落默认
        merged.spectrumMode = normalizeSpectrumMode(merged.spectrumMode)
        // miniWindowVisible 纯运行时镜像（主进程为真相源，启动问询 + 广播纠正）：
        // 旧版本曾把它写入磁盘，rehydrate 时把过期 true 带回来会导致「切换无反应」，强制归零
        merged.miniWindowVisible = false
        return merged
      },
    }
  )
)
