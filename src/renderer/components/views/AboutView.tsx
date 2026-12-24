/**
 * AboutView - 关于页（独立导航）
 *
 * T10：从设置页「关于」section 迁移并扩展：
 * - 产品简介（功能亮点）
 * - 版本信息（app:get-info 单一真源）
 * - 版本记录（CHANGELOG.ts 倒序渲染，最新一条始终展开，历史条目可折叠，发版统一在此维护）
 * - 致谢 / 开源说明
 */

import { useEffect, useState } from 'react'
import { Icon } from '@/components/Icon'
import { pageContainerStyle } from '@/components/layout/pageLayout'
import type { UpdateCheckResult } from '@/types'
import { CHANGELOG } from '../../../shared/changelog'

interface AppInfo {
  version: string
  name: string
  electron: string
  chrome: string
  node: string
  platform: string
  arch: string
}

const FEATURES = [
  { icon: 'Music', label: '本地音乐库管理（多目录扫描 / 实时同步 / 去重与失效清理）' },
  { icon: 'FileSearch', label: '歌曲详情与全量标签分析（支持标签回填）' },
  { icon: 'ListMusic', label: '智能歌单（8 维规则实时派生）' },
  { icon: 'Palette', label: '个性主题与品牌自定义（应用名 / 图标 / 强调色）' },
  { icon: 'FileText', label: '歌词库管理（lrc/txt 多格式探测 / 手动关联 / 编辑）' },
  { icon: 'Sparkles', label: '歌词金句卡片（分析与记录 + 动图 GIF 导出）' },
  { icon: 'BookOpen', label: '听歌日记（编辑 / 详情 / 心情）与音乐日历' },
  { icon: 'Images', label: '封面图库与懒加载' },
  { icon: 'Activity', label: '可视化频谱（10 种效果：7 种特效 + 3 种经典）' },
  { icon: 'Plug', label: '插件扩展系统（播放统计 / 断点续播 / 频谱背景）' },
  { icon: 'Monitor', label: '桌面悬浮迷你播放器' },
] as const

/** 项目仓库地址（关于页展示，点击经 shell.openExternal 用系统浏览器打开） */
const REPO_URL = 'https://github.com/Cyanflame123Git123Hub/qingyan-music-player'

/** 用户文档站（GitHub Pages，源目录 docs/user，由 Docs 工作流发布） */
const DOCS_URL = 'https://cyanflame123git123hub.github.io/qingyan-music-player/'

