/**
 * SettingsView - 设置视图（完整实现）
 *
 * 包含：
 * - 外观设置（主题、强调色）
 * - 音乐文件夹管理
 * - 均衡器（EQ）设置
 * - 播放行为设置
 */

import React from 'react'
import { useSettingsStore } from '@/stores/settingsStore'
import { useAudioStore } from '@/stores/audioStore'
import { useLibraryStore } from '@/stores/libraryStore'
import { useGovernanceStore } from '@/stores/governanceStore'
import { CLEANUP_RULE_META, SYNC_HARD_BUDGET_MS } from '@/services/governance/config'
import { EQ_PRESETS, EQ_PRESET_NAMES, EQ_FREQUENCIES } from '@/utils/eqPresets'
import { Icon } from '@/components/Icon'
import { PluginManager } from '@/plugins/PluginManager'
import { PluginStatus } from '@/plugins/interfaces'
import { StatsPlugin } from '@/plugins/StatsPlugin'
import { THEME_PRESETS, ACCENT_SWATCHES } from '@/theme/presets'
import { FONT_BASE, FONT_MIN, FONT_MAX, FONT_STEP, clampFontSize } from '@/theme/fontScale'
import { sanitizeImportedTheme } from '@/theme/themeImport'
import { usePlaylistStore } from '@/stores/playlistStore'
import { buildBackup, importBackup, runAutoBackup } from '@/services/DataBackup'
import { clearLyricCache } from '@/services/LyricCache'
import { clampNumber } from '@/utils/helpers'
import type { CleanupRuleId, CleanupTrigger } from '@/types'

/** P6：浏览器模式（无 Electron 桥）下桌面专属功能守卫，点击给出就地提示而非报错 */
function desktopOnly(setter: (msg: string) => void): boolean {
  if (!window.electronAPI) {
    setter('该功能仅在桌面应用中可用')
    return false
  }
  return true
}

