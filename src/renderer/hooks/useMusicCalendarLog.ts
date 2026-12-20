/**
 * useMusicCalendarLog - 音乐日历自动日志
 *
 * 全局挂一次，自动记录以下事件到 diaryStore.calendarEvents：
 * 1. 设置修改：订阅 settingsStore，对关键字段变更自动写入「设置修改」事件
 *    （去重：60s 内相同 kind + label 跳过，由 store 内部处理）
 * 2. 听歌 / 日记发布：由 diaryStore.recordPlayEnd / publishPost 内部自动写入
 *
 * 纯后台、用户无感，不影响任何 UI 渲染路径。
 */

import { useEffect } from 'react'
import { useSettingsStore } from '@/stores/settingsStore'
import { useDiaryStore } from '@/stores/diaryStore'

/** 设置字段变更 → 日历 label 映射（仅记录用户主动操作的关键字段） */
const SETTING_LABELS: Record<string, (prev: unknown, next: unknown) => string> = {
  theme: (_p, next) => `切换主题为「${String(next)}」`,
  themePreset: (_p, next) => `切换主题预设「${String(next)}」`,
  accentColor: (_p, next) => `修改强调色 → ${String(next)}`,
  baseFontSize: (prev, next) => `调整字号 ${String(prev)} → ${String(next)}`,
  language: (_p, next) => `切换语言「${String(next)}」`,
  dynamicBackgroundEnabled: (_p, next) => `动态背景已${next ? '开启' : '关闭'}`,
  dynBgEffect: (_p, next) => `动态背景效果 → ${String(next)}`,
  dynBgBlur: (prev, next) => `动态背景模糊度 ${String(prev)} → ${String(next)}`,
  dynBgBrightness: (prev, next) => `动态背景亮度 ${String(prev)} → ${String(next)}`,
  spectrumBackgroundEnabled: (_p, next) => `频谱背景已${next ? '开启' : '关闭'}`,
  desktopBackgroundEnabled: (_p, next) => `桌面背景已${next ? '开启' : '关闭'}`,
  autoBackupEnabled: (_p, next) => `自动备份已${next ? '开启' : '关闭'}`,
  autoBackupIntervalDays: (prev, next) => `自动备份间隔 ${String(prev)} → ${String(next)} 天`,
  rememberLastPosition: (_p, next) => `记住上次播放位置已${next ? '开启' : '关闭'}`,
  musicFolders: (prev, next) => {
    const nPrev = Array.isArray(prev) ? prev.length : 0
    const nNext = Array.isArray(next) ? next.length : 0
    if (nNext > nPrev) return `添加音乐文件夹（共 ${nNext} 个）`
    if (nNext < nPrev) return `移除音乐文件夹（共 ${nNext} 个）`
    return `修改音乐文件夹`
  },
}

export function useMusicCalendarLog(): void {
  const recordCalendarEvent = useDiaryStore((s) => s.recordCalendarEvent)

  useEffect(() => {
    // 订阅 settingsStore 变更：比较前后状态，对已知字段自动写日历事件
    const unsub = useSettingsStore.subscribe((state, prevState) => {
      for (const key of Object.keys(SETTING_LABELS)) {
        const next = (state as unknown as Record<string, unknown>)[key]
        const prev = (prevState as unknown as Record<string, unknown>)[key]
        if (next !== prev && next !== undefined) {
          const labelFn = SETTING_LABELS[key]
          if (labelFn) {
            recordCalendarEvent('settings_change', labelFn(prev, next))
          }
        }
      }
    })
    return () => { unsub() }
  }, [recordCalendarEvent])
}

export default useMusicCalendarLog