export function AboutView() {
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  const [runtimeVersion, setRuntimeVersion] = useState<string | null>(null)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null)
  // 历史版本展开集合：默认全部折叠，仅最新一条常驻展开
  const [expandedVersions, setExpandedVersions] = useState<Set<string>>(() => new Set())

  const olderEntries = CHANGELOG.slice(1)
  const allOlderExpanded =
    olderEntries.length > 0 && olderEntries.every((entry) => expandedVersions.has(entry.version))

  const toggleVersion = (version: string) => {
    setExpandedVersions((prev) => {
      const next = new Set(prev)
      if (next.has(version)) next.delete(version)
      else next.add(version)
      return next
    })
  }

  const toggleAllOlder = () => {
    setExpandedVersions(allOlderExpanded ? new Set() : new Set(olderEntries.map((entry) => entry.version)))
  }

  useEffect(() => {
    let cancelled = false
    void window.electronAPI?.getAppInfo?.()
      ?.then((info) => {
        if (cancelled) return
        setAppInfo(info)
        setRuntimeVersion(info.runtimeVersion ?? null)
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [])

  /** 手动检查更新：只读查询 GitHub 最新正式版，不自动下载或安装 */
  const handleCheckUpdate = async () => {
    if (checkingUpdate) return
    setCheckingUpdate(true)
    setUpdateResult(null)
    try {
      const result = await window.electronAPI?.checkForUpdates?.()
      if (!result) {
        setUpdateResult({
          status: 'error',
          currentVersion: appInfo?.version ?? '',
          message: '当前环境不支持检查更新',
        })
      } else {
        setUpdateResult(result)
      }
    } catch {
      setUpdateResult({
        status: 'error',
        currentVersion: appInfo?.version ?? '',
        message: '检查更新失败，请稍后重试',
      })
    } finally {
      setCheckingUpdate(false)
    }
  }

  const h3Style: React.CSSProperties = {
    fontSize: 'var(--fs-lg)', fontWeight: 600, color: 'var(--text-primary)',
    display: 'flex', alignItems: 'center', gap: 8, margin: '0 0 10px',
  }
  const cardStyle: React.CSSProperties = {
    background: 'var(--glass-base)',
    border: '1px solid var(--border-subtle)',
    borderRadius: 10,
    padding: 14,
  }

  return (
    <div style={{ ...pageContainerStyle, gap: 14 }}>
      <h2 style={{ fontSize: 'var(--fs-2xl)', fontWeight: 700, color: 'var(--text-primary)', margin: 0 }}>
        关于
      </h2>

      {/* 产品简介 */}
      <section style={cardStyle}>
        <h3 style={h3Style}>
          <Icon name="Music" size="sm" style={{ color: 'var(--accent)' }} />
          {(appInfo?.name || '青焰音乐日记')}
          {appInfo && <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)', fontWeight: 400 }}>v{appInfo.version}</span>}
        </h3>
        <p style={{ fontSize: 'var(--fs-md)', color: 'var(--text-secondary)', lineHeight: 1.7, margin: 0 }}>
          一个本地优先的私人音乐空间：管理你的音乐库、歌词与封面，记录每天的听歌日记，
          把喜欢的歌词做成分享卡片，并用可视化频谱与插件扩展让聆听更有仪式感。
        </p>
        <ul style={{ listStyle: 'none', padding: 0, margin: '10px 0 0', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 8 }}>
          {FEATURES.map((f) => (
            <li key={f.label} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)' }}>
              <Icon name={f.icon} size="xs" style={{ color: 'var(--accent)', flexShrink: 0 }} />
              {f.label}
            </li>
          ))}
        </ul>
      </section>

      {/* 版本信息 */}
      <section style={cardStyle}>
        <h3 style={h3Style}>
          <Icon name="Info" size="sm" style={{ color: 'var(--accent)' }} />
          版本信息
        </h3>
        {/* 版本号与「检查更新」紧邻排布：按钮紧跟版本文字，不再推到整行最右侧 */}
        <div
          data-testid="version-update-row"
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-start', gap: 12, flexWrap: 'wrap' }}
        >
          <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', flexShrink: 0 }}>
            {appInfo ? (
              <>版本 <b style={{ color: 'var(--text-primary)' }}>{appInfo.version}</b></>
            ) : (
              <span style={{ color: 'var(--text-muted)' }}>版本信息获取中…</span>
            )}
          </div>
          {/* 手动检查更新：点击后查询 GitHub 最新正式版，仅提示并跳转下载页 */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="glass-btn glass-btn--sm"
              onClick={handleCheckUpdate}
              disabled={checkingUpdate || !appInfo}
              title="向 GitHub 查询最新正式版（仅检测，不自动下载）"
              aria-label="检查更新"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
            >
              <Icon
                name={checkingUpdate ? 'Loader' : 'RefreshCw'}
                size="xs"
                style={checkingUpdate ? { animation: 'spin 1s linear infinite' } : undefined}
              />
              {checkingUpdate ? '正在检查…' : '检查更新'}
            </button>
            {updateResult && (
              <span
                role="status"
                aria-live="polite"
                style={{
                  fontSize: 'var(--fs-sm)',
                  color:
                    updateResult.status === 'update-available'
                      ? 'var(--accent)'
                      : updateResult.status === 'error'
                        ? 'var(--danger)'
                        : 'var(--text-muted)',
                }}
              >
                {updateResult.status === 'update-available'
                  ? `发现新版本 v${updateResult.latestVersion}（当前 v${updateResult.currentVersion}）`
                  : updateResult.status === 'up-to-date'
                    ? updateResult.currentVersion === updateResult.latestVersion
                      ? `已是最新版本（v${updateResult.currentVersion}）`
                      : `当前版本 v${updateResult.currentVersion} 高于最新发布版 v${updateResult.latestVersion}`
                    : updateResult.message}
              </span>
            )}
            {updateResult?.status === 'update-available' && (
              <button
                type="button"
                className="glass-btn glass-btn--accent glass-btn--sm"
                onClick={() => void window.electronAPI?.openExternal?.(updateResult.releaseUrl)}
                title="在浏览器打开 GitHub Releases 下载新版安装包"
                style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
              >
                <Icon name="Download" size="xs" /> 前往下载
              </button>
            )}
          </div>
        </div>
        {appInfo && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 8, marginTop: 12, fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)' }}>
            <div>构建平台 <b style={{ color: 'var(--text-primary)' }}>{appInfo.platform}-{appInfo.arch}</b></div>
            <div>Electron <b style={{ color: 'var(--text-primary)' }}>{appInfo.electron}</b></div>
            <div>Chromium <b style={{ color: 'var(--text-primary)' }}>{appInfo.chrome}</b></div>
            <div>Node.js <b style={{ color: 'var(--text-primary)' }}>{appInfo.node}</b></div>
            {runtimeVersion && runtimeVersion !== appInfo.version && (
              <div style={{ color: 'var(--danger)' }}>运行时版本 {runtimeVersion}（与构建版本不一致）</div>
            )}
          </div>
        )}
        <p style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', margin: '10px 0 0' }}>
          基于 Electron + React + TypeScript 构建，音频由内置 mpv / ffmpeg 运行时驱动
        </p>
        {/* 项目仓库：点击用系统浏览器打开（经 openExternal，仅放行 http/https） */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10, fontSize: 'var(--fs-sm)', minWidth: 0 }}>
          <Icon name="ExternalLink" size="sm" style={{ color: 'var(--accent)', flexShrink: 0 }} />
          <span style={{ color: 'var(--text-secondary)', flexShrink: 0 }}>项目仓库</span>
          <button
            type="button"
            onClick={() => void window.electronAPI?.openExternal?.(REPO_URL)}
            title={REPO_URL}
            aria-label="在浏览器打开项目仓库"
            style={{
              border: 'none', background: 'none', padding: 0, cursor: 'pointer',
              color: 'var(--accent)', fontSize: 'inherit', textDecoration: 'underline',
              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0,
            }}
          >
            {REPO_URL.replace(/^https?:\/\//, '')}
          </button>
        </div>
        {/* 用户文档站：使用指南、常见问题、隐私声明与版本记录 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, fontSize: 'var(--fs-sm)', minWidth: 0 }}>
          <Icon name="BookOpen" size="sm" style={{ color: 'var(--accent)', flexShrink: 0 }} />
          <span style={{ color: 'var(--text-secondary)', flexShrink: 0 }}>使用指南</span>
          <button
            type="button"
            onClick={() => void window.electronAPI?.openExternal?.(DOCS_URL)}
            title={DOCS_URL}
            aria-label="在浏览器打开使用指南与帮助文档"
            style={{
              border: 'none', background: 'none', padding: 0, cursor: 'pointer',
              color: 'var(--accent)', fontSize: 'inherit', textDecoration: 'underline',
              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0,
            }}
          >
            {DOCS_URL.replace(/^https?:\/\//, '')}
          </button>
        </div>
      </section>

      {/* 版本记录：最新一条始终展开，历史版本默认折叠（支持单条与全部展开/收起） */}
      <section style={cardStyle}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 10 }}>
          <h3 style={{ ...h3Style, margin: 0 }}>
            <Icon name="History" size="sm" style={{ color: 'var(--accent)' }} />
            版本记录
          </h3>
          {olderEntries.length > 0 && (
            <button
              type="button"
              onClick={toggleAllOlder}
              style={{
                border: '1px solid var(--border-subtle)', background: 'var(--glass-subtle)',
                color: 'var(--text-secondary)', borderRadius: 6, padding: '3px 10px',
                fontSize: 'var(--fs-xs)', cursor: 'pointer', flexShrink: 0,
                transition: 'background var(--transition-fast), color var(--transition-fast)',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = 'var(--glass-hover)'
                e.currentTarget.style.color = 'var(--text-primary)'
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = 'var(--glass-subtle)'
                e.currentTarget.style.color = 'var(--text-secondary)'
              }}
            >
              {allOlderExpanded ? '收起全部' : '展开全部'}
            </button>
          )}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {CHANGELOG.map((entry, index) => {
            const isLatest = index === 0
            const open = isLatest || expandedVersions.has(entry.version)
            const contentId = `changelog-${entry.version.replace(/[^a-zA-Z0-9_-]/g, '-')}`
            const summary = [
              entry.added.length > 0 ? `新增 ${entry.added.length}` : null,
              entry.improved.length > 0 ? `优化 ${entry.improved.length}` : null,
              entry.fixed.length > 0 ? `修复 ${entry.fixed.length}` : null,
            ].filter(Boolean).join(' · ')
            return (
              <div key={entry.version} style={{ borderLeft: `2px solid ${isLatest ? 'var(--accent)' : 'var(--border-subtle)'}`, paddingLeft: 12 }}>
                {isLatest ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 'var(--fs-md)', fontWeight: 600, color: 'var(--text-primary)' }}>v{entry.version}</span>
                    <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{entry.date}</span>
                    <span style={{
                      fontSize: 'var(--fs-xs)', fontWeight: 600, color: 'var(--accent)',
                      background: 'var(--accent-light)', border: '1px solid var(--border-accent)',
                      borderRadius: 999, padding: '0 7px', lineHeight: 1.6,
                    }}>
                      最新
                    </span>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => toggleVersion(entry.version)}
                    aria-expanded={open}
                    aria-controls={contentId}
                    title={`${open ? '收起' : '展开'} v${entry.version} 更新内容`}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
                      width: 'calc(100% + 12px)', margin: '-4px -6px', padding: '4px 6px',
                      background: 'transparent', border: 'none', borderRadius: 6,
                      cursor: 'pointer', textAlign: 'left', font: 'inherit',
                    }}
                    onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--glass-hover)' }}
                    onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent' }}
                  >
                    <Icon name={open ? 'ChevronDown' : 'ChevronRight'} size="xs" style={{ color: 'var(--accent)', flexShrink: 0 }} />
                    <span style={{ fontSize: 'var(--fs-md)', fontWeight: 600, color: 'var(--text-primary)' }}>v{entry.version}</span>
                    <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{entry.date}</span>
                    {summary && (
                      <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginLeft: 'auto' }}>{summary}</span>
                    )}
                  </button>
                )}
                <div id={contentId} hidden={!open} style={{ marginTop: 6 }}>
                  {entry.added.length > 0 && (
                    <ul style={{ margin: 0, paddingLeft: 18, fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', lineHeight: 1.7 }}>
                      {entry.added.map((t) => <li key={t}>新增：{t}</li>)}
                    </ul>
                  )}
                  {entry.improved.length > 0 && (
                    <ul style={{ margin: '4px 0 0', paddingLeft: 18, fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', lineHeight: 1.7 }}>
                      {entry.improved.map((t) => <li key={t}>优化：{t}</li>)}
                    </ul>
                  )}
                  {entry.fixed.length > 0 && (
                    <ul style={{ margin: '4px 0 0', paddingLeft: 18, fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', lineHeight: 1.7 }}>
                      {entry.fixed.map((t) => <li key={t}>修复：{t}</li>)}
                    </ul>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </section>

      {/* 开源 / 致谢 */}
      <section style={cardStyle}>
        <h3 style={h3Style}>
          <Icon name="Heart" size="sm" style={{ color: 'var(--accent)' }} />
          致谢
        </h3>
        <p style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', lineHeight: 1.7, margin: 0 }}>
          本应用基于开源技术构建：Electron、React、Zustand、Dexie、Vite、electron-builder、
          mpv 与 ffmpeg。界面图标来自 lucide（ISC 协议）。感谢所有为本地音乐体验付出的开源项目。
        </p>
      </section>
    </div>
  )
}

export default AboutView
