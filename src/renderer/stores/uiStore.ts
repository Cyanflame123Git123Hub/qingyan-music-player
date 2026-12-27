/**
 * Zustand Store - UI 状态
 */

import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { LibraryFilter } from '@/utils/libraryFilter'
import { EMPTY_FILTER } from '@/utils/libraryFilter'
import { createStoreStorage } from '@/utils/storeStorage'
import type { Song } from '@/types'

export type ViewKey = 'center' | 'diary' | 'player' | 'playlist' | 'library' | 'album' | 'settings' | 'lyrics' | 'covers' | 'visualizer' | 'about' | 'theme'
/**
 * 可视化效果模式（visualizerFx 引擎的 10 种效果：7 种 FX + 3 种经典频谱重建）。
 * T12 重建 bars/wave/circle 引擎后，这三者重新成为合法模式；持久化值可直接复用，
 * normalizeSpectrumMode 只兑底其它未知值。
 */
export type SpectrumMode =
  | 'particles' | 'waterfall' | 'planet' | 'fire' | 'butterfly' | 'radar' | 'clock'
  | 'bars' | 'wave' | 'circle'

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
  /** T12：经典频谱柱数/列密度（bars/wave/circle 共用，设置聚合持久化） */
  spectrumBarCount: number

  // 布局
  sidebarWidth: number
  playerCollapsed: boolean
  audioError: string | null
  /** 普通操作成功提示（与 audioError 互斥，避免错误/成功 Toast 重叠） */
  infoMessage: string | null

  // 音乐库详细筛选（T15）：视图级状态，跨视图切换保留、不持久化到磁盘
  libraryFilter: LibraryFilter
  /** 双击 .lrc 但无同名音频时，歌词页的只读预览路径（纯运行时，不持久化） */
  previewLyricPath: string | null
  /**
   * 歌词页临时聚焦的歌曲：右键菜单「查看歌词」设定，仅影响歌词页展示，不改变播放。
   * null = 跟随当前播放曲目。
   */
  lyricFocusSong: Song | null
  /**
   * L7：歌词小窗（右键「查看歌词」就地预览，不切页）。
   * null = 关闭；打开期间不改动 activeTab，关闭即清理。
   */
  lyricPreview: { song: Song; x: number; y: number } | null
  /**
   * L7：歌词页分段 tab 覆盖（歌词库 / 歌词卡 / 歌词）；null = 跟随播放态自动。
   * 由小窗「在歌词页打开 / 去关联歌词」或歌词页内手动点击分段设置，离开歌词页时清空。
   */
  lyricTabOverride: 'lyrics' | 'library' | 'cards' | null
  /** 歌词库独立搜索词（纯运行时，不与音乐库 searchQuery 串用） */
  lyricLibraryQuery: string
  /** 歌词小窗「去关联歌词」带入的目标歌曲 ID；歌词库据此临时切全部并定位高亮，消费后清空 */
  lyricLibraryTargetSongId: string | null
  /**
   * 定位当前播放歌曲的请求计数（单调递增，纯运行时）。
   * 点击底部播放器封面时递增：切到音乐库并驱动 LibraryView 滚动到当前歌曲行。
   */
  locateCurrentSongRequest: number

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
  setSpectrumBarCount: (n: number) => void
  setSpectrumImmersiveEnabled: (enabled: boolean) => void
  dismissSpectrumHint: () => void
  /** 关闭画布渲染层诊断块（持久化） */
  dismissCanvasDiag: () => void
  pushAudioError: (message: string) => void
  clearAudioError: () => void
  pushInfoMessage: (message: string) => void
  clearInfoMessage: () => void
  /** 设置音乐库详细筛选（T15）：patch 合并，传 EMPTY_FILTER 语义可经 reset 重置 */
  setLibraryFilter: (patch: Partial<LibraryFilter>) => void
  resetLibraryFilter: () => void
  setPreviewLyricPath: (path: string | null) => void
  setLyricFocusSong: (song: Song | null) => void
  /** L7：打开 / 关闭歌词小窗（传入 null 关闭） */
  setLyricPreview: (preview: { song: Song; x: number; y: number } | null) => void
  /** L7：设置歌词页分段 tab 覆盖（null 恢复跟随播放态自动） */
  setLyricTabOverride: (tab: 'lyrics' | 'library' | 'cards' | null) => void
  setLyricLibraryQuery: (query: string) => void
  setLyricLibraryTargetSongId: (songId: string | null) => void
  /** 请求定位到音乐库中当前播放歌曲（同时切到音乐库视图） */
  requestLocateCurrentSong: () => void
}

