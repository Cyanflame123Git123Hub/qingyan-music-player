/**
 * Zustand Store - UI 状态
 */

import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { LibraryFilter } from '@/utils/libraryFilter'
import { EMPTY_FILTER } from '@/utils/libraryFilter'
import { createStoreStorage } from '@/utils/storeStorage'
import type { Song, AutoUpdateState, UpdateCheckResult } from '@/types'

/** 签约到期提醒扫描结果（App 顶部横幅消费；expiringCount / expiredCount 为条目数，songs 为命中歌曲去重列表） */
export type ContractAlerts = { expiringCount: number; expiredCount: number; songs: Song[] }

/**
 * 两次扫描结果是否等价（计数 + 命中歌曲 id 序列）。
 * 用于 setContractAlerts：快照未变化时不重置 contractAlertDismissed，
 * 否则任意曲库写入（改歌词、保存歌曲）重扫后会把用户已关闭的横幅重新刷出来。
 */
function isSameContractAlerts(a: ContractAlerts | null, b: ContractAlerts | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (a.expiringCount !== b.expiringCount || a.expiredCount !== b.expiredCount) return false
  if (a.songs.length !== b.songs.length) return false
  for (let i = 0; i < a.songs.length; i++) {
    if (a.songs[i].id !== b.songs[i].id) return false
  }
  return true
}

/** 自动更新初始状态：默认未启用（disabled），与主进程默认关闭口径一致 */
const INITIAL_AUTO_UPDATE_STATE: AutoUpdateState = {
  status: 'disabled',
  currentVersion: '',
  disabledReason: '自动更新尚未初始化',
}

/** 两次自动更新状态是否完全等价（用于 setAutoUpdate 去重，避免重复推送触发渲染与重置关闭态） */
function isSameAutoUpdateState(a: AutoUpdateState, b: AutoUpdateState): boolean {
  return (
    a.status === b.status &&
    a.currentVersion === b.currentVersion &&
    a.version === b.version &&
    a.percent === b.percent &&
    a.transferred === b.transferred &&
    a.total === b.total &&
    a.error === b.error &&
    a.disabledReason === b.disabledReason
  )
}