/** 字节数 → 人类可读（清除旧缓存的释放量反馈） */
function fmtBytes(bytes: number): string {
  const units = ['字节', 'KB', 'MB', 'GB']
  let v = Math.max(0, bytes)
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`
}

/** 应用信息（版本号单一真源：来自主进程 app:get-info） */
interface AppInfo {
  version: string
  name: string
  electron: string
  chrome: string
  node: string
  platform: string
  arch: string
}

const EQ_BANDS = Array.from(EQ_FREQUENCIES)

export function SettingsView() {
  const theme = useSettingsStore((s) => s.theme)
  const setTheme = useSettingsStore((s) => s.setTheme)
  const themePreset = useSettingsStore((s) => s.themePreset)
  const accentColor = useSettingsStore((s) => s.accentColor)
  const setAccentColor = useSettingsStore((s) => s.setAccentColor)
  const musicFolders = useSettingsStore((s) => s.musicFolders)
  const setMusicFolders = useSettingsStore((s) => s.setMusicFolders)
  const rememberLastPosition = useSettingsStore((s) => s.rememberLastPosition)
  const dynamicBackgroundEnabled = useSettingsStore((s) => s.dynamicBackgroundEnabled)
  const dynBgBlur = useSettingsStore((s) => s.dynBgBlur)
  const dynBgBrightness = useSettingsStore((s) => s.dynBgBrightness)
  const dynBgTransitionMs = useSettingsStore((s) => s.dynBgTransitionMs)
  const dynBgEffect = useSettingsStore((s) => s.dynBgEffect)
  const dynBgPulse = useSettingsStore((s) => s.dynBgPulse)
  const spectrumBackgroundEnabled = useSettingsStore((s) => s.spectrumBackgroundEnabled)
  const reduceMotion = useSettingsStore((s) => s.reduceMotion)
  const desktopBackgroundEnabled = useSettingsStore((s) => s.desktopBackgroundEnabled)
  const autoBackupEnabled = useSettingsStore((s) => s.autoBackupEnabled)
  const autoBackupIntervalDays = useSettingsStore((s) => s.autoBackupIntervalDays)
  const baseFontSize = useSettingsStore((s) => s.baseFontSize)
  const updateSetting = useSettingsStore((s) => s.updateSetting)

  // ===== 数据治理（实时同步 / 清理规则 / 保留期 / 审计回滚）=====
  const govConfig = useGovernanceStore((s) => s.config)
  const updateGovConfig = useGovernanceStore((s) => s.updateConfig)
  const resetGovConfig = useGovernanceStore((s) => s.resetConfig)
  const runGovCleanup = useGovernanceStore((s) => s.runCleanup)
  const rollbackGovLog = useGovernanceStore((s) => s.rollback)
  const govReport = useGovernanceStore((s) => s.lastReport)
  const govLogs = useGovernanceStore((s) => s.logs)
  const govMetrics = useGovernanceStore((s) => s.metrics)
  const govRunning = useGovernanceStore((s) => s.isRunning)
  const govError = useGovernanceStore((s) => s.error)
  const [govMsg, setGovMsg] = React.useState<string | null>(null)

  // 应用信息（版本）：挂载时从主进程获取，渲染层不再硬编码版本号（发新版不会漏改）
  const [appInfo, setAppInfo] = React.useState<AppInfo | null>(null)
  React.useEffect(() => {
    let cancelled = false
    // 可选链守卫：测试环境（happy-dom）可能未完整 mock electronAPI；获取失败仅降级为不显示版本，不抛错
    void window.electronAPI?.getAppInfo?.()?.then((info) => {
      if (!cancelled) setAppInfo(info)
    })?.catch(() => {});
    return () => {
      cancelled = true
    }
  }, [])

  // ===== 品牌自定义（安装后）：应用名 / 图标 / 快捷方式 =====
  const [branding, setBrandingState] = React.useState<{ appName?: string; iconPath?: string } | null>(null)
  const [brandNameDraft, setBrandNameDraft] = React.useState('')
  const [brandMsg, setBrandMsg] = React.useState<string | null>(null)
  React.useEffect(() => {
    let cancelled = false
    void window.electronAPI?.getBranding?.()?.then((b) => {
      if (cancelled) return
      setBrandingState(b)
      setBrandNameDraft(b.appName ?? '')
    })?.catch(() => {})
    return () => { cancelled = true }
  }, [])

  const refreshAppInfo = () => {
    void window.electronAPI?.getAppInfo?.()?.then((info) => setAppInfo(info))?.catch(() => {})
  }

  const handleSaveBrandName = async () => {
    if (!desktopOnly(setBrandMsg)) return
    setBrandMsg(null)
    const res = await window.electronAPI.setBranding({ appName: brandNameDraft.trim() || null })
    setBrandingState(res)
    setBrandMsg(res.error ?? `已保存：应用名与桌面/开始菜单快捷方式已更新`)
    refreshAppInfo()
  }

  const handlePickBrandIcon = async () => {
    if (!desktopOnly(setBrandMsg)) return
    setBrandMsg(null)
    const paths = await window.electronAPI.openFiles(undefined, { '图标': ['ico', 'png'] })
    if (paths.length === 0) return
    const res = await window.electronAPI.setBranding({ iconPath: paths[0] })
    setBrandingState(res)
    setBrandMsg(res.error ?? '图标已更新：托盘与任务栏即时生效；桌面/开始菜单快捷方式图标已同步')
  }

  const handleResetBranding = async () => {
    if (!desktopOnly(setBrandMsg)) return
    setBrandMsg(null)
    const res = await window.electronAPI.resetBranding()
    setBrandingState(res)
    setBrandNameDraft('')
    setBrandMsg('已恢复默认名称与图标，快捷方式已还原')
    refreshAppInfo()
  }

  const handleRunCleanup = async (trigger: CleanupTrigger = 'manual') => {
    setGovMsg(null)
    const report = await runGovCleanup(trigger)
    if (!report) {
      setGovMsg('清理未执行（可能正在运行或曲库加载中）')
      return
    }
    setGovMsg(
      `清理完成：删除 ${report.counts.removedSongs} 首、修正 ${report.counts.playlistsUpdated} 个歌单、` +
        `清空 ${report.counts.coversCleared} 个失效封面、淘汰 ${report.counts.logsPruned} 条旧日志`,
    )
  }

  const handleRollback = async (logId: string) => {
    const ok = await rollbackGovLog(logId)
    setGovMsg(ok ? '回滚完成：已按清理快照恢复数据' : '回滚失败，请查看错误信息')
  }

  const updateRealtime = (patch: Partial<typeof govConfig.realtime>) => {
    updateGovConfig({ realtime: { ...govConfig.realtime, ...patch } })
  }
  const updateSchedule = (patch: Partial<typeof govConfig.schedule>) => {
    updateGovConfig({ schedule: { ...govConfig.schedule, ...patch } })
  }
  const updateRetention = (patch: Partial<typeof govConfig.retention>) => {
    updateGovConfig({ retention: { ...govConfig.retention, ...patch } })
  }
  const updatePerformance = (patch: Partial<typeof govConfig.performance>) => {
    updateGovConfig({ performance: { ...govConfig.performance, ...patch } })
  }
  // P2：治理数值输入统一钳位收口（HTML min/max 不拦手输，越界值此前可直接写入 store）
  const updateRetentionClamped = (key: 'playbackStatsDays' | 'resumeRecordDays' | 'auditLogDays', raw: string) => {
    updateRetention({ [key]: clampNumber(parseInt(raw), 1, 3650, 1) } as Partial<typeof govConfig.retention>)
  }
  const updateAuditMaxEntries = (raw: string) => {
    updateRetention({ auditLogMaxEntries: clampNumber(parseInt(raw), 20, 2000, 20) })
  }
  const toggleRule = (ruleId: CleanupRuleId, enabled: boolean) => {
    updateGovConfig({ rules: { ...govConfig.rules, [ruleId]: { enabled } } })
  }

  const eqEnabled = useAudioStore((s) => s.eqEnabled)
  const eqPreset = useAudioStore((s) => s.eqPreset)
  const eqBands = useAudioStore((s) => s.eqBands)
  const setEQEnabled = useAudioStore((s) => s.setEQEnabled)
  const setEQPreset = useAudioStore((s) => s.setEQPreset)
  const setEQBand = useAudioStore((s) => s.setEQBand)

  const setFolders = useLibraryStore((s) => s.setFolders)
  const scanFolder = useLibraryStore((s) => s.scanFolder)
  const isLoading = useLibraryStore((s) => s.isLoading)

  // D7：曲库快照导出（供 scripts/verify-library-integrity.cjs 离线校验）
  const songs = useLibraryStore((s) => s.songs)
  const artists = useLibraryStore((s) => s.artists)
  const albums = useLibraryStore((s) => s.albums)
  const playlistCount = usePlaylistStore((s) => s.playlists.length)
  const [exportMsg, setExportMsg] = React.useState<string | null>(null)
  // 清除旧缓存反馈（数据维护分区展示）
  const [cacheMsg, setCacheMsg] = React.useState<string | null>(null)
  const [clearingCache, setClearingCache] = React.useState(false)
  /** 主题导入反馈（外观分区展示） */
  const [themeImportMsg, setThemeImportMsg] = React.useState<string | null>(null)
  // 数据备份：导出/导入/自动备份 反馈与最近自动备份时间
  const [backupMsg, setBackupMsg] = React.useState<string | null>(null)
  const [lastAutoBackupMs, setLastAutoBackupMs] = React.useState<number | null>(null)
  React.useEffect(() => {
    let cancelled = false
    void window.electronAPI?.listAutoBackups?.()
      .then((list) => {
        if (cancelled) return
        setLastAutoBackupMs(list[0]?.mtimeMs ?? null)
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [backupMsg])

  // C3：授权确认状态（选到目录后、持久化授权前，向用户明示"将授权读取以下目录"）
  const [pendingDir, setPendingDir] = React.useState<string | null>(null)
  /** P3：音乐文件夹分区提示（重复添加 / 授权失败） */
  const [folderMsg, setFolderMsg] = React.useState<string | null>(null)

  // 插件列表刷新计数器：切换开关后 +1 触发重渲染，重新读取状态
  const [pluginRefresh, setPluginRefresh] = React.useState(0)
  const pm = PluginManager.getInstance()
  // 每次 refresh 后重新读取插件列表
  const pluginList = pm.getAllPlugins()
  void pluginRefresh

  const handleTogglePlugin = async (id: string, enabled: boolean) => {
    await pm.setEnabled(id, enabled)
    setPluginRefresh((n) => n + 1)
  }

  // P1-#2: 插件启用失败后重试（重新走 onLoad + onEnable，并刷新列表）
  const handleRetryPlugin = async (id: string) => {
    await pm.setEnabled(id, true)
    setPluginRefresh((n) => n + 1)
  }

  // P2-4: 播放统计数据（来自 StatsPlugin，仅用户手动启用时展示卡片）
  const statsEnabled = pm.isEnabled('stats')
  void pluginRefresh

  const handleAddFolder = async () => {
    if (!desktopOnly(setFolderMsg)) return
    setFolderMsg(null)
    const path = await window.electronAPI.openDirectory()
    if (!path) return
    // C3：不立即持久化授权，先向用户明示"将授权读取以下目录"
    setPendingDir(path)
  }

  /** C3：用户确认授权后执行：显式持久化授权 → 添加到音乐文件夹 → 扫描入库 */
  const handleConfirmAuthorization = async () => {
    if (!pendingDir) return
    const dir = pendingDir
    // P3：重复目录去重（含路径歧义提示），不重复扫描
    if (musicFolders.includes(dir)) {
      setPendingDir(null)
      setFolderMsg('该文件夹已在列表中，无需重复添加')
      return
    }
    setPendingDir(null)
    try {
      const authorized = await window.electronAPI.authorizeDirectory(dir)
      if (!authorized) {
        throw new Error('授权未通过：请重新从系统对话框选择目录')
      }
      const folders = [...musicFolders, dir]
      setMusicFolders(folders)
      setFolders(new Map(folders.map((f) => [f, []])))
      await scanFolder(dir)
    } catch (e) {
      // P3：授权/扫描失败不再静默（此前 promise 拒绝未捕获，用户无从得知）
      setFolderMsg(`授权或扫描失败：${e instanceof Error ? e.message : '未知错误'}`)
    }
  }

  /** C3：用户取消授权，放弃该目录 */
  const handleCancelAuthorization = () => {
    setPendingDir(null)
    setFolderMsg(null)
  }

  /** D7：导出当前曲库快照为 JSON，供离线完整性校验脚本消费 */
  const handleExportSnapshot = async () => {
    if (!desktopOnly(setExportMsg)) return
    const path = await window.electronAPI.exportLibrarySnapshot({
      songs: Array.from(songs.values()),
      artists: Array.from(artists.values()),
      albums: Array.from(albums.values()),
    })
    setExportMsg(path ? `已导出：${path}` : '已取消导出')
  }

  /** 清除旧缓存（可再生项：Chromium 磁盘缓存 / 崩溃转储 / 轮转旧日志 / 歌词内存缓存）。
      不碰封面 / 曲库 / 设置 / 备份 / 授权白名单。清完给出释放字节反馈 */
  const handleClearOldCache = async () => {
    if (!desktopOnly(setCacheMsg)) return
    setClearingCache(true)
    setCacheMsg(null)
    try {
      const res = await window.electronAPI.clearOldCache()
      // 渲染侧歌词内存 LRU 同步清空（主进程不清渲染进程内存）
      const lyricCleared = clearLyricCache()
      if (!res || res.ok === false) {
        setCacheMsg(`清除失败：${res?.error ?? '未知错误'}`)
        return
      }
      const parts: string[] = []
      if (res.chromiumCacheCleared) parts.push('磁盘缓存')
      for (const item of res.removedItems ?? []) parts.push(item.label)
      const freed = fmtBytes(res.totalRemovedBytes ?? 0)
      setCacheMsg(
        parts.length > 0
          ? `已清除：${parts.join('、')}（释放 ${freed}）` + (lyricCleared > 0 ? `，歌词缓存 ${lyricCleared} 条` : '')
          : `无旧缓存可清除（已重置歌词内存缓存 ${lyricCleared} 条）`
      )
    } catch (e) {
      setCacheMsg(`清除失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setClearingCache(false)
    }
  }

  // ── 数据备份：导出 / 导入 / 手动自动备份 ──
  /** 导出全量备份（曲库 + 歌单 + 设置/UI/音频/队列/日记）到用户选定位置 */
  const handleExportBackup = async () => {
    if (!desktopOnly(setBackupMsg)) return
    setBackupMsg(null)
    try {
      const backup = await buildBackup()
      const path = await window.electronAPI.exportBackup(backup)
      setBackupMsg(path ? `备份已导出：${path}（${backup.songs.length} 首 / ${backup.playlists.length} 歌单）` : '已取消导出')
    } catch (e) {
      setBackupMsg(`导出失败：${e instanceof Error ? e.message : String(e)}`)
    }
  }

  /** 从备份文件导入（安全合并：不删除本地独有数据，本地编辑优先） */
  const handleImportBackup = () => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.json,application/json'
    input.onchange = async () => {
      const file = input.files?.[0]
      if (!file) return
      setBackupMsg('正在导入…')
      try {
        const data = JSON.parse(await file.text()) as unknown
        const result = await importBackup(data)
        setBackupMsg(
          result.ok
            ? `导入完成：新增歌曲 ${result.stats.songsAdded}、更新 ${result.stats.songsUpdated}、歌单 +${result.stats.playlistsAdded}、偏好 ${result.stats.storageMerged.length} 项`
            : `导入部分失败：${result.errors.join('；')}`,
        )
      } catch (e) {
        setBackupMsg(`导入失败：${e instanceof Error ? e.message : String(e)}`)
      }
    }
    input.click()
  }

  /** 立即执行一次自动备份（写入 userData/backups，保留最近 10 份） */
  const handleRunBackupNow = async () => {
    if (!desktopOnly(setBackupMsg)) return
    setBackupMsg('正在备份…')
    const path = await runAutoBackup()
    if (path) {
      setBackupMsg(`自动备份完成：${path}`)
      const list = await window.electronAPI?.listAutoBackups?.().catch(() => []) ?? []
      setLastAutoBackupMs(list[0]?.mtimeMs ?? Date.now())
    } else {
      setBackupMsg('自动备份失败（见控制台日志）')
    }
  }

  const handleRemoveFolder = (index: number) => {
    const folders = musicFolders.filter((_, i) => i !== index)
    setMusicFolders(folders)
    setFolders(new Map(folders.map((f) => [f, []])))
  }

  const handleEqPreset = (preset: string) => {
    // setEQPreset 内部已批量写 10 个滤波器（AudioService.setPreset），
    // 无需再逐频段 setEQBand（否则 11 次 store set + 11 遍滤波器写 + 11 次重渲染）
    setEQPreset(preset as import('@/types').EQPreset)
  }

  const handleEqBand = (index: number, value: number) => {
    setEQBand(index, value)
  }

  // ── 主题预设 & accent ──
  const handlePresetSelect = (id: import('@/types').ThemePreset) => {
    updateSetting('themePreset', id)
    // 选择预设时同步 accent 为该预设的默认色（用户可再覆盖）
    const meta = THEME_PRESETS.find((p) => p.id === id)
    if (meta) setAccentColor(meta.accent)
  }

  // ── 主题导入 / 导出 ──
  const handleExportTheme = async () => {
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

  const handleImportTheme = async () => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.json,application/json'
    input.onchange = async () => {
      const file = input.files?.[0]
      if (!file) return
      try {
        const text = await file.text()
        const data = JSON.parse(text) as Record<string, unknown>
        // P1 修复（设置页审核）：导入字段逐项校验 + 范围钳位，非法项跳过不落库
        // （此前直接断言写入，非法 theme/dynBgBlur=9999 会破坏主题与渲染）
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
          skipped.length > 0
            ? `已导入（跳过非法项：${skipped.join('、')}）`
            : '主题导入成功',
        )
      } catch {
        setExportMsg('导入失败：无效的主题文件')
      }
    }
    input.click()
  }

  const sections = [
    {
      title: '外观',
      content: (
        <>
          {/* 主题模式三态 */}
          <div style={{ marginBottom: 12 }}>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginBottom: 6 }}>主题模式</div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button onClick={() => setTheme('dark')} className={theme === 'dark' ? 'glass-btn glass-btn--accent' : 'glass-btn'}>
                暗色
              </button>
              <button onClick={() => setTheme('light')} className={theme === 'light' ? 'glass-btn glass-btn--accent' : 'glass-btn'}>
                亮色
              </button>
              <button onClick={() => setTheme('system')} className={theme === 'system' ? 'glass-btn glass-btn--accent' : 'glass-btn'}>
                跟随系统
              </button>
            </div>
          </div>

          {/* 主题预设选择器 */}
          <div style={{ marginBottom: 12 }}>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginBottom: 6 }}>主题预设</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {THEME_PRESETS.map((p) => (
                <button
                  key={p.id}
                  onClick={() => handlePresetSelect(p.id)}
                  className={themePreset === p.id ? 'glass-btn glass-btn--accent' : 'glass-btn'}
                  style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                >
                  <span style={{
                    width: 14, height: 14, borderRadius: '50%',
                    background: p.accent, flexShrink: 0,
                    border: themePreset === p.id ? '2px solid var(--text-on-accent, #fff)' : '1px solid var(--border-subtle)',
                  }} />
                  {p.name}
                </button>
              ))}
            </div>
          </div>

          {/* accent 强调色板 */}
          <div style={{ marginBottom: 12 }}>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginBottom: 6 }}>强调色</div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              {ACCENT_SWATCHES.map((c) => (
                <button
                  key={c}
                  onClick={() => setAccentColor(c)}
                  style={{
                    width: 24, height: 24, borderRadius: 6,
                    background: c, cursor: 'pointer',
                    border: accentColor === c ? '2px solid var(--text-on-accent, #fff)' : '1px solid var(--border-subtle)',
                    outline: accentColor === c ? '2px solid var(--accent)' : 'none',
                    outlineOffset: 2,
                  }}
                  title={c}
                />
              ))}
              {/* 自定义色 */}
              <label style={{
                display: 'flex', alignItems: 'center', gap: 4,
                fontSize: 'var(--fs-xs)', color: 'var(--text-muted)',
                border: '1px dashed var(--border-subtle)',
                borderRadius: 6, padding: '2px 8px', cursor: 'pointer',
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
          </div>

          {/* 导入 / 导出 */}
          <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
            <button onClick={handleExportTheme} className="glass-btn glass-btn--sm">导出主题</button>
            <button onClick={handleImportTheme} className="glass-btn glass-btn--sm">导入主题</button>
          </div>
          {themeImportMsg && (
            <div style={{ fontSize: 'var(--fs-xs)', color: themeImportMsg.includes('非法') ? 'var(--danger)' : 'var(--accent)', marginBottom: 16 }}>
              {themeImportMsg}
            </div>
          )}

          {/* 字体大小自定义：滑块 + 步长按钮（±2px）+ 重置；实时无刷新全站缩放（--font-scale） */}
          <div style={{ marginBottom: 16 }}>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginBottom: 6 }}>
              字体大小（{FONT_MIN}–{FONT_MAX}px，基准 {FONT_BASE}px）
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                type="range" min={FONT_MIN} max={FONT_MAX} step={1}
                value={baseFontSize}
                aria-label="字体大小"
                onChange={(e) => updateSetting('baseFontSize', Number(e.target.value))}
                style={{ flex: 1, accentColor: 'var(--accent)' }}
              />
              <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', minWidth: 40, textAlign: 'right', fontFamily: 'var(--font-mono)' }}>
                {baseFontSize}px
              </span>
              <button
                onClick={() => updateSetting('baseFontSize', clampFontSize(baseFontSize - FONT_STEP))}
                disabled={baseFontSize <= FONT_MIN}
                style={fontStepBtn}
                title={`减小 ${FONT_STEP}px`}
                aria-label="减小字体"
              >−{FONT_STEP}</button>
              <button
                onClick={() => updateSetting('baseFontSize', clampFontSize(baseFontSize + FONT_STEP))}
                disabled={baseFontSize >= FONT_MAX}
                style={fontStepBtn}
                title={`增大 ${FONT_STEP}px`}
                aria-label="增大字体"
              >+{FONT_STEP}</button>
              <button
                onClick={() => updateSetting('baseFontSize', FONT_BASE)}
                disabled={baseFontSize === FONT_BASE}
                className="glass-btn glass-btn--sm"
                title={`恢复默认 ${FONT_BASE}px`}
              >
                重置
              </button>
            </div>
            {/* 实时预览样张：正文 / 辅助 / 标题三档随调节即时缩放 */}
            <div style={{
              marginTop: 8, padding: '8px 12px', borderRadius: 6,
              background: 'var(--glass-base)', border: '1px solid var(--border-subtle)',
            }}>
              <span style={{ fontSize: 'var(--fs-md)', color: 'var(--text-primary)' }}>正文预览 青焰音乐日记</span>
              <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginLeft: 12 }}>辅助文本 11px 基准</span>
              <span style={{ fontSize: 'var(--fs-xl)', color: 'var(--accent)', marginLeft: 12, fontWeight: 600 }}>标题 18px 基准</span>
            </div>
          </div>

          {/* 动态背景总开关 */}
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={dynamicBackgroundEnabled}
              onChange={(e) => updateSetting('dynamicBackgroundEnabled', e.target.checked)}
              style={{ width: 16, height: 16, accentColor: 'var(--accent)' }}
            />
            <span style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-md)' }}>
              动态背景（播放时将当前歌曲封面作为应用背景）
            </span>
          </label>

          {/* 频谱背景总开关（可调用插件能力：实时频谱作为任意页面背景） */}
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={spectrumBackgroundEnabled}
              onChange={(e) => updateSetting('spectrumBackgroundEnabled', e.target.checked)}
              style={{ width: 16, height: 16, accentColor: 'var(--accent)' }}
            />
            <span style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-md)' }}>
              频谱背景（将实时频谱作为任意页面半透明背景，效果在「可视化」页管理）
            </span>
          </label>

          {/* 减少动态效果：应用内开关，覆盖系统 prefers-reduced-motion 的强制降级 */}
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={reduceMotion}
              onChange={(e) => updateSetting('reduceMotion', e.target.checked)}
              style={{ width: 16, height: 16, accentColor: 'var(--accent)' }}
            />
            <span style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-md)' }}>
              减少动态效果（关闭界面动画与律动；默认跟随系统「动画效果」设置）
            </span>
          </label>

          {/* 桌面背景插件（系统级独立透明窗口；仅桌面应用可用） */}
          <label style={{
            display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, cursor: 'pointer',
            opacity: window.electronAPI ? 1 : 0.55,
          }}>
            <input
              type="checkbox"
              checked={desktopBackgroundEnabled}
              disabled={!window.electronAPI}
              onChange={(e) => {
                updateSetting('desktopBackgroundEnabled', e.target.checked)
                window.electronAPI?.setDesktopBackgroundEnabled(e.target.checked)
              }}
              style={{ width: 16, height: 16, accentColor: 'var(--accent)' }}
            />
            <span style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-md)' }}>
              桌面背景插件（独立透明窗口，把实时频谱作为系统级桌面背景）
            </span>
          </label>

          {/* 动态背景参数（仅在启用时展开） */}
          {dynamicBackgroundEnabled && (
            <div style={{
              display: 'flex', flexDirection: 'column', gap: 10,
              padding: '10px 12px', borderRadius: 6,
              background: 'var(--glass-base)', border: '1px solid var(--border-subtle)',
              marginTop: 4,
            }}>
              {/* 效果模式 */}
              <div>
                <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginBottom: 4 }}>效果模式</div>
                <div style={{ display: 'flex', gap: 6 }}>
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

              {/* 模糊量 */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', minWidth: 48 }}>模糊量</span>
                <input
                  type="range" min={0} max={60} step={2}
                  value={dynBgBlur}
                  onChange={(e) => updateSetting('dynBgBlur', parseInt(e.target.value))}
                  style={{ flex: 1, accentColor: 'var(--accent)' }}
                />
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', minWidth: 28, textAlign: 'right' }}>{dynBgBlur}px</span>
              </div>

              {/* 亮度 */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', minWidth: 48 }}>亮度</span>
                <input
                  type="range" min={0.3} max={1.2} step={0.05}
                  value={dynBgBrightness}
                  onChange={(e) => updateSetting('dynBgBrightness', parseFloat(e.target.value))}
                  style={{ flex: 1, accentColor: 'var(--accent)' }}
                />
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', minWidth: 28, textAlign: 'right' }}>{Math.round(dynBgBrightness * 100)}%</span>
              </div>

              {/* 过渡时长 */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', minWidth: 48 }}>过渡时长</span>
                <input
                  type="range" min={400} max={1500} step={100}
                  value={dynBgTransitionMs}
                  onChange={(e) => updateSetting('dynBgTransitionMs', parseInt(e.target.value))}
                  style={{ flex: 1, accentColor: 'var(--accent)' }}
                />
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', minWidth: 28, textAlign: 'right' }}>{dynBgTransitionMs}ms</span>
              </div>

              {/* 音频律动开关 */}
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={dynBgPulse}
                  onChange={(e) => updateSetting('dynBgPulse', e.target.checked)}
                  style={{ width: 16, height: 16, accentColor: 'var(--accent)' }}
                />
                <span style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-md)' }}>音频律动（低频驱动呼吸缩放）</span>
              </label>
            </div>
          )}
        </>
      ),
    },
    {
      title: '音乐文件夹',
      content: (
        <>
          {musicFolders.map((folder, i) => (
            <div key={i} style={folderStyle}>
              <span style={{ flex: 1, fontSize: 'var(--fs-sm)', wordBreak: 'break-all' }}>{folder}</span>
              <button onClick={() => handleRemoveFolder(i)} className="glass-btn glass-btn--danger glass-btn--sm"><Icon name="Trash2" size="xs" /></button>
            </div>
          ))}
          {/* P3：分区提示（重复添加 / 授权失败） */}
          {folderMsg && (
            <div style={{ fontSize: 'var(--fs-xs)', color: folderMsg.includes('已在列表') ? 'var(--accent)' : 'var(--danger)', marginBottom: 8 }}>
              {folderMsg}
            </div>
          )}
          {/* C3：授权确认条——选到目录后、持久化授权前，向用户明示"将授权读取以下目录" */}
          {pendingDir && (
            <div style={authConfirmStyle}>
              <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', marginBottom: 8 }}>
                将授权应用读取以下目录（重启后保持授权）：
              </div>
              <div style={{
                fontSize: 'var(--fs-xs)', color: 'var(--text-primary)', background: 'var(--glass-base)',
                borderRadius: 4, padding: '6px 10px', marginBottom: 8, wordBreak: 'break-all',
                border: '1px solid var(--border-subtle)',
              }}>
                {pendingDir}
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button onClick={handleConfirmAuthorization} className="glass-btn glass-btn--accent" style={{ flex: 1 }}>
                  确认授权
                </button>
                <button onClick={handleCancelAuthorization} className="glass-btn" style={{ flex: 1 }}>
                  取消
                </button>
              </div>
            </div>
          )}
          <button onClick={handleAddFolder} style={addBtn} disabled={isLoading || !!pendingDir}>
            {isLoading ? '扫描中...' : '+ 添加文件夹'}
          </button>
        </>
      ),
    },
    {
      title: '均衡器 (EQ)',
      content: (
        <>
          {/* 预设选择 */}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
            {Object.keys(EQ_PRESETS).map((preset) => (
              <button
                key={preset}
                onClick={() => handleEqPreset(preset)}
                className={eqPreset === preset ? 'glass-btn glass-btn--sm glass-btn--accent' : 'glass-btn glass-btn--sm'}
              >
                {EQ_PRESET_NAMES[preset] || preset}
              </button>
            ))}
          </div>
          {/* EQ 开关 */}
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, cursor: 'pointer' }}>
            <input type="checkbox" checked={eqEnabled} onChange={(e) => setEQEnabled(e.target.checked)} />
            <span style={{ fontSize: 'var(--fs-md)' }}>启用均衡器</span>
          </label>
          {/* 频段滑条 */}
          <div style={{ display: 'flex', gap: 4, alignItems: 'flex-end', height: 120 }}>
            {EQ_BANDS.map((freq, i) => (
              <div key={freq} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flex: 1, gap: 4 }}>
                <input
                  type="range"
                  min={-12}
                  max={12}
                  step={0.5}
                  value={eqBands[i]?.gain ?? 0}
                  onChange={(e) => handleEqBand(i, parseFloat(e.target.value))}
                  disabled={!eqEnabled}
                  style={{ writingMode: 'vertical-lr', direction: 'rtl', height: 80, accentColor: 'var(--accent)' }}
                  title={`${freq}Hz: ${eqBands[i]?.gain ?? 0}dB`}
                />
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
                  {freq >= 1000 ? `${freq / 1000}k` : freq}
                </span>
              </div>
            ))}
          </div>
        </>
      ),
    },
    {
      title: '播放设置',
      content: (
        <>
          <label style={labelStyle}>
            <input type="checkbox" checked={rememberLastPosition} onChange={(e) => updateSetting('rememberLastPosition', e.target.checked)} />
            记住最后播放位置
          </label>
        </>
      ),
    },
    // P2-4: 播放统计卡片（仅 StatsPlugin 启用时展示）
    ...(statsEnabled
      ? [{
          title: '播放统计',
          content: (
            (() => {
              const p = pm.getPlugin<StatsPlugin>('stats')
              const stats = p?.getStats()
              const topSongs = p?.getTopSongs(5) ?? []
              const topArtists = p?.getTopArtists(5) ?? []
              return (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div style={{ display: 'flex', gap: 16 }}>
                    <div style={{ flex: 1, padding: '8px 12px', background: 'var(--glass-base)', borderRadius: 6, border: '1px solid var(--border-subtle)' }}>
                      <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>总播放</div>
                      <div style={{ fontSize: 'var(--fs-xl)', fontWeight: 600 }}>{stats?.totalPlays ?? 0}</div>
                    </div>
                    <div style={{ flex: 1, padding: '8px 12px', background: 'var(--glass-base)', borderRadius: 6, border: '1px solid var(--border-subtle)' }}>
                      <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>总时长</div>
                      <div style={{ fontSize: 'var(--fs-xl)', fontWeight: 600 }}>{p?.getFormattedTotalTime() ?? '0分钟'}</div>
                    </div>
                    <div style={{ flex: 1, padding: '8px 12px', background: 'var(--glass-base)', borderRadius: 6, border: '1px solid var(--border-subtle)' }}>
                      <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>最常播放</div>
                      <div style={{ fontSize: 'var(--fs-md)', fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {stats?.mostPlayed ? `${stats.mostPlayed.song}（${stats.mostPlayed.count}次）` : '—'}
                      </div>
                    </div>
                  </div>
                  {topSongs.length > 0 && (
                    <div>
                      <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginBottom: 4 }}>热门歌曲</div>
                      {topSongs.slice(0, 5).map((s) => (
                        <div key={s.path} style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', padding: '2px 0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {s.title} — {s.artist}（{s.count}次）
                        </div>
                      ))}
                    </div>
                  )}
                  {topArtists.length > 0 && (
                    <div>
                      <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginBottom: 4 }}>热门艺术家</div>
                      {topArtists.slice(0, 5).map((a) => (
                        <div key={a.name} style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', padding: '2px 0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {a.name}（{a.count}次）
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )
            })()
          ),
        }]
      : []),
    {
      title: '插件',
      content: (
        <>
          {pluginList.map((p) => {
            const isError = p.status === PluginStatus.ERROR
            return (
              <div key={p.id} style={labelStyle}>
                <input
                  type="checkbox"
                  id={`plugin-toggle-${p.id}`}
                  checked={p.status === PluginStatus.ENABLED}
                  onChange={(e) => handleTogglePlugin(p.id, e.target.checked)}
                />
                <span style={{ fontSize: 'var(--fs-md)', flex: 1 }}>
                  {p.name}（{p.version}）
                </span>
                {/* P1-#2: 启用失败 → 红色徽标 + 失败原因 + 重试按钮 */}
                {isError && (
                  <>
                    <span style={{
                      fontSize: 'var(--fs-xs)', padding: '1px 6px', borderRadius: 4,
                      background: 'var(--danger-bg-strong)', color: 'var(--danger)',
                      border: '1px solid color-mix(in srgb, var(--danger) 40%, transparent)',
                    }}>
                      启用失败
                    </span>
                    <button
                      onClick={() => handleRetryPlugin(p.id)}
                      title="重新启用该插件"
                      style={{
                        background: 'transparent', border: '1px solid var(--border-accent)',
                        borderRadius: 4, color: 'var(--accent)', fontSize: 'var(--fs-xs)',
                        padding: '2px 8px', cursor: 'pointer',
                      }}
                    >
                      重试
                    </button>
                  </>
                )}
                {/* 失败原因：仅 ERROR 时展示，避免遮挡正常行 */}
                {isError && p.error && (
                  <div style={{
                    fontSize: 'var(--fs-xs)', color: 'var(--danger)', background: 'var(--danger-bg)',
                    borderRadius: 4, padding: '4px 8px', marginBottom: 4,
                    border: '1px solid color-mix(in srgb, var(--danger) 40%, transparent)', wordBreak: 'break-all',
                  }}
                  title={p.error}
                  >
                    {p.error}
                  </div>
                )}
              </div>
            )
          })}
        </>
      ),
    },
    {
      title: '数据治理',
      content: (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* 实时同步指标（SLA 100ms） */}
          <div style={{ display: 'flex', gap: 10 }}>
            <div style={govMetricStyle}>
              <div style={govMetricLabelStyle}>同步 P95</div>
              <div style={{ fontSize: 'var(--fs-xl)', fontWeight: 600 }}>
                {govMetrics.p95LatencyMs.toFixed(1)}ms
              </div>
            </div>
            <div style={govMetricStyle}>
              <div style={govMetricLabelStyle}>最大延迟</div>
              <div style={{ fontSize: 'var(--fs-xl)', fontWeight: 600 }}>
                {govMetrics.maxLatencyMs.toFixed(1)}ms
              </div>
            </div>
            <div style={govMetricStyle}>
              <div style={govMetricLabelStyle}>超时次数</div>
              <div style={{
                fontSize: 'var(--fs-xl)', fontWeight: 600,
                color: govMetrics.violations > 0 ? 'var(--danger)' : 'var(--success)',
              }}>
                {govMetrics.violations}/{govMetrics.total}
              </div>
            </div>
            <div style={govMetricStyle}>
              <div style={govMetricLabelStyle}>清理切片峰值</div>
              <div style={{ fontSize: 'var(--fs-xl)', fontWeight: 600 }}>
                {(govReport?.maxSliceMs ?? 0).toFixed(1)}ms
              </div>
            </div>
          </div>
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', lineHeight: 1.5 }}>
            硬性指标：数据变更 → 视图 / 缓存刷新 ≤ {SYNC_HARD_BUDGET_MS}ms；
            单次清理切片 ≤ {govConfig.performance.taskBudgetMs}ms（上限 50ms）。
          </div>

          {/* 实时同步配置 */}
          <div>
            <div style={govSubTitleStyle}>实时数据更新</div>
            <label style={labelStyle}>
              <input
                type="checkbox"
                checked={govConfig.realtime.enabled}
                onChange={(e) => updateRealtime({ enabled: e.target.checked })}
              />
              启用文件系统实时同步（chokidar）
            </label>
            <div style={govRowStyle}>
              <span style={govRowLabelStyle}>事件去抖</span>
              <GovSlider
                value={govConfig.realtime.debounceMs}
                min={0} max={80} step={5}
                onCommit={(v) => updateRealtime({ debounceMs: v })}
              />
              <span style={govValueStyle}>{govConfig.realtime.debounceMs}ms</span>
            </div>
            <div style={govRowStyle}>
              <span style={govRowLabelStyle}>写入稳定阈值</span>
              <GovSlider
                value={govConfig.realtime.stabilityThresholdMs}
                min={0} max={80} step={5}
                onCommit={(v) => updateRealtime({ stabilityThresholdMs: v })}
              />
              <span style={govValueStyle}>{govConfig.realtime.stabilityThresholdMs}ms</span>
            </div>
            <div style={govRowStyle}>
              <span style={govRowLabelStyle}>同步硬时限</span>
              <GovSlider
                value={govConfig.realtime.latencyBudgetMs}
                min={50} max={SYNC_HARD_BUDGET_MS} step={1}
                onCommit={(v) => updateRealtime({ latencyBudgetMs: v })}
              />
              <span style={govValueStyle}>{govConfig.realtime.latencyBudgetMs}ms</span>
            </div>
            <label style={labelStyle}>
              <input
                type="checkbox"
                checked={govConfig.realtime.onFsChangeCleanup}
                onChange={(e) => updateRealtime({ onFsChangeCleanup: e.target.checked })}
              />
              文件变更后触发校验清理
            </label>
            <label style={labelStyle}>
              <input
                type="checkbox"
                checked={govConfig.realtime.onMutationCleanup}
                onChange={(e) => updateRealtime({ onMutationCleanup: e.target.checked })}
              />
              用户操作（歌单 / 编辑）后触发校验清理
            </label>
            <label style={labelStyle}>
              <input
                type="checkbox"
                checked={govConfig.realtime.onStartupCleanup}
                onChange={(e) => updateRealtime({ onStartupCleanup: e.target.checked })}
              />
              启动后执行一次清理
            </label>
          </div>

          {/* 周期检测 */}
          <div>
            <div style={govSubTitleStyle}>周期检测</div>
            <label style={labelStyle}>
              <input
                type="checkbox"
                checked={govConfig.schedule.enabled}
                onChange={(e) => updateSchedule({ enabled: e.target.checked })}
              />
              启用定时清理（与变更触发构成双重机制）
            </label>
            <div style={govRowStyle}>
              <span style={govRowLabelStyle}>检测间隔</span>
              <select
                value={govConfig.schedule.intervalMs}
                onChange={(e) => updateSchedule({ intervalMs: parseInt(e.target.value) })}
                style={govSelectStyle}
              >
                {[5, 15, 30, 60, 180].map((min) => (
                  <option key={min} value={min * 60 * 1000}>{min} 分钟</option>
                ))}
              </select>
            </div>
            <div style={govRowStyle}>
              <span style={govRowLabelStyle}>变更合并窗口</span>
              <GovSlider
                value={Math.round(govConfig.schedule.changeCooldownMs / 1000)}
                min={1} max={120} step={1}
                onCommit={(s) => updateSchedule({ changeCooldownMs: s * 1000 })}
              />
              <span style={govValueStyle}>{Math.round(govConfig.schedule.changeCooldownMs / 1000)}s</span>
            </div>
          </div>

          {/* 清理规则 */}
          <div>
            <div style={govSubTitleStyle}>清理规则</div>
            {(Object.keys(CLEANUP_RULE_META) as CleanupRuleId[]).map((ruleId) => (
              <label key={ruleId} style={labelStyle} title={CLEANUP_RULE_META[ruleId].description}>
                <input
                  type="checkbox"
                  checked={govConfig.rules[ruleId].enabled}
                  onChange={(e) => toggleRule(ruleId, e.target.checked)}
                />
                <span style={{ flex: 1 }}>{CLEANUP_RULE_META[ruleId].label}</span>
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', maxWidth: 260 }}>
                  {CLEANUP_RULE_META[ruleId].description}
                </span>
              </label>
            ))}
          </div>

          {/* 保留期 */}
          <div>
            <div style={govSubTitleStyle}>数据过期阈值</div>
            <div style={govNumberGridStyle}>
              <label style={govNumberStyle}>
                <span>播放统计（天）</span>
                <input
                  type="number" min={1} max={3650}
                  value={govConfig.retention.playbackStatsDays}
                  onChange={(e) => updateRetentionClamped('playbackStatsDays', e.target.value)}
                  style={govNumberInputStyle}
                />
              </label>
              <label style={govNumberStyle}>
                <span>续播记录（天）</span>
                <input
                  type="number" min={1} max={3650}
                  value={govConfig.retention.resumeRecordDays}
                  onChange={(e) => updateRetentionClamped('resumeRecordDays', e.target.value)}
                  style={govNumberInputStyle}
                />
              </label>
              <label style={govNumberStyle}>
                <span>审计日志（天）</span>
                <input
                  type="number" min={1} max={3650}
                  value={govConfig.retention.auditLogDays}
                  onChange={(e) => updateRetentionClamped('auditLogDays', e.target.value)}
                  style={govNumberInputStyle}
                />
              </label>
              <label style={govNumberStyle}>
                <span>审计日志上限（条）</span>
                <input
                  type="number" min={20} max={2000}
                  value={govConfig.retention.auditLogMaxEntries}
                  onChange={(e) => updateAuditMaxEntries(e.target.value)}
                  style={govNumberInputStyle}
                />
              </label>
            </div>
          </div>

          {/* 性能预算 */}
          <div>
            <div style={govSubTitleStyle}>非阻塞性能</div>
            <div style={govRowStyle}>
              <span style={govRowLabelStyle}>单切片预算</span>
              <GovSlider
                value={govConfig.performance.taskBudgetMs}
                min={5} max={50} step={1}
                onCommit={(v) => updatePerformance({ taskBudgetMs: v })}
              />
              <span style={govValueStyle}>{govConfig.performance.taskBudgetMs}ms</span>
            </div>
            <div style={govRowStyle}>
              <span style={govRowLabelStyle}>批处理条数</span>
              <GovSlider
                value={govConfig.performance.chunkSize}
                min={10} max={500} step={10}
                onCommit={(v) => updatePerformance({ chunkSize: v })}
              />
              <span style={govValueStyle}>{govConfig.performance.chunkSize}</span>
            </div>
          </div>

          {/* 操作 & 审计日志 */}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              onClick={() => void handleRunCleanup('manual')}
              disabled={govRunning}
              className="glass-btn glass-btn--accent glass-btn--sm"
            >
              {govRunning ? '清理中…' : '立即执行清理'}
            </button>
            <button onClick={resetGovConfig} className="glass-btn glass-btn--sm">
              恢复默认配置
            </button>
          </div>
          {(govMsg || govError) && (
            <div style={{
              fontSize: 'var(--fs-xs)',
              color: govError ? 'var(--danger)' : 'var(--text-secondary)',
              wordBreak: 'break-all',
            }}>
              {govError ?? govMsg}
            </div>
          )}

          {govLogs.length > 0 && (
            <div>
              <div style={govSubTitleStyle}>最近清理日志（可回滚）</div>
              {govLogs.slice(0, 3).map((log) => (
                <div key={log.id} style={govLogRowStyle}>
                  <span style={{ flex: 1, fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>
                    {new Date(log.startedAt).toLocaleString()} · {log.trigger} ·{' '}
                    删除 {log.counts.removedSongs} · 歌单 {log.counts.playlistsUpdated} · 切片{' '}
                    {log.maxSliceMs.toFixed(1)}ms
                    {log.status === 'partial' ? ' · 部分完成' : ''}
                  </span>
                  <button
                    onClick={() => void handleRollback(log.id)}
                    disabled={govRunning || log.status === 'rolled_back'}
                    className="glass-btn glass-btn--sm"
                    title={log.status === 'rolled_back' ? '该次清理已回滚' : '按快照恢复本次清理的数据'}
                  >
                    {log.status === 'rolled_back' ? '已回滚' : '回滚'}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      ),
    },
    {
      title: '数据维护',
      content: (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* 统一数据备份/导入 */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 'var(--fs-xs)', letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 2 }}>
              数据备份
            </div>
            <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
              备份包含曲库、歌单、设置、播放偏好与日记，可跨设备迁移。导入采用安全合并，不删除本地独有数据。
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button onClick={handleExportBackup} style={addBtn}>
                导出备份（{songs.size} 首 / {playlistCount} 歌单）
              </button>
              <button onClick={handleImportBackup} style={addBtn}>
                导入备份
              </button>
            </div>
            {backupMsg && (
              <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', wordBreak: 'break-all' }}>
                {backupMsg}
              </div>
            )}
          </div>

          {/* 自动备份 */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <label style={{ ...labelStyle, justifyContent: 'space-between' }}>
              <span>自动备份（启动时过期即备份到 userData/backups，保留 10 份）</span>
              <input
                type="checkbox"
                checked={autoBackupEnabled}
                onChange={(e) => updateSetting('autoBackupEnabled', e.target.checked)}
                style={{ accentColor: 'var(--accent)' }}
              />
            </label>
            {autoBackupEnabled && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)' }}>
                <span>间隔</span>
                <input
                  type="number"
                  min={1}
                  max={30}
                  value={autoBackupIntervalDays}
                  onChange={(e) => {
                    const v = Math.max(1, Math.min(30, Number(e.target.value) || 7))
                    updateSetting('autoBackupIntervalDays', v)
                  }}
                  style={{
                    width: 60,
                    padding: '4px 8px',
                    borderRadius: 6,
                    background: 'var(--glass-base)',
                    border: '1px solid var(--border-subtle)',
                    color: 'var(--text-primary)',
                    fontSize: 'var(--fs-sm)',
                  }}
                />
                <span>天</span>
              </div>
            )}
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <button onClick={handleRunBackupNow} style={addBtn}>
                立即备份
              </button>
              {lastAutoBackupMs && (
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
                  最近自动备份：{new Date(lastAutoBackupMs).toLocaleString()}
                </span>
              )}
            </div>
          </div>

          {/* D7 曲库快照（离线校验） */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 'var(--fs-xs)', letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 2 }}>
              曲库快照（离线校验）
            </div>
            <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
              导出曲库快照为 JSON，可用 scripts/verify-library-integrity.cjs 离线校验数据完整性。
            </div>
            <button onClick={handleExportSnapshot} style={addBtn} disabled={songs.size === 0}>
              导出曲库快照（{songs.size} 首）
            </button>
            {exportMsg && (
              <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', wordBreak: 'break-all' }}>
                {exportMsg}
              </div>
            )}
          </div>

          {/* 清除旧缓存（可再生项：Chromium 磁盘缓存 / 崩溃转储 / 轮转旧日志 / 歌词内存缓存）
              明确不碰封面 / 曲库 / 设置 / 备份 / 授权白名单 */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 'var(--fs-xs)', letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 2 }}>
              清除旧缓存
            </div>
            <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
              清除应用运行中产生的可再生缓存：Chromium 磁盘缓存、崩溃转储、轮转旧日志与歌词内存缓存。
              不删除封面、曲库、设置、备份与已授权目录。磁盘缓存重启后自动重建。
            </div>
            <button
              onClick={handleClearOldCache}
              style={{ ...addBtn, borderColor: 'var(--border-accent)', color: 'var(--accent)' }}
              disabled={clearingCache}
            >
              {clearingCache ? '清除中…' : '清除旧缓存'}
            </button>
            {cacheMsg && (
              <div style={{ fontSize: 'var(--fs-xs)', color: cacheMsg.includes('失败') ? 'var(--danger)' : 'var(--text-muted)', wordBreak: 'break-all' }}>
                {cacheMsg}
              </div>
            )}
          </div>
        </div>
      ),
    },
    {
      title: '关于',
      content: (
        <div>
          <p style={{ color: 'var(--text-secondary)', margin: '4px 0' }}>
            {(appInfo?.name || '青焰音乐日记')}{appInfo ? ` v${appInfo.version}` : ''}
          </p>
          <p style={{ color: 'var(--text-muted)', margin: '4px 0', fontSize: 'var(--fs-sm)' }}>
            基于 Electron + React + TypeScript 构建
          </p>
          {appInfo && (
            <p style={{ color: 'var(--text-muted)', margin: '4px 0', fontSize: 'var(--fs-xs)' }}>
              Electron {appInfo.electron} · Chromium {appInfo.chrome} · Node {appInfo.node}
            </p>
          )}
        </div>
      ),
    },
    {
      // 品牌自定义（安装后）：名称 / 图标 / 快捷方式即时生效
      title: '应用品牌',
      content: (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input
              value={brandNameDraft}
              onChange={(e) => setBrandNameDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void handleSaveBrandName() }}
              placeholder="自定义应用名（留空恢复默认）"
              maxLength={60}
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

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button onClick={() => void handlePickBrandIcon()} style={addBtn}>
              选择自定义图标（.ico / .png）
            </button>
            <button onClick={() => void handleResetBranding()} style={addBtn}>
              恢复默认
            </button>
          </div>

          {branding?.iconPath && (
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
              当前自定义图标已生效（托盘 / 任务栏即时应用）
            </div>
          )}

          {brandMsg && (
            <div style={{ fontSize: 'var(--fs-xs)', color: brandMsg.includes('失败') || brandMsg.includes('仅支持') || brandMsg.includes('过长') ? 'var(--danger)' : 'var(--accent)' }}>
              {brandMsg}
            </div>
          )}

          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', lineHeight: 1.6 }}>
            · 名称生效范围：标题栏、托盘提示、桌面与开始菜单快捷方式（改名时旧快捷方式自动清理）<br />
            · 安装前自定义：构建时传 --app-name="名称" --app-icon=图标.ico（详见构建脚本）<br />
            · 恢复默认后快捷方式同步还原为「青焰音乐日记」
          </div>
        </div>
      ),
    },
  ]

  return (
    <div style={{ height: '100%', maxWidth: 1040, paddingBottom: 'var(--player-bar-height)' }}>
      <h2 style={{ marginBottom: 24 }}>设置</h2>
      {/* 双栏网格：长内容（外观/播放设置/数据治理/数据维护）独占整行，短内容双栏并排；
          P4：min(480px,100%) 防窄视口（<520px）列宽撑破容器产生横向溢出 */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(480px, 100%), 1fr))', gap: '0 24px', alignItems: 'start' }}>
        {sections.map((section) => {
          const isLong = LONG_SECTION_TITLES.has(section.title)
          return (
            <section
              key={section.title}
              style={{
                marginBottom: 24,
                gridColumn: isLong ? '1 / -1' : undefined,
              }}
            >
              <h3 style={{ fontSize: 'var(--fs-md)', fontWeight: 600, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 12 }}>
                {section.title}
              </h3>
              <div style={{ padding: '12px 16px', background: 'var(--glass-base)', borderRadius: 8, border: '1px solid var(--border-subtle)' }}>
                {section.content}
              </div>
            </section>
          )
        })}
      </div>
    </div>
  )
}

