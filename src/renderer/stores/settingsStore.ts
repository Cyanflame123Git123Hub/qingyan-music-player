/**
 * Zustand Store - 设置状态
 */

import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { AppSettings, ThemeMode } from '@/types'
import { clampFontSize } from '@/theme/fontScale'
import { DEFAULT_LIBRARY_COLUMNS, normalizeLibraryColumns } from '@/utils/libraryColumns'
import { normalizeLibrarySort } from '@/utils/librarySort'

interface SettingsStore extends AppSettings {
  // Actions
  setTheme: (theme: ThemeMode) => void
  setAccentColor: (color: string) => void
  setLanguage: (language: 'zh-CN' | 'en-US') => void
  setMusicFolders: (folders: string[]) => void
  updateSetting: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void
  resetSettings: () => void
}

/** 首次运行默认跟随系统「动画效果」设置；之后由设置页开关持久化覆盖 */
function getSystemReduceMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false
}

/** 签约到期提醒天数：仅接受有限数字，取整并钳位 1-90，非法 / 缺省回落 7 天 */
function clampRemindDays(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(1, Math.min(90, Math.round(v))) : 7
}

const defaultSettings: AppSettings = {
  theme: 'dark',
  themePreset: 'default',
  accentColor: '#6c5ce7',
  language: 'zh-CN',
  rememberLastPosition: true,
  musicFolders: [],
  volume: 0.8,
  globalShortcuts: {},
  dynamicBackgroundEnabled: true,
  dynBgBlur: 40,
  dynBgBrightness: 0.55,
  dynBgTransitionMs: 800,
  dynBgEffect: 'blur',
  dynBgPulse: false,
  spectrumBackgroundEnabled: true,
  desktopBackgroundEnabled: false,
  autoBackupEnabled: false,
  autoBackupIntervalDays: 7,
  baseFontSize: 13,
  reduceMotion: getSystemReduceMotion(),
  showWelcome: true,
  showUsageTips: true,
  audioEngine: 'mpv',
  mpvAudioOutput: {},
  mpvDirectMode: false,
  mpvSpectrumEnabled: true,
  libraryColumns: [...DEFAULT_LIBRARY_COLUMNS],
  librarySort: { key: 'title', dir: 'asc' },
  simpleMode: false,
  // 更新提醒默认关闭：不主动联网（隐私承诺「默认不联网」）；开启后仅启动检查一次并提示，不下载
  updateReminderEnabled: false,
  /** 签约到期提醒提前天数（默认 7 天） */
  contractRemindDays: 7,
}

