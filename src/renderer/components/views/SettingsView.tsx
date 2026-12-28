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
import { useLibraryStore } from '@/stores/libraryStore'
import { useGovernanceStore } from '@/stores/governanceStore'
import { CLEANUP_RULE_META, SYNC_HARD_BUDGET_MS } from '@/services/governance/config'
import { Icon, type IconName } from '@/components/Icon'
import { pageContainerStyle } from '@/components/layout/pageLayout'
import { AudioQualitySection } from './AudioQualitySection'
import { PluginManager } from '@/plugins/PluginManager'
import { PluginStatus } from '@/plugins/interfaces'
import { usePlaylistStore } from '@/stores/playlistStore'
import { buildBackup, importBackup, runAutoBackup } from '@/services/DataBackup'
import { clearLyricCache } from '@/services/LyricCache'
import { clampNumber } from '@/utils/helpers'
import { rescanLibraryFolders } from '@/utils/rescanLibraryFolders'
import type { CleanupRuleId, CleanupTrigger } from '@/types'
import type { LaunchPrefs } from '@/types/api'
import { AUDIO_EXTS } from '../../../shared/audio-formats'

const IS_WINDOWS = typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent)
const IS_MAC = typeof navigator !== 'undefined' && /Macintosh|Mac OS X/i.test(navigator.userAgent)
const SUPPORTED_AUDIO_LABEL = AUDIO_EXTS.map((ext) => ext.slice(1).toUpperCase()).join(' / ')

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