/** 长内容区块独占整行；其余区块进入双栏并排 */
const LONG_SECTION_TITLES = new Set(['外观', '播放设置', '数据治理', '数据维护'])

/** P5：治理滑条本地缓冲组件——拖动过程仅更新本地态（每帧写 localStorage 造成卡顿），
 *  pointerup / keyup（键盘步进）/ blur 时才提交到 store。
 *  必须定义在模块层：组件体内定义会让 React 每渲染视为新类型而重挂载，拖动即中断。 */
function GovSlider({ value, min, max, step, onCommit }: {
  value: number
  min: number
  max: number
  step: number
  onCommit: (v: number) => void
}) {
  const [local, setLocal] = React.useState(value)
  // 外部 value 变化 → 渲染期同步本地态（React 官方 "adjusting state during render" 模式，
  // 避免 effect 内同步 setState 触发级联渲染告警）
  const [prevValue, setPrevValue] = React.useState(value)
  if (prevValue !== value) {
    setPrevValue(value)
    setLocal(value)
  }
  const commitIfChanged = () => { if (local !== value) onCommit(local) }
  return (
    <input
      type="range" min={min} max={max} step={step}
      value={local}
      aria-label="治理配置滑条"
      onChange={(e) => setLocal(parseInt(e.target.value))}
      onPointerUp={commitIfChanged}
      onKeyUp={commitIfChanged}
      onBlur={commitIfChanged}
      style={govSliderStyle}
    />
  )
}

