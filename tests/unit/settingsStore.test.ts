/**
 * useSettingsStore 单元测试
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { useSettingsStore } from '@/stores/settingsStore'

/** 重置设置到默认值，并清空持久化存储 */
function resetStore(): void {
  localStorage.clear()
  useSettingsStore.getState().resetSettings()
}

describe('useSettingsStore', () => {
  beforeEach(() => {
    resetStore()
  })

  afterEach(() => {
    localStorage.clear()
  })

  describe('默认值', () => {
    it('应提供正确的默认设置', () => {
      const s = useSettingsStore.getState()
      expect(s.theme).toBe('dark')
      // 默认与主题预设 default 的 accent 一致（#6c5ce7）
      expect(s.accentColor).toBe('#6c5ce7')
      expect(s.language).toBe('zh-CN')
      expect(s.volume).toBe(0.8)
      expect(s.musicFolders).toEqual([])
      expect(s.globalShortcuts).toEqual({})
      expect(s.rememberLastPosition).toBe(true)
      expect(s.dynamicBackgroundEnabled).toBe(true)
      expect(s.themePreset).toBe('default')
      expect(s.dynBgBlur).toBe(40)
      expect(s.dynBgBrightness).toBe(0.55)
      expect(s.dynBgTransitionMs).toBe(800)
      expect(s.dynBgEffect).toBe('blur')
      expect(s.dynBgPulse).toBe(false)
      expect(s.spectrumBackgroundEnabled).toBe(true)
      expect(s.autoBackupEnabled).toBe(false)
      expect(s.autoBackupIntervalDays).toBe(7)
      expect(s.updateReminderEnabled).toBe(false)
      expect(s.baseFontSize).toBe(13)
    })
  })

  describe('字体大小（baseFontSize）', () => {
    it('updateSetting 可更新基准字号并随 partialize 持久化', () => {
      useSettingsStore.getState().updateSetting('baseFontSize', 18)
      expect(useSettingsStore.getState().baseFontSize).toBe(18)
      const raw = localStorage.getItem('qingyan-settings')
      expect(raw).toBeTruthy()
      expect(JSON.parse(raw as string).state.baseFontSize).toBe(18)
    })
  })

  describe('动态背景开关', () => {
    it('updateSetting 可关闭/开启动态背景', () => {
      useSettingsStore.getState().updateSetting('dynamicBackgroundEnabled', false)
      expect(useSettingsStore.getState().dynamicBackgroundEnabled).toBe(false)
      useSettingsStore.getState().updateSetting('dynamicBackgroundEnabled', true)
      expect(useSettingsStore.getState().dynamicBackgroundEnabled).toBe(true)
    })
  })

  describe('频谱背景开关', () => {
    it('updateSetting 可关闭/开启频谱背景', () => {
      useSettingsStore.getState().updateSetting('spectrumBackgroundEnabled', false)
      expect(useSettingsStore.getState().spectrumBackgroundEnabled).toBe(false)
      useSettingsStore.getState().updateSetting('spectrumBackgroundEnabled', true)
      expect(useSettingsStore.getState().spectrumBackgroundEnabled).toBe(true)
    })
  })

  describe('Set 方法', () => {
    it('setTheme 切换主题', () => {
      useSettingsStore.getState().setTheme('light')
      expect(useSettingsStore.getState().theme).toBe('light')
    })

    it('setAccentColor 更新强调色', () => {
      useSettingsStore.getState().setAccentColor('#ff0000')
      expect(useSettingsStore.getState().accentColor).toBe('#ff0000')
    })

    it('setLanguage 切换语言', () => {
      useSettingsStore.getState().setLanguage('en-US')
      expect(useSettingsStore.getState().language).toBe('en-US')
    })

    it('setMusicFolders 替换音乐文件夹列表', () => {
      useSettingsStore.getState().setMusicFolders(['C:\\Music', 'D:\\Songs'])
      expect(useSettingsStore.getState().musicFolders).toEqual(['C:\\Music', 'D:\\Songs'])
    })
  })

  describe('updateSetting', () => {
    it('可更新任意设置键', () => {
      useSettingsStore.getState().updateSetting('volume', 0.3)
      const s = useSettingsStore.getState()
      expect(s.volume).toBe(0.3)
    })

    it('可更新 globalShortcuts', () => {
      useSettingsStore.getState().updateSetting('globalShortcuts', { playPause: 'Space' })
      expect(useSettingsStore.getState().globalShortcuts).toEqual({ playPause: 'Space' })
    })
  })

  describe('resetSettings', () => {
    it('应把被修改的设置恢复为默认值', () => {
      useSettingsStore.getState().setTheme('light')
      useSettingsStore.getState().setAccentColor('#000000')
      useSettingsStore.getState().updateSetting('volume', 0.1)

      useSettingsStore.getState().resetSettings()

      const s = useSettingsStore.getState()
      expect(s.theme).toBe('dark')
      // 重置后回到默认 accent（与默认值用例同语义）
      expect(s.accentColor).toBe('#6c5ce7')
      expect(s.volume).toBe(0.8)
    })
  })

  describe('persist partialize', () => {
    const persistedKeys = ['theme', 'themePreset', 'accentColor', 'language', 'musicFolders', 'volume', 'globalShortcuts', 'rememberLastPosition', 'dynamicBackgroundEnabled', 'dynBgBlur', 'dynBgBrightness', 'dynBgTransitionMs', 'dynBgEffect', 'dynBgPulse', 'spectrumBackgroundEnabled', 'desktopBackgroundEnabled', 'autoBackupEnabled', 'autoBackupIntervalDays', 'baseFontSize', 'reduceMotion', 'showWelcome', 'showUsageTips', 'audioEngine', 'mpvAudioOutput', 'mpvDirectMode', 'mpvSpectrumEnabled', 'libraryColumns', 'librarySort', 'simpleMode', 'updateReminderEnabled', 'contractRemindDays', 'userProfile', 'customGreeting']

    it('localStorage 仅持久化 partialize 中列出的字段', () => {
      useSettingsStore.getState().setTheme('light')
      useSettingsStore.getState().setAccentColor('#123456')
      useSettingsStore.getState().setLanguage('en-US')
      useSettingsStore.getState().setMusicFolders(['C:\\Music'])
      useSettingsStore.getState().updateSetting('volume', 0.5)
      useSettingsStore.getState().updateSetting('globalShortcuts', { playPause: 'Space' })
      useSettingsStore.getState().updateSetting('rememberLastPosition', false)
      // 写入 userProfile / customGreeting，确保这两个字段出现在持久化列表
      useSettingsStore.getState().updateSetting('userProfile', { nickname: '小明' })
      useSettingsStore.getState().updateSetting('customGreeting', '早安')

      const raw = localStorage.getItem('qingyan-settings')
      expect(raw).toBeTruthy()
      const parsed = JSON.parse(raw as string)
      expect(Object.keys(parsed.state).sort()).toEqual([...persistedKeys].sort())
      expect(parsed.state.theme).toBe('light')
      expect(parsed.state.accentColor).toBe('#123456')
      expect(parsed.state.language).toBe('en-US')
      expect(parsed.state.musicFolders).toEqual(['C:\\Music'])
      expect(parsed.state.volume).toBe(0.5)
      expect(parsed.state.globalShortcuts).toEqual({ playPause: 'Space' })
      expect(parsed.state.rememberLastPosition).toBe(false)
    })
  })

  describe('持久化数据收敛', () => {
    it('contractRemindDays：越界钳位到 1-90，非数字回落默认 7', async () => {
      const seed = (value: unknown) => {
        localStorage.setItem('qingyan-settings', JSON.stringify({ state: { contractRemindDays: value }, version: 0 }))
      }
      seed(999)
      await useSettingsStore.persist.rehydrate()
      expect(useSettingsStore.getState().contractRemindDays).toBe(90)

      seed(1.6)
      await useSettingsStore.persist.rehydrate()
      expect(useSettingsStore.getState().contractRemindDays).toBe(2)

      seed('abc')
      await useSettingsStore.persist.rehydrate()
      expect(useSettingsStore.getState().contractRemindDays).toBe(7)
    })
  })
})