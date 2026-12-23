/**
 * AboutView - 关于页（独立导航）
 *
 * T10：从设置页「关于」section 迁移并扩展：
 * - 产品简介（功能亮点）
 * - 版本信息（app:get-info 单一真源）
 * - 版本记录（CHANGELOG.ts 倒序渲染，发版统一在此维护）
 * - 致谢 / 开源说明
 */

import { useEffect, useState } from 'react'
import { Icon } from '@/components/Icon'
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

export function AboutView() {
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  const [runtimeVersion, setRuntimeVersion] = useState<string | null>(null)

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
    <div style={{ height: '100%', overflowY: 'auto', padding: '4px 8px 24px', display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 760, margin: '0 auto', width: '100%' }}>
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
        {appInfo ? (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 8, fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)' }}>
            <div>版本 <b style={{ color: 'var(--text-primary)' }}>{appInfo.version}</b></div>
            <div>构建平台 <b style={{ color: 'var(--text-primary)' }}>{appInfo.platform}-{appInfo.arch}</b></div>
            <div>Electron <b style={{ color: 'var(--text-primary)' }}>{appInfo.electron}</b></div>
            <div>Chromium <b style={{ color: 'var(--text-primary)' }}>{appInfo.chrome}</b></div>
            <div>Node.js <b style={{ color: 'var(--text-primary)' }}>{appInfo.node}</b></div>
            {runtimeVersion && runtimeVersion !== appInfo.version && (
              <div style={{ color: 'var(--danger)' }}>运行时版本 {runtimeVersion}（与构建版本不一致）</div>
            )}
          </div>
        ) : (
          <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>版本信息获取中…</div>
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
      </section>

      {/* 版本记录 */}
      <section style={cardStyle}>
        <h3 style={h3Style}>
          <Icon name="History" size="sm" style={{ color: 'var(--accent)' }} />
          版本记录
        </h3>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {CHANGELOG.map((entry) => (
            <div key={entry.version} style={{ borderLeft: '2px solid var(--border-subtle)', paddingLeft: 12 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                <span style={{ fontSize: 'var(--fs-md)', fontWeight: 600, color: 'var(--text-primary)' }}>v{entry.version}</span>
                <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{entry.date}</span>
              </div>
              {entry.added.length > 0 && (
                <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', lineHeight: 1.7 }}>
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
          ))}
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