/** 字体大小步长按钮（±2px） */
const fontStepBtn: React.CSSProperties = {
  minWidth: 44, padding: '4px 8px', borderRadius: 6,
  background: 'var(--glass-subtle)', border: '1px solid var(--border-subtle)',
  color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 'var(--fs-xs)',
  fontFamily: 'var(--font-mono)',
}

const folderStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 8,
  padding: '6px 8px', background: 'var(--glass-base)',
  borderRadius: 4, marginBottom: 4,
}

const addBtn: React.CSSProperties = {
  padding: '6px 14px', borderRadius: 6,
  border: '1px dashed var(--border-glass)', background: 'transparent',
  color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 'var(--fs-sm)', marginTop: 4,
}

// C3：授权确认条样式
const authConfirmStyle: React.CSSProperties = {
  padding: '10px 12px', borderRadius: 6,
  border: '1px solid var(--border-accent)',
  background: 'var(--accent-light)',
  marginBottom: 8,
}

const labelStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 8,
  padding: '6px 0', cursor: 'pointer', fontSize: 'var(--fs-md)', color: 'var(--text-primary)',
}

// ===== 数据治理面板样式 =====

const govMetricStyle: React.CSSProperties = {
  flex: 1,
  padding: '8px 10px',
  background: 'var(--glass-base)',
  borderRadius: 6,
  border: '1px solid var(--border-subtle)',
}