export type ViewKey = 'diary' | 'player' | 'lyrics' | 'playlist' | 'album' | 'library' | 'artist' | 'visualizer' | 'covers' | 'profile' | 'theme' | 'settings' | 'help' | 'about'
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
   * 全局歌曲编辑目标（纯运行时，不持久化）：
   * 非音乐库页面（播放页 / 专辑页 / 歌单页 / 全局右键）通过 SongContextMenu 打开歌曲详情后，
   * 详情内「编辑歌曲」缺少局部 onEdit 时回退到这里，由 Shell 挂载的全局编辑面板承接。
   */
  globalEditSong: Song | null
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
  /**
   * 签约到期提醒（纯运行时，不持久化）：App 挂载 / 曲库变化 / 提醒天数变化时扫描
   * 全部 licensingContracts，命中的歌曲 + 临期/过期条目数；null = 无提醒或已关闭。
   */
  contractAlerts: ContractAlerts | null
  /** 本会话内用户关闭了到期横幅（纯运行时，不持久化） */
  contractAlertDismissed: boolean
  /** 横幅「查看」待打开详情的歌曲 id（LibraryView 打开详情后清空；纯运行时） */
  contractAlertTargetSongId: string | null
  /** 自动更新状态（纯运行时，不持久化；默认 disabled，由 useAutoUpdate 订阅主进程推送） */
  autoUpdate: AutoUpdateState
  /** 本会话内用户关闭了更新横幅（新版本号变化时重新允许展示；纯运行时） */
  autoUpdateDismissed: boolean
  /** 手动链路（自动更新未启用）的更新提醒结果：仅 update-available 时写入（纯运行时） */
  updateNotice: UpdateCheckResult | null
  /** 本会话内用户关闭了手动链路的新版本提醒横幅（同版本重复写入不重置；纯运行时） */
  updateNoticeDismissed: boolean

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
  /** 打开全局歌曲编辑面板（局部 onEdit 缺失时的统一回退入口） */
  requestGlobalEdit: (song: Song) => void
  /** 关闭全局歌曲编辑面板 */
  clearGlobalEdit: () => void
  /** L7：打开 / 关闭歌词小窗（传入 null 关闭） */
  setLyricPreview: (preview: { song: Song; x: number; y: number } | null) => void
  /** L7：设置歌词页分段 tab 覆盖（null 恢复跟随播放态自动） */
  setLyricTabOverride: (tab: 'lyrics' | 'library' | 'cards' | null) => void
  setLyricLibraryQuery: (query: string) => void
  setLyricLibraryTargetSongId: (songId: string | null) => void
  /** 写入签约到期提醒扫描结果（null = 无到期/临期，清除横幅；结果与上次等价时不重置关闭状态） */
  setContractAlerts: (alerts: ContractAlerts | null) => void
  /** 关闭本会话到期横幅（纯运行时，不持久化） */
  dismissContractAlert: () => void
  /** 横幅「查看」：切到音乐库并请求打开首个命中歌曲的详情 */
  openContractAlertSong: () => void
  /** LibraryView 消费完待打开歌曲后清空 */
  clearContractAlertTarget: () => void
  /** 请求定位到音乐库中当前播放歌曲（同时切到音乐库视图） */
  requestLocateCurrentSong: () => void
  /** 写入自动更新状态（等价状态不重写；新版本出现时重置横幅关闭态） */
  setAutoUpdate: (state: AutoUpdateState) => void
  /** 关闭本会话更新横幅（纯运行时，不持久化） */
  dismissAutoUpdate: () => void
  /** 写入手动链路更新提醒结果（非 update-available 视为清除；同版本不重置关闭态，新版本号重置） */
  setUpdateNotice: (result: UpdateCheckResult | null) => void
  /** 关闭本会话手动链路新版本提醒横幅（纯运行时） */
  dismissUpdateNotice: () => void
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
      globalEditSong: null,
      lyricPreview: null,
      lyricTabOverride: null,
      lyricLibraryQuery: '',
      lyricLibraryTargetSongId: null,
      locateCurrentSongRequest: 0,

      contractAlerts: null,
      contractAlertDismissed: false,
      contractAlertTargetSongId: null,

      autoUpdate: INITIAL_AUTO_UPDATE_STATE,
      autoUpdateDismissed: false,
      updateNotice: null,
      updateNoticeDismissed: false,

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

      requestGlobalEdit: (globalEditSong) => set({ globalEditSong }),

      clearGlobalEdit: () => set({ globalEditSong: null }),

      setLyricPreview: (lyricPreview) => set({ lyricPreview }),

      setLyricTabOverride: (lyricTabOverride) => set({ lyricTabOverride }),

      setLyricLibraryQuery: (lyricLibraryQuery) => set({ lyricLibraryQuery }),

      setLyricLibraryTargetSongId: (lyricLibraryTargetSongId) => set({ lyricLibraryTargetSongId }),

      setContractAlerts: (contractAlerts) =>
        set((s) => {
          // 快照等价（曲库写了无关字段 / 重复扫描）：保持原样，不把已关闭的横幅重新打开
          if (isSameContractAlerts(s.contractAlerts, contractAlerts)) return {}
          // 提醒内容实际变化（新增临期/过期、或由有到无）：允许横幅重新出现
          return { contractAlerts, contractAlertDismissed: false }
        }),

      dismissContractAlert: () => set({ contractAlertDismissed: true }),

      openContractAlertSong: () =>
        set((s) => ({
          activeTab: 'library',
          // 首个命中歌曲：跳转后由 LibraryView 打开其详情（详情内含版权与签约状态）
          contractAlertTargetSongId: s.contractAlerts?.songs[0]?.id ?? null,
        })),

      clearContractAlertTarget: () => set({ contractAlertTargetSongId: null }),

      setAutoUpdate: (autoUpdate) =>
        set((s) => {
          // 进度 / 状态等价：保持原对象与关闭态，避免重复推送触发重渲染
          if (isSameAutoUpdateState(s.autoUpdate, autoUpdate)) return {}
          // 出现新的目标版本号时，允许已经关闭过的更新横幅重新展示
          const versionChanged = autoUpdate.version !== s.autoUpdate.version
          // 下载完成是更强的可操作信号：即使此前关闭过 available 横幅，也重新展示「重启并安装」提醒
          const justDownloaded = autoUpdate.status === 'downloaded' && s.autoUpdate.status !== 'downloaded'
          return {
            autoUpdate,
            autoUpdateDismissed: versionChanged || justDownloaded ? false : s.autoUpdateDismissed,
          }
        }),

      dismissAutoUpdate: () => set({ autoUpdateDismissed: true }),

      setUpdateNotice: (result) =>
        set((s) => {
          if (!result || result.status !== 'update-available') {
            // 已是空态时不写新对象（提醒关闭时每次挂载都会调用本方法）
            if (!s.updateNotice && !s.updateNoticeDismissed) return {}
            return { updateNotice: null, updateNoticeDismissed: false }
          }
          const same =
            s.updateNotice?.status === 'update-available' &&
            s.updateNotice.latestVersion === result.latestVersion &&
            s.updateNotice.currentVersion === result.currentVersion
          return {
            updateNotice: result,
            updateNoticeDismissed: same ? s.updateNoticeDismissed : false,
          }
        }),

      dismissUpdateNotice: () => set({ updateNoticeDismissed: true }),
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
