/**
 * ArtistCenterView - 艺术家（锁定艺术家主页）
 *
 * 三块能力：
 * 1. 艺术家主页：锁定艺术家、展示独家信息（展示名 / 简介），统计只汇总
 *    「该艺术家名下已锁定的专属目录」内的歌曲，其它目录 / 其它艺术家不参与；
 * 2. 专属目录：添加目录并锁定到当前艺术家，锁定后目录内歌曲的 artist
 *    在扫描 / 导入 / 文件监听链路上自动改写为锁定名称；
 * 3. 主页设置：标题 / 副标题 + 各区块显隐开关（持久化）。
 */

import { useMemo, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { useLibraryStore, compareSongsByTitle } from '@/stores/libraryStore'
import {
  dirContainsPath,
  useArtistCenterStore,
} from '@/stores/artistCenterStore'
import { useQueueStore } from '@/stores/queueStore'
import { useAudioStore } from '@/stores/audioStore'
import { Icon } from '@/components/Icon'
import { resolveCoverUrl } from '@/utils/coverUrl'
import type { Song } from '@/types'
import { getPlayStats } from '@/services/playStats'
import { usePlayStatsVersion } from '@/hooks/usePlayStatsVersion'

/** 行内结果提示 */
type ResultMsg = { kind: 'ok' | 'info' | 'warn'; text: string } | null

/** 读取播放统计（核心服务，插件停用也持续累计） */
function readPlayStats(): Map<string, { count: number; lastPlayed: number }> {
  const map = new Map<string, { count: number; lastPlayed: number }>()
  for (const s of getPlayStats().songs) {
    map.set(s.path, { count: s.count, lastPlayed: s.lastPlayed })
  }
  return map
}

/** 总时长格式化：小时 + 分钟 */
function formatTotalDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  return h > 0 ? `${h} 小时 ${m} 分` : `${m} 分 ${total % 60} 秒`
}