const govMetricLabelStyle: React.CSSProperties = {
  fontSize: 'var(--fs-xs)',
  color: 'var(--text-muted)',
  marginBottom: 2,
}

const govSubTitleStyle: React.CSSProperties = {
  fontSize: 'var(--fs-xs)',
  color: 'var(--text-muted)',
  textTransform: 'uppercase',
  letterSpacing: '0.06em',
  marginBottom: 6,
}

const govRowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  padding: '4px 0',
}

const govRowLabelStyle: React.CSSProperties = {
  fontSize: 'var(--fs-xs)',
  color: 'var(--text-muted)',
  minWidth: 92,
}

const govSliderStyle: React.CSSProperties = {
  flex: 1,
  accentColor: 'var(--accent)',
}

const govValueStyle: React.CSSProperties = {
  fontSize: 'var(--fs-xs)',
  color: 'var(--text-secondary)',
  minWidth: 48,
  textAlign: 'right',
}

const govSelectStyle: React.CSSProperties = {
  padding: '4px 8px',
  borderRadius: 6,
  border: '1px solid var(--border-subtle)',
  background: 'var(--glass-base)',
  color: 'var(--text-primary)',
  fontSize: 'var(--fs-sm)',
}

const govNumberGridStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '1fr 1fr',
  gap: 8,
}

const govNumberStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  fontSize: 'var(--fs-xs)',
  color: 'var(--text-secondary)',
}

const govNumberInputStyle: React.CSSProperties = {
  width: 80,
  padding: '4px 6px',
  borderRadius: 6,
  border: '1px solid var(--border-subtle)',
  background: 'var(--glass-base)',
  color: 'var(--text-primary)',
  fontSize: 'var(--fs-sm)',
}

const govLogRowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '4px 0',
  borderBottom: '1px solid var(--border-subtle)',
}