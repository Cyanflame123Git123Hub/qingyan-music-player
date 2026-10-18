/**
 * Zustand Store - 设置状态
 */

import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { AppSettings, ThemeMode } from '@/types'

interface SettingsStore extends AppSettings {
  // Actions
  setTheme: (theme: ThemeMode) => void
  setAccentColor: (color: string) => void
  setLanguage: (language: 'zh-CN' | 'en-US') => void
  setMusicFolders: (folders: string[]) => void
  updateSetting: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void
  resetSettings: () => void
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
      }),
    }
  )
)