export const useSettingsStore = create<SettingsStore>()(
  persist(
    (set) => ({
      ...defaultSettings,

      setTheme: (theme) => set({ theme }),

      setAccentColor: (accentColor) => set({ accentColor }),

      setLanguage: (language) => set({ language }),

      setMusicFolders: (musicFolders) => set({ musicFolders }),

      updateSetting: (key, value) => set({ [key]: value }),

      resetSettings: () => set({ ...defaultSettings }),
    }),
    {
      name: 'qingyan-settings',
      partialize: (s) => ({
        theme: s.theme,
        themePreset: s.themePreset,
        accentColor: s.accentColor,
        language: s.language,
        musicFolders: s.musicFolders,
        volume: s.volume,
        globalShortcuts: s.globalShortcuts,
        rememberLastPosition: s.rememberLastPosition,
        dynamicBackgroundEnabled: s.dynamicBackgroundEnabled,
        dynBgBlur: s.dynBgBlur,
        dynBgBrightness: s.dynBgBrightness,
        dynBgTransitionMs: s.dynBgTransitionMs,
        dynBgEffect: s.dynBgEffect,
        dynBgPulse: s.dynBgPulse,
        spectrumBackgroundEnabled: s.spectrumBackgroundEnabled,
        desktopBackgroundEnabled: s.desktopBackgroundEnabled,
        autoBackupEnabled: s.autoBackupEnabled,
        autoBackupIntervalDays: s.autoBackupIntervalDays,
        baseFontSize: s.baseFontSize,
        reduceMotion: s.reduceMotion,
        showWelcome: s.showWelcome,
        showUsageTips: s.showUsageTips,
        audioEngine: s.audioEngine,
        mpvAudioOutput: s.mpvAudioOutput,
        mpvDirectMode: s.mpvDirectMode,
        mpvSpectrumEnabled: s.mpvSpectrumEnabled,
        libraryColumns: s.libraryColumns,
        librarySort: s.librarySort,
        simpleMode: s.simpleMode,
        updateReminderEnabled: s.updateReminderEnabled,
        contractRemindDays: s.contractRemindDays,
        userProfile: s.userProfile,
        customGreeting: s.customGreeting,
      }),
      // 旧持久化数据缺少 autoBackup*/baseFontSize 字段：rehydrate 时补齐默认值，避免 undefined 污染
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<AppSettings>
        return {
          ...current,
          ...saved,
          // 频谱背景总开关：旧数据缺该字段或手改成非 boolean 时回落默认值，避免 undefined 污染
          spectrumBackgroundEnabled:
            typeof saved.spectrumBackgroundEnabled === 'boolean'
              ? saved.spectrumBackgroundEnabled
              : current.spectrumBackgroundEnabled,
          desktopBackgroundEnabled:
            typeof saved.desktopBackgroundEnabled === 'boolean'
              ? saved.desktopBackgroundEnabled
              : current.desktopBackgroundEnabled,
          autoBackupEnabled: typeof saved.autoBackupEnabled === 'boolean' ? saved.autoBackupEnabled : current.autoBackupEnabled,
          autoBackupIntervalDays: typeof saved.autoBackupIntervalDays === 'number' ? saved.autoBackupIntervalDays : current.autoBackupIntervalDays,
          // 旧数据无该字段时保留 current（= 本次启动读取到的系统偏好）
          reduceMotion: typeof saved.reduceMotion === 'boolean' ? saved.reduceMotion : current.reduceMotion,
          // 旧数据无 showWelcome 时保留默认 true（旧版本无此开关，行为不变）
          showWelcome: typeof saved.showWelcome === 'boolean' ? saved.showWelcome : current.showWelcome,
          // 旧数据无 showUsageTips 时保留默认 true（首次升级后弹出一次独立提示小窗）
          showUsageTips: typeof saved.showUsageTips === 'boolean' ? saved.showUsageTips : current.showUsageTips,
          // 字号钳位 10-20 并取整：手改 localStorage / 旧版本数据的非法值一律收敛到合法区间
          baseFontSize: clampFontSize(saved.baseFontSize),
          // E2：旧持久化数据缺音质字段时补默认值，非法值收敛（R14 白名单式：
          // 未来新增引擎只需扩展该白名单，避免旧实现 `=== 'legacy' ? ... : 'mpv'` 吞掉新值）
          audioEngine: saved.audioEngine === 'legacy' || saved.audioEngine === 'mpv' ? saved.audioEngine : 'mpv',
          mpvAudioOutput: saved.mpvAudioOutput && typeof saved.mpvAudioOutput === 'object'
            ? saved.mpvAudioOutput : current.mpvAudioOutput,
          mpvDirectMode: typeof saved.mpvDirectMode === 'boolean' ? saved.mpvDirectMode : current.mpvDirectMode,
          mpvSpectrumEnabled: typeof saved.mpvSpectrumEnabled === 'boolean'
            ? saved.mpvSpectrumEnabled : current.mpvSpectrumEnabled,
          // B-3：旧数据无列配置时用默认列；有则以清洗结果为准（非法键/重复项在此收敛）
          libraryColumns: normalizeLibraryColumns(saved.libraryColumns),
          // R9：排序偏好旧数据缺失 / 非法值收敛到默认标题升序
          librarySort: normalizeLibrarySort(saved.librarySort),
          simpleMode: typeof saved.simpleMode === 'boolean' ? saved.simpleMode : current.simpleMode,
          // 旧数据无该字段时默认关闭（不主动联网）
          updateReminderEnabled:
            typeof saved.updateReminderEnabled === 'boolean'
              ? saved.updateReminderEnabled
              : current.updateReminderEnabled,
          // 手改 localStorage / 旧数据非法值收敛到 1-90 整数
          contractRemindDays: clampRemindDays(saved.contractRemindDays),
          // 旧数据无 userProfile 时保留 undefined（未完成引导）
          userProfile: saved.userProfile,
          // 旧数据无 customGreeting 时保留空字符串（用默认问候语）
          customGreeting: typeof saved.customGreeting === 'string' ? saved.customGreeting : '',
        }
      },
    }
  )
)
