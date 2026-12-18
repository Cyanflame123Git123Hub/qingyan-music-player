/**
 * Zustand Store - UI 状态
 */

import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export type ViewKey = 'diary' | 'player' | 'playlist' | 'library' | 'settings' | 'lyrics' | 'covers' | 'visualizer'
export type SpectrumMode = 'bars' | 'wave' | 'circle'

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
  dismissSpectrumHint: () => void
  pushAudioError: (message: string) => void
  clearAudioError: () => void
}

const SPECTRUM_MODES: SpectrumMode[] = ['bars', 'wave', 'circle']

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
      spectrumMode: 'bars',
      spectrumHintDismissed: false,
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

      dismissSpectrumHint: () => set({ spectrumHintDismissed: true }),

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
      }),
      // miniWindowVisible 已改为纯运行时镜像（主进程为真相源，启动问询 + 广播纠正）：
      // 旧版本曾把它写入磁盘，rehydrate 时会把过期的 true 带回来导致「切换无反应」，
      // 故 merge 时强制归零，旧持久化键自然废弃
      merge: (persisted, current) => ({
        ...current,
        ...((persisted ?? {}) as Partial<UIStore>),
        miniWindowVisible: false,
      }),
    }
  )
)