/** 最近播放时间短标签 */
function formatWhen(ts: number): string {
  if (!ts) return '—'
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()}`
}

const cardStyle: CSSProperties = {
  background: 'var(--glass-base)',
  border: '1px solid var(--border-subtle)',
  borderRadius: 12,
  padding: 16,
}

const sectionTitleStyle: CSSProperties = {
  fontSize: 'var(--fs-sm)',
  fontWeight: 600,
  color: 'var(--text-primary)',
  marginBottom: 10,
}

const inputStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  padding: '7px 10px',
  borderRadius: 8,
  border: '1px solid var(--border-subtle)',
  background: 'var(--glass-subtle)',
  color: 'var(--text-primary)',
  fontSize: 'var(--fs-sm)',
  outline: 'none',
}

const smallBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  padding: '6px 12px',
  borderRadius: 8,
  border: '1px solid var(--border-subtle)',
  background: 'var(--glass-subtle)',
  color: 'var(--text-primary)',
  fontSize: 'var(--fs-xs)',
  cursor: 'pointer',
}

/** 开关（主页设置 / 目录锁定共用） */
function Toggle({ checked, label, onChange }: { checked: boolean; label: string; onChange: (next: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      style={{
        width: 38,
        height: 21,
        flexShrink: 0,
        padding: 2,
        borderRadius: 999,
        border: '1px solid ' + (checked ? 'var(--border-accent)' : 'var(--border-subtle)'),
        background: checked ? 'var(--accent)' : 'var(--glass-subtle)',
        cursor: 'pointer',
        transition: 'background var(--transition-fast)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: checked ? 'flex-end' : 'flex-start',
      }}
    >
      <span style={{
        width: 15,
        height: 15,
        borderRadius: '50%',
        background: checked ? 'var(--text-on-accent)' : 'var(--text-muted)',
        display: 'block',
      }} />
    </button>
  )
}

/** 设置行：标题 + 说明 + 右侧控件 */
function SettingRow({ title, desc, children }: { title: string; desc?: string; children: ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '7px 0' }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-primary)' }}>{title}</div>
        {desc && <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 2 }}>{desc}</div>}
      </div>
      {children}
    </div>
  )
}

export function ArtistCenterView() {
  const songs = useLibraryStore((s) => s.songs)
  const applyArtistLocks = useLibraryStore((s) => s.applyArtistLocks)
  const scanFolder = useLibraryStore((s) => s.scanFolder)

  const artists = useArtistCenterStore((s) => s.artists)
  const dirs = useArtistCenterStore((s) => s.dirs)
  const home = useArtistCenterStore((s) => s.home)
  const activeArtistId = useArtistCenterStore((s) => s.activeArtistId)
  const addArtist = useArtistCenterStore((s) => s.addArtist)
  const updateArtist = useArtistCenterStore((s) => s.updateArtist)
  const removeArtist = useArtistCenterStore((s) => s.removeArtist)
  const addDir = useArtistCenterStore((s) => s.addDir)
  const removeDir = useArtistCenterStore((s) => s.removeDir)
  const setDirLocked = useArtistCenterStore((s) => s.setDirLocked)
  const setDirArtist = useArtistCenterStore((s) => s.setDirArtist)
  const setActiveArtist = useArtistCenterStore((s) => s.setActiveArtist)
  const updateHome = useArtistCenterStore((s) => s.updateHome)
  const resetHome = useArtistCenterStore((s) => s.resetHome)

  const [newName, setNewName] = useState('')
  const [editing, setEditing] = useState(false)
  const [draftName, setDraftName] = useState('')
  const [draftDisplay, setDraftDisplay] = useState('')
  const [draftBio, setDraftBio] = useState('')
  const [showHomeSettings, setShowHomeSettings] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<ResultMsg>(null)
  const [confirmRemove, setConfirmRemove] = useState(false)

  // 订阅核心播放统计变化：播放结束 / 重置后重新汇总当前艺术家的播放次数与最近播放
  const playStatsVersion = usePlayStatsVersion()

  // activeArtistId 可能指向已被删除的艺术家：回落列表首项（不改写 store）
  const active = artists.find((a) => a.id === activeArtistId) ?? artists[0] ?? null

  // 汇总：只统计「锁定目录」内的歌曲（其它目录 / 其它艺术家一律不计入）
  const summary = useMemo(() => {
    void playStatsVersion // 订阅核心播放统计版本：变化时重新汇总
    if (!active) return null
    const lockedDirs = dirs.filter((d) => d.locked && d.artistId === active.id)
    const list = Array.from(songs.values())
      .filter((song) => lockedDirs.some((d) => dirContainsPath(d.path, song.path)))
      .sort(compareSongsByTitle)
    const stats = readPlayStats()
    let totalPlays = 0
    let totalDuration = 0
    const albumMap = new Map<string, { name: string; count: number; cover?: string }>()
    const rows = list.map((song) => {
      const st = stats.get(song.path)
      totalPlays += st?.count ?? 0
      totalDuration += song.duration || 0
      const albumName = song.album?.trim() || '未知专辑'
      const prev = albumMap.get(albumName)
      if (prev) prev.count++
      else albumMap.set(albumName, { name: albumName, count: 1, cover: song.cover })
      return { song, count: st?.count ?? 0, lastPlayed: st?.lastPlayed ?? 0 }
    })
    return {
      list,
      dirCount: lockedDirs.length,
      songCount: list.length,
      totalPlays,
      totalDuration,
      albums: Array.from(albumMap.values()).sort((a, b) => b.count - a.count),
      topSongs: rows.filter((r) => r.count > 0).sort((a, b) => b.count - a.count).slice(0, 5),
      recentSongs: rows.filter((r) => r.lastPlayed > 0).sort((a, b) => b.lastPlayed - a.lastPlayed).slice(0, 5),
    }
  }, [active, dirs, songs, playStatsVersion])

  const activeDirs = active ? dirs.filter((d) => d.artistId === active.id) : []

  const pickPlay = (list: Song[], song: Song) => {
    const index = list.findIndex((s) => s.id === song.id)
    useQueueStore.getState().setQueue(list, index < 0 ? 0 : index)
    // setQueue 只更新队列，不切当前曲；必须显式 setSong，否则播放的还是上一首
    useAudioStore.getState().setSong(song)
    void useAudioStore.getState().play()
  }

  const handleAddArtist = () => {
    const created = addArtist(newName)
    if (!created) {
      setMsg({ kind: 'warn', text: '请先填写艺术家名称' })
      return
    }
    setNewName('')
    setMsg({ kind: 'ok', text: `已锁定艺术家：${created.name}` })
  }

  const startEdit = () => {
    if (!active) return
    setDraftName(active.name)
    setDraftDisplay(active.displayName ?? '')
    setDraftBio(active.bio ?? '')
    setEditing(true)
  }

  /** 锁定配置变更后立即同步存量歌曲（只影响锁定目录内歌曲） */
  const runApply = async (prefix: string) => {
    try {
      const r = await applyArtistLocks()
      setMsg({
        kind: 'ok',
        text: r.updated > 0 ? `${prefix}；已同步 ${r.updated} 首歌曲的艺术家名` : `${prefix}；锁定目录内歌曲无需修正`,
      })
    } catch (e) {
      setMsg({ kind: 'warn', text: `同步失败：${e instanceof Error ? e.message : '未知错误'}` })
    }
  }

  const saveEdit = () => {
    if (!active) return
    updateArtist(active.id, {
      name: draftName,
      displayName: draftDisplay,
      bio: draftBio,
    })
    setEditing(false)
    if (active.locked) void runApply('艺术家资料已保存')
    else setMsg({ kind: 'ok', text: '艺术家资料已保存；名称锁定已关闭，歌曲艺术家名不变' })
  }

  const handleToggleDirLock = (dirPath: string, locked: boolean) => {
    setDirLocked(dirPath, locked)
    if (locked) void runApply('目录已锁定')
  }

  const handleDirArtistChange = (dirPath: string, artistId: string, wasLocked: boolean) => {
    setDirArtist(dirPath, artistId)
    if (wasLocked) void runApply('目录已改绑艺术家')
  }

  const handleApply = async () => {
    setBusy(true)
    try {
      const r = await applyArtistLocks()
      setMsg(
        r.updated > 0
          ? { kind: 'ok', text: `已把 ${r.updated} 首锁定目录内的歌曲艺术家名修正为锁定名称（曲库共 ${r.scanned} 首）` }
          : { kind: 'info', text: `曲库共 ${r.scanned} 首，锁定目录内无需修正` },
      )
    } catch (e) {
      setMsg({ kind: 'warn', text: `应用失败：${e instanceof Error ? e.message : '未知错误'}` })
    } finally {
      setBusy(false)
    }
  }

  const handleAddDir = async () => {
    if (!active) return
    setBusy(true)
    try {
      const path = await window.electronAPI?.openDirectory()
      if (!path) return
      // 主进程读取目录需要显式授权（allowed-roots），与设置页添加音乐文件夹一致
      const authorized = await window.electronAPI?.authorizeDirectory(path)
      if (authorized === false) {
        setMsg({ kind: 'warn', text: '目录授权未通过，请重新从系统对话框选择' })
        return
      }
      if (!addDir(path, active.id, true)) {
        setMsg({ kind: 'warn', text: '目录添加失败：路径为空' })
        return
      }
      // 把目录内歌曲拉进曲库（已在库中的歌曲走增量扫描，不重复解析标签）
      try {
        await scanFolder(path)
      } catch {
        // 扫描失败不阻断目录锁定与名称修正
      }
      const r = await applyArtistLocks()
      setMsg({ kind: 'ok', text: `已锁定专属目录；目录内 ${r.updated} 首歌曲已归入「${active.name}」` })
    } catch (e) {
      setMsg({ kind: 'warn', text: `添加目录失败：${e instanceof Error ? e.message : '未知错误'}` })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ padding: 4, minHeight: '100%' }}>
      {/* 头部 */}
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, marginBottom: 16, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <h2 style={{ fontSize: 'var(--fs-2xl)', fontWeight: 700, color: 'var(--text-primary)', margin: 0 }}>
            {home.title || '艺术家主页'}
          </h2>
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 4 }}>
            {home.subtitle}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            onClick={() => setShowHomeSettings((v) => !v)}
            aria-expanded={showHomeSettings}
            style={{
              ...smallBtnStyle,
              borderColor: showHomeSettings ? 'var(--border-accent)' : 'var(--border-subtle)',
              background: showHomeSettings ? 'var(--accent-light)' : 'var(--glass-subtle)',
              color: showHomeSettings ? 'var(--accent)' : 'var(--text-primary)',
            }}
          >
            <Icon name="Settings2" size="xs" />
            主页设置
          </button>
        </div>
      </div>

      {/* 结果反馈：紧随头部，长页面操作后无需滚到底部即可看到 */}
      {msg && (
        <div
          role="status"
          style={{
            marginBottom: 12,
            padding: '8px 12px',
            borderRadius: 8,
            fontSize: 'var(--fs-xs)',
            background: msg.kind === 'warn' ? 'var(--danger-bg)' : 'var(--glass-base)',
            border: '1px solid ' + (msg.kind === 'warn' ? 'var(--danger-border)' : 'var(--border-accent)'),
            color: msg.kind === 'warn' ? 'var(--danger)' : msg.kind === 'ok' ? 'var(--accent)' : 'var(--text-secondary)',
          }}
        >
          {msg.text}
        </div>
      )}

      {/* 双栏：主内容在左，锁定艺术家小列表渲染在右（row-reverse 翻转，窄窗换行时小列表仍靠右） */}
      <div style={{ display: 'flex', flexDirection: 'row-reverse', gap: 14, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        {/* 右：锁定艺术家列表 */}
        <aside style={{ width: 260, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
          <div style={cardStyle}>
            <div style={{ ...sectionTitleStyle, display: 'flex', alignItems: 'center', gap: 6 }}>
              <Icon name="Lock" size="xs" style={{ color: 'var(--accent)' }} />
              锁定艺术家（{artists.length}）
            </div>
            <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
              <input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') handleAddArtist() }}
                placeholder="艺术家名称"
                aria-label="新艺术家名称"
                style={inputStyle}
              />
              <button
                type="button"
                onClick={handleAddArtist}
                aria-label="添加并锁定艺术家"
                style={{ ...smallBtnStyle, padding: '6px 10px' }}
              >
                <Icon name="Plus" size="xs" />
              </button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: '46vh', overflowY: 'auto' }}>
              {artists.length === 0 && (
                <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', lineHeight: 1.7 }}>
                  还没有锁定艺术家。添加后可锁定名称、绑定专属目录，艺术家主页只汇总锁定艺术家的数据。
                </div>
              )}
              {artists.map((a) => {
                const isActive = active?.id === a.id
                const dirCount = dirs.filter((d) => d.artistId === a.id).length
                return (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => { setActiveArtist(a.id); setConfirmRemove(false) }}
                    aria-current={isActive ? 'true' : undefined}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      width: '100%',
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: '1px solid ' + (isActive ? 'var(--border-accent)' : 'transparent'),
                      background: isActive ? 'var(--accent-light)' : 'transparent',
                      color: isActive ? 'var(--accent)' : 'var(--text-primary)',
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    <span style={{
                      width: 26, height: 26, borderRadius: '50%', flexShrink: 0,
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      background: 'var(--accent-light)', color: 'var(--accent)',
                      fontSize: 'var(--fs-xs)', fontWeight: 700,
                    }}>
                      {(a.displayName || a.name).slice(0, 1)}
                    </span>
                    <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 'var(--fs-sm)' }}>
                      {a.displayName || a.name}
                    </span>
                    <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', flexShrink: 0 }}>
                      {dirCount} 目录
                    </span>
                  </button>
                )
              })}
            </div>
          </div>

          {/* 主页设置 */}
          {showHomeSettings && (
            <div style={cardStyle}>
              <div style={sectionTitleStyle}>主页设置</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <input
                  value={home.title}
                  onChange={(e) => updateHome({ title: e.target.value })}
                  placeholder="艺术家主页标题"
                  aria-label="艺术家主页标题"
                  style={inputStyle}
                />
                <input
                  value={home.subtitle}
                  onChange={(e) => updateHome({ subtitle: e.target.value })}
                  placeholder="主页副标题"
                  aria-label="主页副标题"
                  style={inputStyle}
                />
                <SettingRow title="独家信息" desc="展示艺术家简介">
                  <Toggle checked={home.showBio} label="显示独家信息" onChange={(v) => updateHome({ showBio: v })} />
                </SettingRow>
                <SettingRow title="数据汇总" desc="曲目 / 专辑 / 时长 / 播放">
                  <Toggle checked={home.showStats} label="显示数据汇总" onChange={(v) => updateHome({ showStats: v })} />
                </SettingRow>
                <SettingRow title="热门歌曲">
                  <Toggle checked={home.showTopSongs} label="显示热门歌曲" onChange={(v) => updateHome({ showTopSongs: v })} />
                </SettingRow>
                <SettingRow title="最近播放">
                  <Toggle checked={home.showRecent} label="显示最近播放" onChange={(v) => updateHome({ showRecent: v })} />
                </SettingRow>
                <SettingRow title="专辑汇总">
                  <Toggle checked={home.showAlbums} label="显示专辑汇总" onChange={(v) => updateHome({ showAlbums: v })} />
                </SettingRow>
                <button type="button" onClick={resetHome} style={{ ...smallBtnStyle, justifyContent: 'center', marginTop: 4 }}>
                  <Icon name="RotateCcw" size="xs" />
                  恢复默认设置
                </button>
              </div>
            </div>
          )}
        </aside>

        {/* 左：艺术家主页 */}
        <div style={{ flex: 1, minWidth: 280, display: 'flex', flexDirection: 'column', gap: 12, maxWidth: '100%' }}>
          {!active && (
            <div style={{ ...cardStyle, textAlign: 'center', padding: '46px 20px' }}>
              <Icon name="UserRound" size={40} style={{ color: 'var(--text-muted)' }} />
              <div style={{ fontSize: 'var(--fs-md)', fontWeight: 600, color: 'var(--text-primary)', marginTop: 12 }}>
                还没有锁定艺术家
              </div>
              <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 6, lineHeight: 1.8 }}>
                在右侧输入艺术家名称并锁定，再添加专属歌曲目录；<br />
                专属目录内歌曲的艺术家名会自动修正为锁定名称，艺术家主页仅汇总锁定艺术家的数据。
              </div>
            </div>
          )}

          {active && summary && (
            <>
              {/* 主页头部 */}
              <div style={{ ...cardStyle, display: 'flex', gap: 14, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                <div style={{
                  width: 56, height: 56, borderRadius: '50%', flexShrink: 0,
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  background: 'linear-gradient(135deg, var(--accent), var(--accent-hover, var(--accent)))',
                  color: 'var(--text-on-accent)', fontSize: 'var(--fs-xl)', fontWeight: 700,
                }}>
                  {(active.displayName || active.name).slice(0, 1)}
                </div>
                <div style={{ flex: 1, minWidth: 200 }}>
                  {!editing ? (
                    <>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 'var(--fs-xl)', fontWeight: 700, color: 'var(--text-primary)' }}>
                          {active.displayName || active.name}
                        </span>
                        <span style={{
                          display: 'inline-flex', alignItems: 'center', gap: 4,
                          padding: '2px 8px', borderRadius: 999, fontSize: 'var(--fs-xs)',
                          background: active.locked ? 'var(--accent-light)' : 'var(--glass-subtle)',
                          color: active.locked ? 'var(--accent)' : 'var(--text-muted)',
                          border: '1px solid ' + (active.locked ? 'var(--border-accent)' : 'var(--border-subtle)'),
                        }}>
                          <Icon name={active.locked ? 'Lock' : 'LockOpen'} size={12} />
                          {active.locked ? '名称已锁定' : '名称未锁定'}
                        </span>
                      </div>
                      <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 4 }}>
                        锁定名称：{active.name} · 专属目录 {activeDirs.length} 个
                      </div>
                      {home.showBio && (
                        <div style={{
                          fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)',
                          marginTop: 8, lineHeight: 1.75, whiteSpace: 'pre-wrap',
                        }}>
                          {active.bio || '尚未填写独家信息。点击「编辑资料」补充艺术家简介。'}
                        </div>
                      )}
                    </>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <input
                        value={draftDisplay}
                        onChange={(e) => setDraftDisplay(e.target.value)}
                        placeholder="展示名（可留空）"
                        aria-label="艺术家展示名"
                        style={inputStyle}
                      />
                      <input
                        value={draftName}
                        onChange={(e) => setDraftName(e.target.value)}
                        placeholder="锁定名称（写入歌曲艺术家名）"
                        aria-label="锁定艺术家名称"
                        style={inputStyle}
                      />
                      <textarea
                        value={draftBio}
                        onChange={(e) => setDraftBio(e.target.value)}
                        placeholder="独家信息 / 简介"
                        aria-label="艺术家简介"
                        rows={3}
                        style={{ ...inputStyle, resize: 'vertical', lineHeight: 1.7 }}
                      />
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button type="button" onClick={saveEdit} style={{ ...smallBtnStyle, borderColor: 'var(--border-accent)', background: 'var(--accent-light)', color: 'var(--accent)' }}>
                          保存
                        </button>
                        <button type="button" onClick={() => setEditing(false)} style={smallBtnStyle}>取消</button>
                      </div>
                    </div>
                  )}
                </div>
                {!editing && (
                  <div style={{
                    flex: '1 0 100%',
                    display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end',
                    borderTop: '1px solid var(--border-subtle)', marginTop: 14, paddingTop: 12,
                  }}>
                    <button type="button" onClick={startEdit} style={smallBtnStyle}>
                      <Icon name="Pencil" size="xs" />
                      编辑资料
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const next = !active.locked
                        updateArtist(active.id, { locked: next })
                        if (next) void runApply('艺术家名称已锁定')
                        else setMsg({ kind: 'info', text: '已解除名称锁定；锁定目录内歌曲不再改写艺术家名' })
                      }}
                      style={{
                        ...smallBtnStyle,
                        borderColor: active.locked ? 'var(--border-subtle)' : 'var(--border-accent)',
                        color: active.locked ? 'var(--text-primary)' : 'var(--accent)',
                      }}
                    >
                      <Icon name={active.locked ? 'LockOpen' : 'Lock'} size="xs" />
                      {active.locked ? '解除名称锁定' : '锁定艺术家名称'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleApply()}
                      disabled={busy}
                      style={{
                        ...smallBtnStyle,
                        borderColor: 'var(--border-accent)',
                        background: 'var(--accent-light)',
                        color: 'var(--accent)',
                        cursor: busy ? 'wait' : 'pointer',
                      }}
                    >
                      <Icon name="RefreshCw" size="xs" />
                      立即应用
                    </button>
                    {confirmRemove ? (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            removeArtist(active.id)
                            setConfirmRemove(false)
                            setMsg({ kind: 'info', text: '已移除锁定艺术家（歌曲艺术家名保持现状）' })
                          }}
                          style={{ ...smallBtnStyle, borderColor: 'var(--danger-border)', background: 'var(--danger-bg)', color: 'var(--danger)' }}
                        >
                          <Icon name="Trash2" size="xs" />
                          确认移除
                        </button>
                        <button type="button" onClick={() => setConfirmRemove(false)} style={smallBtnStyle}>取消</button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmRemove(true)}
                        aria-label="移除锁定艺术家"
                        style={{ ...smallBtnStyle, color: 'var(--danger)' }}
                      >
                        <Icon name="Trash2" size="xs" />
                        移除
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* 数据汇总：只统计锁定目录 */}
              {home.showStats && (
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
                  gap: 10,
                }}>
                  {[
                    { label: '曲目', value: String(summary.songCount), unit: '首' },
                    { label: '专辑', value: String(summary.albums.length), unit: '张' },
                    { label: '总时长', value: formatTotalDuration(summary.totalDuration), unit: '' },
                    { label: '累计播放', value: String(summary.totalPlays), unit: '次' },
                  ].map((item) => (
                    <div key={item.label} style={{ ...cardStyle, padding: '12px 14px' }}>
                      <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>{item.label}</div>
                      <div style={{ fontSize: 'var(--fs-lg)', fontWeight: 700, color: 'var(--text-primary)', marginTop: 4 }}>
                        {item.value}
                        {item.unit && <span style={{ fontSize: 'var(--fs-xs)', fontWeight: 400, color: 'var(--text-muted)', marginLeft: 3 }}>{item.unit}</span>}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {home.showStats && (
                <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
                  统计范围：{summary.dirCount} 个锁定专属目录内的 {summary.songCount} 首歌曲（其它目录 / 其它艺术家不计入）
                </div>
              )}

              {/* 热门歌曲 / 最近播放：宽屏双列并排，窄窗自动单列 */}
              {(home.showTopSongs || home.showRecent) && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 12, alignItems: 'start' }}>
              {home.showTopSongs && (
                <div style={{ ...cardStyle, minWidth: 0 }}>
                  <div style={sectionTitleStyle}>热门歌曲</div>
                  {summary.topSongs.length === 0 ? (
                    <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>暂无播放记录</div>
                  ) : (
                    summary.topSongs.map((row) => (
                      <button
                        key={row.song.id}
                        type="button"
                        onClick={() => pickPlay(summary.list, row.song)}
                        style={{
                          display: 'flex', alignItems: 'center', gap: 10, width: '100%',
                          padding: '7px 8px', borderRadius: 8, border: 'none',
                          background: 'transparent', color: 'var(--text-primary)',
                          cursor: 'pointer', textAlign: 'left',
                        }}
                        onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--bg-hover)' }}
                        onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent' }}
                      >
                        <Icon name="Play" size="xs" style={{ color: 'var(--accent)', flexShrink: 0 }} />
                        <span style={{ flex: 1, minWidth: 0, fontSize: 'var(--fs-sm)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {row.song.title}
                        </span>
                        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', flexShrink: 0 }}>
                          {row.song.album || '未知专辑'}
                        </span>
                        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)', flexShrink: 0 }}>
                          {row.count} 次
                        </span>
                      </button>
                    ))
                  )}
                </div>
              )}

              {/* 最近播放 */}
              {home.showRecent && (
                <div style={{ ...cardStyle, minWidth: 0 }}>
                  <div style={sectionTitleStyle}>最近播放</div>
                  {summary.recentSongs.length === 0 ? (
                    <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>暂无播放记录</div>
                  ) : (
                    summary.recentSongs.map((row) => (
                      <button
                        key={row.song.id}
                        type="button"
                        onClick={() => pickPlay(summary.list, row.song)}
                        style={{
                          display: 'flex', alignItems: 'center', gap: 10, width: '100%',
                          padding: '7px 8px', borderRadius: 8, border: 'none',
                          background: 'transparent', color: 'var(--text-primary)',
                          cursor: 'pointer', textAlign: 'left',
                        }}
                        onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--bg-hover)' }}
                        onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent' }}
                      >
                        <Icon name="Clock" size="xs" style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                        <span style={{ flex: 1, minWidth: 0, fontSize: 'var(--fs-sm)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {row.song.title}
                        </span>
                        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', flexShrink: 0 }}>
                          {formatWhen(row.lastPlayed)}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              )}
                </div>
              )}

              {/* 专辑汇总 */}
              {home.showAlbums && (
                <div style={cardStyle}>
                  <div style={sectionTitleStyle}>专辑汇总（{summary.albums.length}）</div>
                  {summary.albums.length === 0 ? (
                    <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>锁定目录内暂无歌曲</div>
                  ) : (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: 8 }}>
                      {summary.albums.map((album) => (
                        <div key={album.name} style={{
                          display: 'flex', alignItems: 'center', gap: 8, padding: 6, borderRadius: 8,
                          background: 'var(--glass-subtle)', border: '1px solid var(--border-subtle)', minWidth: 0,
                        }}>
                          {album.cover ? (
                            <img src={resolveCoverUrl(album.cover, 72)!} alt="" style={{ width: 36, height: 36, borderRadius: 6, objectFit: 'cover', flexShrink: 0 }} />
                          ) : (
                            <span style={{
                              width: 36, height: 36, borderRadius: 6, flexShrink: 0,
                              background: 'var(--accent-light)', color: 'var(--accent)',
                              display: 'flex', alignItems: 'center', justifyContent: 'center',
                            }}>
                              <Icon name="Disc3" size="sm" />
                            </span>
                          )}
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={album.name}>
                              {album.name}
                            </div>
                            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 2 }}>{album.count} 首</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* 专属目录 */}
              <div style={cardStyle}>
                <div style={{ ...sectionTitleStyle, display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ flex: 1 }}>专属歌曲目录（{activeDirs.length}）</span>
                  <button
                    type="button"
                    onClick={() => void handleAddDir()}
                    disabled={busy}
                    style={{ ...smallBtnStyle, cursor: busy ? 'wait' : 'pointer' }}
                  >
                    <Icon name="FolderPlus" size="xs" />
                    添加并锁定目录
                  </button>
                </div>
                {activeDirs.length === 0 && (
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', lineHeight: 1.8 }}>
                    尚未添加专属目录。锁定后，目录内歌曲的艺术家名会自动修正为「{active.name}」。
                  </div>
                )}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {activeDirs.map((dir) => (
                    <div
                      key={dir.path}
                      style={{
                        display: 'flex', flexDirection: 'column', gap: 6,
                        padding: '8px 10px', borderRadius: 8,
                        background: 'var(--glass-subtle)', border: '1px solid var(--border-subtle)',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                        <Icon name={dir.locked ? 'FolderLock' : 'FolderOpen'} size="sm" style={{ color: dir.locked ? 'var(--accent)' : 'var(--text-muted)', flexShrink: 0 }} />
                        <span style={{
                          flex: 1, minWidth: 0, fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)',
                          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                        }} title={dir.path}>
                          {dir.path}
                        </span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                      <select
                        value={dir.artistId}
                        onChange={(e) => handleDirArtistChange(dir.path, e.target.value, dir.locked)}
                        aria-label={`目录绑定艺术家：${dir.path}`}
                        style={{ fontSize: 'var(--fs-xs)' }}
                      >
                        {artists.map((a) => (
                          <option key={a.id} value={a.id}>{a.displayName || a.name}</option>
                        ))}
                      </select>
                      <Toggle
                        checked={dir.locked}
                        label={`锁定目录：${dir.path}`}
                        onChange={(v) => handleToggleDirLock(dir.path, v)}
                      />
                      <button
                        type="button"
                        onClick={() => removeDir(dir.path)}
                        aria-label={`移除目录：${dir.path}`}
                        style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', padding: 2, display: 'flex' }}
                      >
                        <Icon name="X" size="xs" />
                      </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