const SPECTRUM_MODES: SpectrumMode[] = ['particles', 'waterfall', 'planet', 'fire', 'butterfly', 'radar', 'clock', 'bars', 'wave', 'circle']

/** 旧版模式 → 新版映射（localStorage 迁移兜底：旧持久化值不再属于新联合类型） */
export function normalizeSpectrumMode(v: unknown): SpectrumMode {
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
      spectrumBarCount: 64,
      sidebarWidth: 200,
      audioError: null,
      infoMessage: null,
      libraryFilter: EMPTY_FILTER,
      previewLyricPath: null,
      lyricFocusSong: null,
      lyricPreview: null,
      lyricTabOverride: null,
      lyricLibraryQuery: '',
      lyricLibraryTargetSongId: null,
      locateCurrentSongRequest: 0,

      setTab: (tab) => set({ activeTab: tab }),

      requestLocateCurrentSong: () =>
        set((s) => ({ activeTab: 'library', locateCurrentSongRequest: s.locateCurrentSongRequest + 1 })),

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

      setSpectrumBarCount: (n) => set({ spectrumBarCount: Math.max(16, Math.min(128, Math.round(n) || 64)) }),

      dismissSpectrumHint: () => set({ spectrumHintDismissed: true }),

      dismissCanvasDiag: () => set({ canvasDiagDismissed: true }),

      pushAudioError: (message) => set({ audioError: message, infoMessage: null }),

      clearAudioError: () => set({ audioError: null }),

      pushInfoMessage: (message) => set({ infoMessage: message, audioError: null }),

      clearInfoMessage: () => set({ infoMessage: null }),

      setLibraryFilter: (patch) =>
        set((s) => ({ libraryFilter: { ...s.libraryFilter, ...patch } })),

      resetLibraryFilter: () => set({ libraryFilter: EMPTY_FILTER }),

      setPreviewLyricPath: (previewLyricPath) => set({ previewLyricPath }),

      setLyricFocusSong: (lyricFocusSong) => set({ lyricFocusSong }),

      setLyricPreview: (lyricPreview) => set({ lyricPreview }),

      setLyricTabOverride: (lyricTabOverride) => set({ lyricTabOverride }),

      setLyricLibraryQuery: (lyricLibraryQuery) => set({ lyricLibraryQuery }),

      setLyricLibraryTargetSongId: (lyricLibraryTargetSongId) => set({ lyricLibraryTargetSongId }),
    }),
    {
      name: 'qingyan-ui',
      storage: createStoreStorage(),
      partialize: (s) => ({
        spectrumMode: s.spectrumMode,
        spectrumHintDismissed: s.spectrumHintDismissed,
        miniWindowPos: s.miniWindowPos,
        playerCollapsed: s.playerCollapsed,
        canvasDiagDismissed: s.canvasDiagDismissed,
        spectrumBarCount: s.spectrumBarCount,
      }),
      // miniWindowVisible 已改为纯运行时镜像（主进程为真相源，启动问询 + 广播纠正）：
      // 旧版本曾把它写入磁盘，rehydrate 时会把过期的 true 带回来导致「切换无反应」，
      // 故 merge 时强制归零，旧持久化键自然废弃
      merge: (persisted, current) => {
        const merged = { ...current, ...((persisted ?? {}) as Partial<UIStore>) }
        // 旧持久化 spectrumMode（bars/wave/circle）归一化到新版 7 模式，非法值回落默认
        merged.spectrumMode = normalizeSpectrumMode(merged.spectrumMode)
        // T12 经典频谱柱数：旧数据缺该字段时回落默认 64，非整数/越界收敛到 16-128
        merged.spectrumBarCount =
          typeof merged.spectrumBarCount === 'number' && Number.isFinite(merged.spectrumBarCount)
            ? Math.max(16, Math.min(128, Math.round(merged.spectrumBarCount)))
            : 64
        // miniWindowVisible 纯运行时镜像（主进程为真相源，启动问询 + 广播纠正）：
        // 旧版本曾把它写入磁盘，rehydrate 时把过期 true 带回来会导致「切换无反应」，强制归零
        merged.miniWindowVisible = false
        return merged
      },
    }
  )
)