export function SettingsView() {
  const musicFolders = useSettingsStore((s) => s.musicFolders)
  const setMusicFolders = useSettingsStore((s) => s.setMusicFolders)
  const rememberLastPosition = useSettingsStore((s) => s.rememberLastPosition)
  const showWelcome = useSettingsStore((s) => s.showWelcome)
  const updateReminderEnabled = useSettingsStore((s) => s.updateReminderEnabled)
  const autoBackupEnabled = useSettingsStore((s) => s.autoBackupEnabled)
  const autoBackupIntervalDays = useSettingsStore((s) => s.autoBackupIntervalDays)
  const contractRemindDays = useSettingsStore((s) => s.contractRemindDays ?? 7)
  const updateSetting = useSettingsStore((s) => s.updateSetting)

  // ===== 启动偏好（主进程为真相源：冷启动首帧可读，故不写入渲染层 settingsStore）=====
  const [launchPrefs, setLaunchPrefsState] = React.useState<LaunchPrefs>({
    fileAssocMiniOnly: true,
    miniAlwaysOnTop: true,
    trayClickMini: false,
    miniAutoHideOnMain: true,
  })
  React.useEffect(() => {
    void window.electronAPI?.getLaunchPrefs?.().then(setLaunchPrefsState).catch(() => {})
  }, [])
  const changeLaunchPref = (key: keyof LaunchPrefs, checked: boolean) => {
    setLaunchPrefsState((prev) => ({ ...prev, [key]: checked }))
    void window.electronAPI?.setLaunchPrefs?.({ [key]: checked })
      .then(setLaunchPrefsState)
      .catch(() => {})
  }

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

  const setFolders = useLibraryStore((s) => s.setFolders)
  const scanFolder = useLibraryStore((s) => s.scanFolder)
  const isLoading = useLibraryStore((s) => s.isLoading)
  // 扫描状态（与 isLoading 分离）：仅展示进度与结果，不遮挡页面
  const scanning = useLibraryStore((s) => s.scanning)
  const scanProgress = useLibraryStore((s) => s.scanProgress)
  const scanScope = useLibraryStore((s) => s.scanScope)
  const scanTraversal = useLibraryStore((s) => s.scanTraversal)
  const scanResult = useLibraryStore((s) => s.scanResult)

  // D7：曲库快照导出（供 scripts/verify-library-integrity.cjs 离线校验）
  const songs = useLibraryStore((s) => s.songs)
  const artists = useLibraryStore((s) => s.artists)
  const albums = useLibraryStore((s) => s.albums)
  const playlistCount = usePlaylistStore((s) => s.playlists.length)
  const [exportMsg, setExportMsg] = React.useState<string | null>(null)
  // 清除旧缓存反馈（数据维护分区展示）
  const [cacheMsg, setCacheMsg] = React.useState<string | null>(null)
  const [clearingCache, setClearingCache] = React.useState(false)
  // 数据备份：导出/导入/自动备份 反馈与最近自动备份时间
  const [backupMsg, setBackupMsg] = React.useState<string | null>(null)
  const [lastAutoBackupMs, setLastAutoBackupMs] = React.useState<number | null>(null)

  // R10：全局快捷键注册结果（主进程回报：哪些组合被占用 / 注册失败）
  const [shortcutResults, setShortcutResults] = React.useState<
    Array<{ label: string; ok: boolean; primary: string; fallback: string | null }>
  >([])
  React.useEffect(() => {
    // 主动拉取主进程缓存（首启时一次性广播可能早于本组件挂载），并保留后续推送订阅
    let cancelled = false
    void window.electronAPI?.getShortcutRegisterResults?.().then((results) => {
      if (!cancelled && Array.isArray(results)) setShortcutResults(results)
    })
    const off = window.electronAPI?.onShortcutRegisterResults?.(setShortcutResults)
    return () => { cancelled = true; off?.() }
  }, [])
  const failedShortcuts = shortcutResults.filter((r) => !r.ok)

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

  // 插件注册 / 启用 / 失败状态变化实时驱动重渲染（注册、restoreEnabled 异步生效、
  // 启用失败转 ERROR 均走 onStateChange），替代原 800ms 一次性延时刷新——
  // 异步恢复超过 800ms 时列表勾选状态会停在旧值
  React.useEffect(() => pm.onStateChange(() => setPluginRefresh((n) => n + 1)), [pm])

  const handleTogglePlugin = async (id: string, enabled: boolean) => {
    await pm.setEnabled(id, enabled)
    setPluginRefresh((n) => n + 1)
  }

  // P1-#2: 插件启用失败后重试（重新走 onLoad + onEnable，并刷新列表）
  const handleRetryPlugin = async (id: string) => {
    await pm.setEnabled(id, true)
    setPluginRefresh((n) => n + 1)
  }

  const handleAddFolder = async () => {
    if (!desktopOnly(setFolderMsg)) return
    setFolderMsg(null)
    const path = await window.electronAPI.openDirectory()
    if (!path) return
    // 不能扫描的目录不允许加入（系统目录 / 整个磁盘 / 不存在 / 无读取权限）：
    // 这类目录要么扫不出东西，要么带来整盘遍历与权限报错，提前拦掉并说明原因。
    const check = await window.electronAPI.validateMusicRoot?.(path)
    if (check && !check.ok) {
      setFolderMsg(check.reason ?? '该文件夹不能添加为音乐库')
      return
    }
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

  /** L5：重新扫描入口单一真源；扫描进度与结果横幅仍由音乐库页 store 状态展示 */
  const handleRescanFolders = async () => {
    if (scanning || isLoading || pendingDir) return
    if (musicFolders.length === 0) {
      setFolderMsg('请先添加音乐文件夹')
      return
    }
    setFolderMsg(null)
    const { failed } = await rescanLibraryFolders(useLibraryStore.getState(), musicFolders)
    if (failed.length > 0) {
      setFolderMsg(`${failed.length} 个文件夹扫描失败：${failed.map((f) => `${f.folder}（${f.reason}）`).join('、')}`)
      return
    }
    setFolderMsg(`已重新扫描 ${musicFolders.length} 个文件夹并清理失效条目`)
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
            ? `导入完成：新增歌曲 ${result.stats.songsAdded}、更新 ${result.stats.songsUpdated}、歌单 +${result.stats.playlistsAdded}、取证记录 +${result.stats.infringementReportsAdded}、偏好 ${result.stats.storageMerged.length} 项`
            : result.rolledBack
              ? `导入失败，已回滚（数据保持导入前状态）：${result.errors.join('；')}`
              : `导入失败：${result.errors.join('；')}`,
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

  const sections = [
    {
      title: '通用',
      content: (
        <>
          {/* T9：欢迎页开关（与欢迎页「不再显示」勾选写同一持久化键） */}
          <label style={labelStyle}>
            <input
              type="checkbox"
              checked={showWelcome}
              onChange={(e) => updateSetting('showWelcome', e.target.checked)}
              style={checkboxStyle}
            />
            <span style={{ flex: 1 }}>启动时显示欢迎页（关闭后启动直接进入应用）</span>
          </label>
          <label style={labelStyle}>
            <input
              type="checkbox"
              checked={launchPrefs.fileAssocMiniOnly}
              onChange={(e) => changeLaunchPref('fileAssocMiniOnly', e.target.checked)}
              style={checkboxStyle}
            />
            <span style={{ flex: 1 }}>文件关联时仅显示迷你播放器（不弹出主窗口）</span>
          </label>
          {/* 设为默认音频播放器：安装时已注册文件关联，运行时引导用户在系统设置中确认默认程序 */}
          <div style={{
            display: 'flex', flexDirection: 'column', gap: 6, padding: '10px 12px', borderRadius: 8,
            border: '1px solid var(--border-subtle)', background: 'var(--glass-subtle)',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontSize: 'var(--fs-sm)', fontWeight: 600, color: 'var(--text-primary)' }}>
                设为默认音频播放器
              </span>
              {IS_WINDOWS && (
                <button
                  onClick={() => void window.electronAPI?.openDefaultApps?.()}
                  style={{
                    border: '1px solid var(--border-subtle)', background: 'var(--glass-hover)',
                    color: 'var(--text-primary)', borderRadius: 8, padding: '4px 10px',
                    cursor: 'pointer', fontSize: 'var(--fs-xs)', flexShrink: 0,
                  }}
                >
                  打开系统默认应用设置
                </button>
              )}
            </div>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', lineHeight: 1.6 }}>
              支持播放格式：{SUPPORTED_AUDIO_LABEL}（另可关联 .lrc 歌词）。
            </div>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', lineHeight: 1.6 }}>
              安装时已为上述格式注册文件关联，双击即可唤起应用。设为系统默认需由你在系统设置中确认，应用不会静默修改默认程序；
              {IS_WINDOWS
                ? '点击上方按钮打开「默认应用 → 音乐播放器」，选择 MusicPlayer（系统层标识，固定不随品牌名变化；应用品牌名可在「个性主题」自定义）。'
                : IS_MAC
                  ? 'macOS：在访达中右键音频文件 → 显示简介 → 打开方式 → 全部更改。'
                  : 'Linux：在桌面环境的「默认应用 → 音乐」中选择本应用。'}
            </div>
          </div>
          <label style={labelStyle}>
            <input
              type="checkbox"
              checked={launchPrefs.miniAlwaysOnTop}
              onChange={(e) => changeLaunchPref('miniAlwaysOnTop', e.target.checked)}
              style={checkboxStyle}
            />
            <span style={{ flex: 1 }}>迷你播放器始终置顶</span>
          </label>
          <label style={labelStyle}>
            <input
              type="checkbox"
              checked={launchPrefs.miniAutoHideOnMain}
              onChange={(e) => changeLaunchPref('miniAutoHideOnMain', e.target.checked)}
              style={checkboxStyle}
            />
            <span style={{ flex: 1 }}>主界面打开时自动收起迷你播放器（主界面最小化或隐藏后自动回来）</span>
          </label>
          <label style={labelStyle}>
            <input
              type="checkbox"
              checked={launchPrefs.trayClickMini}
              onChange={(e) => changeLaunchPref('trayClickMini', e.target.checked)}
              style={checkboxStyle}
            />
            <span style={{ flex: 1 }}>托盘图标单击打开播放器主界面（勾选则改用迷你播放器；Alt+M 全局唤起）</span>
          </label>
          {/* R10：全局快捷键注册结果——被系统占用 / 注册失败的组合在此明示，避免静默失效 */}
          {failedShortcuts.length > 0 && (
            <div style={{
              fontSize: 'var(--fs-xs)', color: 'var(--warning, #f5a524)',
              display: 'flex', flexDirection: 'column', gap: 3,
              padding: '8px 10px', borderRadius: 8,
              border: '1px solid color-mix(in srgb, var(--warning, #f5a524) 35%, transparent)',
              background: 'color-mix(in srgb, var(--warning, #f5a524) 8%, transparent)',
            }}>
              <span style={{ fontWeight: 600 }}>部分全局快捷键未能注册（可能被其他程序占用）：</span>
              {failedShortcuts.map((r) => (
                <span key={r.label} style={{ wordBreak: 'break-all' }}>
                  {r.label}：{r.primary}{r.fallback ? `（备用 ${r.fallback}）` : ''} 均不可用
                </span>
              ))}
            </div>
          )}
          {/* 更新提醒：独立于自动更新（仅提醒，不下载不安装；默认关闭，开启后启动时联网检查一次） */}
          <label style={labelStyle}>
            <input
              type="checkbox"
              checked={updateReminderEnabled}
              onChange={(e) => updateSetting('updateReminderEnabled', e.target.checked)}
              style={checkboxStyle}
            />
            <span style={{ flex: 1 }}>更新提醒（启动时检查一次新版本，发现后在顶部横幅提示；不自动下载）</span>
          </label>
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: -2, paddingLeft: 2, lineHeight: 1.5 }}>
            开启后每次启动会联网检查一次：自动更新已启用时走其更新源，否则仅查询 GitHub Releases；只提醒，不下载不安装，下载与安装仍在「关于」页手动操作。关闭后不影响「关于」页手动「检查更新」。
          </div>
          {/* 签约到期提醒提前天数（§9.18 批次 2：默认 7 天，改后立即重扫生效） */}
          <label style={labelStyle}>
            <span style={{ flex: 1 }}>签约到期提醒：合同到期前</span>
            <input
              type="number"
              min={1}
              max={90}
              value={contractRemindDays}
              onChange={(e) => {
                const v = Math.max(1, Math.min(90, Math.round(Number(e.target.value) || 7)))
                updateSetting('contractRemindDays', v)
              }}
              style={{ ...govNumberInputStyle, width: 64 }}
            />
            <span>天</span>
          </label>
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: -2, paddingLeft: 2, lineHeight: 1.5 }}>
            启动时以及曲库 / 本项变化后扫描签约合同，临期或过期在主窗口顶部横幅提醒；长期有效（未设到期日）的合同不提醒。
          </div>
        </>
      ),
    },
    {
      title: '音乐文件夹',
      content: (
        <>
          {musicFolders.length === 0 && !pendingDir && (
            <div style={emptyHintStyle}>尚未添加音乐文件夹，添加后会扫描本地曲目并自动入库。</div>
          )}
          {musicFolders.map((folder, i) => (
            <div key={i} style={folderStyle}>
              <Icon name="FolderOpen" size="xs" style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
              <span style={{ flex: 1, fontSize: 'var(--fs-sm)', wordBreak: 'break-all' }}>{folder}</span>
              {/* 多目录扫描时标出当前正在扫描的那一个，避免"到底在扫哪个文件夹"的疑惑 */}
              {scanning && scanScope?.folder === folder && (
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)', flexShrink: 0 }}>扫描中</span>
              )}
              <button
                onClick={() => handleRemoveFolder(i)}
                className="glass-btn glass-btn--danger glass-btn--sm"
                title="移除文件夹"
                aria-label="移除文件夹"
              >
                <Icon name="Trash2" size="xs" />
              </button>
            </div>
          ))}
          {/* P3：分区提示（重复添加 / 授权失败 / 重扫结果） */}
          {folderMsg && (
            <div style={{
              fontSize: 'var(--fs-xs)',
              color: folderMsg.includes('已在列表') ? 'var(--accent)'
                : folderMsg.startsWith('已重新扫描') ? 'var(--text-muted)' : 'var(--danger)',
              marginBottom: 8,
            }}>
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
          <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
            <button onClick={handleAddFolder} className="glass-btn" disabled={isLoading || scanning || !!pendingDir}>
              {scanning ? '扫描中…' : '+ 添加文件夹'}
            </button>
            <button
              onClick={() => void handleRescanFolders()}
              className="glass-btn"
              disabled={isLoading || scanning || !!pendingDir || musicFolders.length === 0}
              title="重新扫描全部音乐文件夹"
            >
              重新扫描
            </button>
          </div>
          {/* 扫描状态：进度随分批入库推进；完成后展示本次结果，避免"点了没反应" */}
          {scanning && (
            <div role="status" style={{ marginTop: 8, fontSize: 'var(--fs-xs)', color: 'var(--accent)', wordBreak: 'break-all' }}>
              {scanScope && scanScope.total > 1 ? `第 ${scanScope.index}/${scanScope.total} 个文件夹 · ` : ''}
              {scanProgress
                ? `已处理 ${scanProgress.done}/${scanProgress.total} 首（${Math.round((scanProgress.done / Math.max(1, scanProgress.total)) * 100)}%），新歌会边扫边出现在音乐库`
                : scanTraversal
                  ? `遍历中：已访问 ${scanTraversal.dirs} 个目录 · 发现 ${scanTraversal.files} 首${
                      scanTraversal.skippedDirs > 0 ? ` · 跳过 ${scanTraversal.skippedDirs} 个系统目录` : ''
                    }${scanTraversal.failedDirs > 0 ? ` · ${scanTraversal.failedDirs} 个目录无法读取` : ''
                    } · ${scanTraversal.currentDir}`
                  : '准备中（正在遍历文件夹）…'}
            </div>
          )}
          {!scanning && scanResult && (
            <div style={{ marginTop: 8, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
              上次扫描：已扫过 {scanResult.existing} 首，本次新增 {scanResult.added} 首（文件夹内共 {scanResult.scanned} 首音频）
            </div>
          )}
          {!scanning && scanResult && scanResult.failedDirs > 0 && (
            <div style={{ marginTop: 4, fontSize: 'var(--fs-xs)', color: 'var(--danger)', wordBreak: 'break-all' }}>
              {scanResult.failedDirs} 个目录无法读取
              {scanResult.failedPaths.length > 0
                ? `：${scanResult.failedPaths.join('、')}${scanResult.failedDirs > scanResult.failedPaths.length ? ' 等' : ''}`
                : '（详见扫描日志）'}
              。可检查该目录的访问权限，或移除后重新添加。
            </div>
          )}
        </>
      ),
    },
    {
      title: '播放设置',
      content: (
        <>
          <label style={labelStyle}>
            <input
              type="checkbox"
              checked={rememberLastPosition}
              onChange={(e) => updateSetting('rememberLastPosition', e.target.checked)}
              style={checkboxStyle}
            />
            <span style={{ flex: 1 }}>记住最后播放位置</span>
          </label>
        </>
      ),
    },
    {
      title: '音质与输出',
      content: <AudioQualitySection />,
    },
    {
      title: '插件',
      content: (
        <>
          {pluginList.length === 0 && <div style={emptyHintStyle}>暂无已安装插件</div>}
          {pluginList.map((p) => {
            const isError = p.status === PluginStatus.ERROR
            return (
              <div key={p.id} style={{ padding: '6px 0' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="checkbox"
                    id={`plugin-toggle-${p.id}`}
                    checked={p.status === PluginStatus.ENABLED}
                    onChange={(e) => handleTogglePlugin(p.id, e.target.checked)}
                    style={checkboxStyle}
                  />
                  <label
                    htmlFor={`plugin-toggle-${p.id}`}
                    style={{ fontSize: 'var(--fs-md)', flex: 1, minWidth: 0, cursor: 'pointer', color: 'var(--text-primary)' }}
                  >
                    {p.name}（{p.version}）
                  </label>
                  {/* P1-#2: 启用失败 → 红色徽标 + 重试按钮，失败原因换行展示 */}
                  {isError && (
                    <>
                      <span style={{
                        fontSize: 'var(--fs-xs)', padding: '1px 6px', borderRadius: 4,
                        background: 'var(--danger-bg-strong)', color: 'var(--danger)',
                        border: '1px solid color-mix(in srgb, var(--danger) 40%, transparent)',
                        flexShrink: 0,
                      }}>
                        启用失败
                      </span>
                      <button
                        onClick={() => handleRetryPlugin(p.id)}
                        title="重新启用该插件"
                        style={{
                          background: 'transparent', border: '1px solid var(--border-accent)',
                          borderRadius: 4, color: 'var(--accent)', fontSize: 'var(--fs-xs)',
                          padding: '2px 8px', cursor: 'pointer', flexShrink: 0,
                        }}
                      >
                        重试
                      </button>
                    </>
                  )}
                </div>
                {isError && p.error && (
                  <div style={{
                    marginTop: 6, marginLeft: 24,
                    fontSize: 'var(--fs-xs)', color: 'var(--danger)', background: 'var(--danger-bg)',
                    borderRadius: 4, padding: '4px 8px',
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* 实时同步指标（SLA 100ms）：随可用宽度自动换列，窄窗不挤压 */}
          <div style={govMetricGridStyle}>
            <div style={govMetricStyle}>
              <div style={govMetricLabelStyle}>同步 P95</div>
              <div style={govMetricValueStyle}>
                {govMetrics.p95LatencyMs.toFixed(1)}ms
              </div>
            </div>
            <div style={govMetricStyle}>
              <div style={govMetricLabelStyle}>最大延迟</div>
              <div style={govMetricValueStyle}>
                {govMetrics.maxLatencyMs.toFixed(1)}ms
              </div>
            </div>
            <div style={govMetricStyle}>
              <div style={govMetricLabelStyle}>超时次数</div>
              <div style={{
                ...govMetricValueStyle,
                color: govMetrics.violations > 0 ? 'var(--danger)' : 'var(--success)',
              }}>
                {govMetrics.violations}/{govMetrics.total}
              </div>
            </div>
            <div style={govMetricStyle}>
              <div style={govMetricLabelStyle}>清理切片峰值</div>
              <div style={govMetricValueStyle}>
                {(govReport?.maxSliceMs ?? 0).toFixed(1)}ms
              </div>
            </div>
          </div>
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', lineHeight: 1.5 }}>
            硬性指标：数据变更 → 视图 / 缓存刷新 ≤ {SYNC_HARD_BUDGET_MS}ms；
            单次清理切片 ≤ {govConfig.performance.taskBudgetMs}ms（上限 50ms）。
          </div>

          {/* 双栏：左列行为策略 / 右列规则与阈值；窄窗自动回落单栏 */}
          <div style={govColumnsStyle}>
            <div style={govColumnStyle}>
              {/* 实时同步配置 */}
              <div>
                <div style={blockTitleStyle}>实时数据更新</div>
                <label style={labelStyle}>
                  <input
                    type="checkbox"
                    checked={govConfig.realtime.enabled}
                    onChange={(e) => updateRealtime({ enabled: e.target.checked })}
                    style={checkboxStyle}
                  />
                  <span style={{ flex: 1 }}>启用文件系统实时同步（chokidar）</span>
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
                    style={checkboxStyle}
                  />
                  <span style={{ flex: 1 }}>文件变更后触发校验清理</span>
                </label>
                <label style={labelStyle}>
                  <input
                    type="checkbox"
                    checked={govConfig.realtime.onMutationCleanup}
                    onChange={(e) => updateRealtime({ onMutationCleanup: e.target.checked })}
                    style={checkboxStyle}
                  />
                  <span style={{ flex: 1 }}>用户操作（歌单 / 编辑）后触发校验清理</span>
                </label>
                <label style={labelStyle}>
                  <input
                    type="checkbox"
                    checked={govConfig.realtime.onStartupCleanup}
                    onChange={(e) => updateRealtime({ onStartupCleanup: e.target.checked })}
                    style={checkboxStyle}
                  />
                  <span style={{ flex: 1 }}>启动后执行一次清理</span>
                </label>
              </div>

              {/* 周期检测 */}
              <div>
                <div style={blockTitleStyle}>周期检测</div>
                <label style={labelStyle}>
                  <input
                    type="checkbox"
                    checked={govConfig.schedule.enabled}
                    onChange={(e) => updateSchedule({ enabled: e.target.checked })}
                    style={checkboxStyle}
                  />
                  <span style={{ flex: 1 }}>启用定时清理（与变更触发构成双重机制）</span>
                </label>
                <div style={govRowStyle}>
                  <span style={govRowLabelStyle}>检测间隔</span>
                  <select
                    value={govConfig.schedule.intervalMs}
                    onChange={(e) => updateSchedule({ intervalMs: parseInt(e.target.value) })}
                    aria-label="定时清理检测间隔"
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

              {/* 性能预算 */}
              <div>
                <div style={blockTitleStyle}>非阻塞性能</div>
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
            </div>

            <div style={govColumnStyle}>
              {/* 清理规则：说明文字置于规则名下方，避免右侧远端对齐造成阅读断层 */}
              <div>
                <div style={blockTitleStyle}>清理规则</div>
                {(Object.keys(CLEANUP_RULE_META) as CleanupRuleId[]).map((ruleId) => (
                  <label key={ruleId} style={govRuleStyle} title={CLEANUP_RULE_META[ruleId].description}>
                    <input
                      type="checkbox"
                      checked={govConfig.rules[ruleId].enabled}
                      onChange={(e) => toggleRule(ruleId, e.target.checked)}
                      style={{ ...checkboxStyle, marginTop: 2 }}
                    />
                    <span style={govRuleTextStyle}>
                      <span style={{ fontSize: 'var(--fs-md)', color: 'var(--text-primary)' }}>
                        {CLEANUP_RULE_META[ruleId].label}
                      </span>
                      <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', lineHeight: 1.5 }}>
                        {CLEANUP_RULE_META[ruleId].description}
                      </span>
                    </span>
                  </label>
                ))}
              </div>

              {/* 保留期 */}
              <div>
                <div style={blockTitleStyle}>数据过期阈值</div>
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
            </div>
          </div>

          {/* 操作 & 审计日志 */}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              onClick={() => void handleRunCleanup('manual')}
              disabled={govRunning}
              className="glass-btn glass-btn--accent"
            >
              {govRunning ? '清理中…' : '立即执行清理'}
            </button>
            <button onClick={resetGovConfig} className="glass-btn">
              恢复默认配置
            </button>
          </div>
          {(govMsg || govError) && (
            <div
              role="status"
              style={{
                fontSize: 'var(--fs-xs)',
                color: govError ? 'var(--danger)' : 'var(--text-secondary)',
                wordBreak: 'break-all',
              }}
            >
              {govError ?? govMsg}
            </div>
          )}

          {govLogs.length > 0 && (
            <div>
              <div style={blockTitleStyle}>最近清理日志（可回滚）</div>
              {govLogs.slice(0, 3).map((log) => (
                <div key={log.id} style={govLogRowStyle}>
                  <span style={{ flex: 1, fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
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
        <div style={maintenanceGridStyle}>
          {/* 数据备份（含自动备份）：左侧主卡片 */}
          <div style={subCardStyle}>
            <div style={blockTitleStyle}>数据备份</div>
            <div style={hintStyle}>
              备份包含曲库（含版权记录与签约合同）、侵权取证记录、歌单、设置、播放偏好与日记，可跨设备迁移。导入采用安全合并，不删除本地独有数据。
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button onClick={handleExportBackup} className="glass-btn glass-btn--accent">
                导出备份（{songs.size} 首 / {playlistCount} 歌单）
              </button>
              <button onClick={handleImportBackup} className="glass-btn">
                导入备份
              </button>
            </div>
            {backupMsg && (
              <div role="status" style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', wordBreak: 'break-all', lineHeight: 1.5 }}>
                {backupMsg}
              </div>
            )}

            {/* 自动备份 */}
            <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <label style={{ ...labelStyle, padding: 0, alignItems: 'flex-start' }}>
                <input
                  type="checkbox"
                  checked={autoBackupEnabled}
                  onChange={(e) => updateSetting('autoBackupEnabled', e.target.checked)}
                  style={{ ...checkboxStyle, marginTop: 2 }}
                />
                <span style={{ flex: 1, fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                  自动备份（启动时过期即备份到 userData/backups，保留 10 份）
                </span>
              </label>
              {autoBackupEnabled && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', paddingLeft: 24 }}>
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
                    style={{ ...govNumberInputStyle, width: 64 }}
                  />
                  <span>天</span>
                </div>
              )}
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', paddingLeft: 24 }}>
                <button onClick={handleRunBackupNow} className="glass-btn">
                  立即备份
                </button>
                {lastAutoBackupMs && (
                  <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
                    最近自动备份：{new Date(lastAutoBackupMs).toLocaleString()}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* 右侧两张工具卡：窄窗自动落到主卡片下方 */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {/* D7 曲库快照（离线校验） */}
            <div style={subCardStyle}>
              <div style={blockTitleStyle}>曲库快照（离线校验）</div>
              <div style={hintStyle}>
                导出曲库快照为 JSON，可用 scripts/verify-library-integrity.cjs 离线校验数据完整性。
              </div>
              <button
                onClick={handleExportSnapshot}
                className="glass-btn"
                style={{ alignSelf: 'flex-start' }}
                disabled={songs.size === 0}
              >
                导出曲库快照（{songs.size} 首）
              </button>
              {exportMsg && (
                <div role="status" style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', wordBreak: 'break-all', lineHeight: 1.5 }}>
                  {exportMsg}
                </div>
              )}
            </div>

            {/* 清除旧缓存（可再生项：Chromium 磁盘缓存 / 崩溃转储 / 轮转旧日志 / 歌词内存缓存）
                明确不碰封面 / 曲库 / 设置 / 备份 / 授权白名单 */}
            <div style={subCardStyle}>
              <div style={blockTitleStyle}>清除旧缓存</div>
              <div style={hintStyle}>
                清除应用运行中产生的可再生缓存：Chromium 磁盘缓存、崩溃转储、轮转旧日志与歌词内存缓存。
                不删除封面、曲库、设置、备份与已授权目录。磁盘缓存重启后自动重建。
              </div>
              <button
                onClick={handleClearOldCache}
                className="glass-btn"
                style={{ alignSelf: 'flex-start' }}
                disabled={clearingCache}
              >
                {clearingCache ? '清除中…' : '清除旧缓存'}
              </button>
              {cacheMsg && (
                <div
                  role="status"
                  style={{
                    fontSize: 'var(--fs-xs)',
                    color: cacheMsg.includes('失败') ? 'var(--danger)' : 'var(--text-muted)',
                    wordBreak: 'break-all',
                    lineHeight: 1.5,
                  }}
                >
                  {cacheMsg}
                </div>
              )}
            </div>
          </div>
        </div>
      ),
    },
  ]

  /** 分区卡片（h3 标题 + 内容）：网格与流式分列两种容器共用同一渲染 */
  const renderSectionCard = (section: typeof sections[number]) => (
    <div style={cardStyle}>
      <h3 style={sectionTitleStyle}>
        <Icon
          name={SECTION_ICONS[section.title] ?? 'Settings'}
          size="sm"
          style={{ color: 'var(--accent)', flexShrink: 0 }}
        />
        {section.title}
      </h3>
      {section.content}
    </div>
  )

  return (
    <div style={pageStyle}>
      {/* 页头：标题 + 一句话说明（与个性主题页同一套视觉层级） */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <h2 style={pageTitleStyle}>
          <Icon name="Settings" size="md" style={{ color: 'var(--accent)' }} />
          设置
        </h2>
        <p style={{ margin: 0, fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>
          管理启动行为、播放输出与本地数据
        </p>
      </div>
      {/* 分组渲染：按主题分 3 组。纯常规区块组走流式分列（.settings-cards，列高随内容自动平衡），
          含长区块（音质与输出/数据治理/数据维护）的组仍走等高网格、长区块跨整行。
          h3 section 标题保持不变，兼容既有 E2E 断言（h2 设置 + h3 通用/音乐文件夹/播放设置/数据治理） */}
      {SETTINGS_GROUPS.map((group) => {
        const groupSections = group.items
          .map((t) => sections.find((s) => s.title === t))
          .filter((s): s is typeof sections[number] => Boolean(s))
        if (groupSections.length === 0) return null
        // 含长区块的组用网格（长区块独占整行）；其余组用流式分列，
        // 避免「通用」高卡与「播放设置」矮卡同行时矮卡下方留出大片空白
        const hasLong = groupSections.some((s) => LONG_SECTION_TITLES.has(s.title))
        return (
          <div key={group.title} style={{ display: 'flex', flexDirection: 'column' }}>
            <div style={groupHeaderStyle}>
              <span style={groupTitleStyle}>{group.title}</span>
              <span style={{ flex: 1, height: 1, background: 'var(--border-subtle)' }} />
            </div>
            {hasLong ? (
              /* 等高网格：min(420px,100%) 保证窄视口列宽不撑破容器（P4 回归） */
              <div style={sectionGridStyle}>
                {groupSections.map((section) => {
                  const isLong = LONG_SECTION_TITLES.has(section.title)
                  return (
                    <section
                      key={section.title}
                      style={{ minWidth: 0, gridColumn: isLong ? '1 / -1' : undefined }}
                    >
                      {renderSectionCard(section)}
                    </section>
                  )
                })}
              </div>
            ) : (
              /* 流式分列：按卡片实际内容高度自动平衡各列（内容增减时浏览器自动重排） */
              <div className="settings-cards">
                {groupSections.map((section) => (
                  <section key={section.title} style={{ minWidth: 0 }}>
                    {renderSectionCard(section)}
                  </section>
                ))}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

/** 长内容区块独占整行；其余区块双栏并排 */
const LONG_SECTION_TITLES = new Set(['音质与输出', '数据治理', '数据维护'])

/** h3 分区标题图标（与个性主题页一致的语义图标） */
const SECTION_ICONS: Record<string, IconName> = {
  '通用': 'SlidersHorizontal',
  '音乐文件夹': 'FolderOpen',
  '播放设置': 'PlayCircle',
  '音质与输出': 'Volume2',
  '插件': 'Puzzle',
  '数据治理': 'Shield',
  '数据维护': 'HardDrive',
}

/** 设置页分组：基础（两个单开关 + 文件夹/插件 2×2 平衡排布） / 音频输出 / 数据管理 */
const SETTINGS_GROUPS: Array<{ title: string; items: string[] }> = [
  { title: '基本设置', items: ['通用', '播放设置', '音乐文件夹', '插件'] },
  { title: '音频输出', items: ['音质与输出'] },
  { title: '数据管理', items: ['数据治理', '数据维护'] },
]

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

// ===== 页面 / 分组 / 卡片 =====

const pageStyle: React.CSSProperties = {
  ...pageContainerStyle,
  gap: 20,
}

const pageTitleStyle: React.CSSProperties = {
  fontSize: 'var(--fs-2xl)',
  fontWeight: 700,
  color: 'var(--text-primary)',
  margin: 0,
  display: 'flex',
  alignItems: 'center',
  gap: 8,
}

const groupHeaderStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  marginBottom: 12,
}

const groupTitleStyle: React.CSSProperties = {
  fontSize: 'var(--fs-sm)',
  fontWeight: 600,
  color: 'var(--text-secondary)',
  whiteSpace: 'nowrap',
}

const sectionGridStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(420px, 100%), 1fr))',
  gap: 16,
  alignItems: 'start',
}

const cardStyle: React.CSSProperties = {
  padding: 14,
  background: 'var(--glass-base)',
  borderRadius: 10,
  border: '1px solid var(--border-subtle)',
}

const sectionTitleStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  margin: '0 0 12px',
  fontSize: 'var(--fs-lg)',
  fontWeight: 600,
  color: 'var(--text-primary)',
}

const emptyHintStyle: React.CSSProperties = {
  fontSize: 'var(--fs-sm)',
  color: 'var(--text-muted)',
  lineHeight: 1.6,
  marginBottom: 8,
}

const checkboxStyle: React.CSSProperties = {
  width: 16,
  height: 16,
  accentColor: 'var(--accent)',
  flexShrink: 0,
}

const blockTitleStyle: React.CSSProperties = {
  fontSize: 'var(--fs-md)',
  fontWeight: 600,
  color: 'var(--text-primary)',
  marginBottom: 8,
}

const hintStyle: React.CSSProperties = {
  fontSize: 'var(--fs-sm)',
  color: 'var(--text-secondary)',
  lineHeight: 1.6,
}

const subCardStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  minWidth: 0,
  padding: '12px 14px',
  borderRadius: 8,
  border: '1px solid var(--border-subtle)',
  background: 'var(--glass-base)',
}

const maintenanceGridStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(320px, 100%), 1fr))',
  gap: 12,
  alignItems: 'start',
}

const folderStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 8,
  padding: '6px 8px', background: 'var(--glass-base)',
  borderRadius: 6, marginBottom: 4,
  border: '1px solid var(--border-subtle)',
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

const govMetricGridStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(140px, 100%), 1fr))',
  gap: 10,
}

const govMetricStyle: React.CSSProperties = {
  minWidth: 0,
  padding: '10px 12px',
  background: 'var(--glass-base)',
  borderRadius: 6,
  border: '1px solid var(--border-subtle)',
}

const govMetricLabelStyle: React.CSSProperties = {
  fontSize: 'var(--fs-xs)',
  color: 'var(--text-muted)',
  marginBottom: 2,
}

const govMetricValueStyle: React.CSSProperties = {
  fontSize: 'var(--fs-xl)',
  fontWeight: 600,
  fontVariantNumeric: 'tabular-nums',
}

const govColumnsStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(340px, 100%), 1fr))',
  gap: 20,
  alignItems: 'start',
}

const govColumnStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 16,
  minWidth: 0,
}

const govRuleStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'flex-start',
  gap: 8,
  padding: '5px 0',
  cursor: 'pointer',
}

const govRuleTextStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  flex: 1,
  minWidth: 0,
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
  minWidth: 0,
  accentColor: 'var(--accent)',
}

const govValueStyle: React.CSSProperties = {
  fontSize: 'var(--fs-xs)',
  color: 'var(--text-secondary)',
  minWidth: 48,
  textAlign: 'right',
  fontVariantNumeric: 'tabular-nums',
}

const govNumberGridStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(200px, 100%), 1fr))',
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
  flexShrink: 0,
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