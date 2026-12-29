/**
 * ProfileView - 个人中心（用户档案 + 本地听歌画像）
 *
 * 展示与编辑：
 * - 用户档案默认展示已保存信息，点「档案设置」进入编辑（昵称 / 生日 / 个人签名 / 自定义欢迎语）
 * - 启动时展示问候语（欢迎页）开关仅在本页管理，欢迎页与设置页不再显示该开关
 * - 曲库速览（歌曲 / 歌词 / 歌单 / 本地目录）、终身成长档案、今日与近 7 天活跃
 * - 近 7 天偏好 Top 3、本地数据与隐私摘要
 *
 * 全部数据仅存本机，不联网、不外送本地目录与曲库数据。
 * 应用名称/图标在「个性主题」（ThemeView）配置，此处不重复。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { useSettingsStore } from '@/stores/settingsStore'
import { useLibraryStore } from '@/stores/libraryStore'
import { usePlaylistStore } from '@/stores/playlistStore'
import { useDiaryStore, todayKey } from '@/stores/diaryStore'
import { useGrowthStore } from '@/stores/growthStore'
import { useAudioStore } from '@/stores/audioStore'
import { readPlayerOverviewStats } from './PlayerStatsPanel'
import { usePlayStatsVersion } from '@/hooks/usePlayStatsVersion'
import { generateGreeting } from '@/utils/greeting'
import { formatDuration } from '@/utils/helpers'
import { Icon } from '@/components/Icon'
import type { IconName } from '@/components/Icon'
import type { DiarySongRef } from '@/types'
import type { ViewKey } from '@/stores/uiStore'

interface ProfileViewProps {
  onNavigate?: (view: ViewKey) => void
}

interface ProfileDraft {
  nickname: string
  birthday: string
  bio: string
  greeting: string
}

const cardStyle: React.CSSProperties = {
  background: 'var(--glass-base)',
  border: '1px solid var(--border-subtle)',
  borderRadius: 14,
  padding: '1.25rem 1.5rem',
}

const labelStyle: React.CSSProperties = {
  display: 'block',
  fontSize: 'var(--fs-sm)',
  color: 'var(--text-muted)',
  marginBottom: '0.5rem',
}

const inputStyle: React.CSSProperties = {
  width: '100%',
  padding: '0.5625rem 0.75rem',
  fontSize: 'var(--fs-base)',
  color: 'var(--text-primary)',
  background: 'var(--bg-secondary)',
  border: '1px solid var(--border-subtle)',
  borderRadius: 8,
  outline: 'none',
  boxSizing: 'border-box',
}

const sectionTitleStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  fontSize: 'var(--fs-md)',
  fontWeight: 600,
  color: 'var(--text-primary)',
  margin: '0 0 0.75rem',
}

const linkBtnStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '4px 10px',
  fontSize: 'var(--fs-xs)',
  color: 'var(--accent)',
  background: 'var(--accent-light)',
  border: '1px solid var(--border-accent)',
  borderRadius: 6,
  cursor: 'pointer',
}

/** 统计卡（数值 + 标签 + 图标） */
function StatCard({ icon, value, label }: { icon: IconName; value: string; label: string }) {
  return (
    <div style={{
      ...cardStyle,
      padding: '0.875rem 1rem',
      display: 'flex',
      flexDirection: 'column',
      gap: 4,
      minWidth: 0,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--text-muted)' }}>
        <Icon name={icon} size="xs" />
        <span style={{ fontSize: 'var(--fs-xs)' }}>{label}</span>
      </div>
      <div className="qy-metric-value" style={{
        fontSize: 'var(--fs-xl)',
        fontWeight: 700,
        color: 'var(--text-primary)',
        lineHeight: 1.2,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      }} title={value}>{value}</div>
    </div>
  )
}

/** 近 7 天日期键（今天为最后一天，与 PlayerStatsPanel 同口径） */
function last7DayKeys(): string[] {
  const keys: string[] = []
  for (let i = 6; i >= 0; i--) {
    const d = new Date()
    d.setDate(d.getDate() - i)
    keys.push(todayKey(d))
  }
  return keys
}

/** 近 7 天歌曲与艺术家偏好 Top N（复用 diaryStore.dailyRecords 口径） */
export function readRecentTop(
  dailyRecords: Record<string, DailyDiaryEntryLike>,
  limit = 3,
): { songs: Array<{ label: string; count: number }>; artists: Array<{ label: string; count: number }> } {
  const songMap = new Map<string, { label: string; count: number }>()
  const artistMap = new Map<string, { label: string; count: number }>()
  for (const key of last7DayKeys()) {
    const entry = dailyRecords[key]
    if (!entry) continue
    for (const song of entry.songs ?? []) {
      const count = song.playCount ?? 1
      const songLabel = `${song.title || '未命名歌曲'}${song.artist ? ` · ${song.artist}` : ''}`
      const prevSong = songMap.get(song.path)
      songMap.set(song.path, { label: songLabel, count: (prevSong?.count ?? 0) + count })
      const artist = song.artist?.trim()
      if (artist) {
        const prevArtist = artistMap.get(artist)
        artistMap.set(artist, { label: artist, count: (prevArtist?.count ?? 0) + count })
      }
    }
  }
  const sort = (a: { count: number }, b: { count: number }) => b.count - a.count
  return {
    songs: [...songMap.values()].sort(sort).slice(0, limit),
    artists: [...artistMap.values()].sort(sort).slice(0, limit),
  }
}

/** 只取近 7 天聚合所需字段，避免与 diaryStore 完整类型耦合 */
interface DailyDiaryEntryLike {
  songs: DiarySongRef[]
  lastPlayedAt: number
}

export function ProfileView({ onNavigate }: ProfileViewProps) {
  const userProfile = useSettingsStore((s) => s.userProfile)
  const customGreeting = useSettingsStore((s) => s.customGreeting)
  const showWelcome = useSettingsStore((s) => s.showWelcome)
  const musicFolders = useSettingsStore((s) => s.musicFolders)
  const autoBackupEnabled = useSettingsStore((s) => s.autoBackupEnabled)
  const autoBackupIntervalDays = useSettingsStore((s) => s.autoBackupIntervalDays)
  const updateSetting = useSettingsStore((s) => s.updateSetting)

  const songs = useLibraryStore((s) => s.songs)
  const lyricExistence = useLibraryStore((s) => s.lyricExistence)
  const lastScanTime = useLibraryStore((s) => s.lastScanTime)
  const playlists = usePlaylistStore((s) => s.playlists)
  const dailyRecords = useDiaryStore((s) => s.dailyRecords)
  const lifetime = useGrowthStore((s) => s.lifetime)
  const uniqueSongCount = useGrowthStore((s) => s.uniqueSongHashes.length)
  const lastSongTitle = useAudioStore((s) => s.currentSong?.title)

  // 草稿为空时直接读 store：外部（首次引导 / 设置恢复）更新后表单自然跟随，无需 effect 同步
  const [draft, setDraft] = useState<ProfileDraft | null>(null)
  const [editingProfile, setEditingProfile] = useState(false)
  const [saved, setSaved] = useState(false)
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const form: ProfileDraft = draft ?? {
    nickname: userProfile?.nickname ?? '',
    birthday: userProfile?.birthday ?? '',
    bio: userProfile?.bio ?? '',
    greeting: customGreeting ?? '',
  }
  const edit = (patch: Partial<ProfileDraft>) => setDraft({ ...form, ...patch })
  const { nickname, birthday, bio, greeting } = form

  useEffect(() => () => {
    if (savedTimerRef.current !== null) clearTimeout(savedTimerRef.current)
  }, [])

  const today = todayKey()
  const previewGreeting = generateGreeting({
    now: new Date(),
    nickname: nickname.trim() || undefined,
    birthday: birthday || undefined,
    customGreeting: greeting.trim(),
    songCount: songs.size,
    lastSongTitle,
  })

  // 订阅 songs / lyricExistence / 核心播放统计触发重渲染，保持与播放页统计卡同口径
  void lyricExistence
  void usePlayStatsVersion()
  const overview = readPlayerOverviewStats()
  const todayRecord = dailyRecords[today]
  const activeDays7 = useMemo(() => last7DayKeys().filter((k) => dailyRecords[k]).length, [dailyRecords])
  const recentTop = useMemo(
    () => readRecentTop(dailyRecords as Record<string, DailyDiaryEntryLike>),
    [dailyRecords],
  )

  const handleSave = () => {
    updateSetting('userProfile', {
      nickname: nickname.trim() || undefined,
      birthday: birthday || undefined,
      bio: bio.trim() || undefined,
    })
    updateSetting('customGreeting', greeting.trim())
    setDraft(null)
    setEditingProfile(false)
    setSaved(true)
    if (savedTimerRef.current !== null) clearTimeout(savedTimerRef.current)
    savedTimerRef.current = setTimeout(() => setSaved(false), 2000)
  }

  const handleCancelEdit = () => {
    setDraft(null)
    setEditingProfile(false)
  }

  return (
    <div style={{ padding: '2rem', maxWidth: 980, margin: '0 auto' }}>
      <div style={{ marginBottom: '1.5rem' }}>
        <h2 style={{ fontSize: 'var(--fs-2xl)', fontWeight: 700, marginBottom: '0.5rem' }}>
          个人中心
        </h2>
        <p style={{ color: 'var(--text-muted)', fontSize: 'var(--fs-sm)' }}>
          本地档案与听歌画像 · 所有数据仅存本机，不外送本地目录与曲库
        </p>
      </div>

      {/* 用户档案：默认展示已保存信息，点「档案设置」进入编辑 */}
      <div style={{ ...cardStyle, marginBottom: '1.5rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <h3 style={{ ...sectionTitleStyle, marginBottom: editingProfile ? '1rem' : '0.75rem' }}>
            <Icon name="Contact" size="sm" style={{ color: 'var(--accent)' }} />
            {editingProfile ? '档案设置' : '用户档案'}
          </h3>
          {!editingProfile && (
            <button type="button" style={linkBtnStyle} onClick={() => setEditingProfile(true)}>
              <Icon name="Settings" size="xs" /> 档案设置
            </button>
          )}
        </div>

        {editingProfile ? (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '1rem' }}>
              <div>
                <label htmlFor="profile-nickname" style={labelStyle}>用户昵称</label>
                <input
                  id="profile-nickname"
                  style={inputStyle}
                  value={nickname}
                  onChange={(e) => edit({ nickname: e.target.value })}
                  placeholder="留空则不称呼"
                  maxLength={20}
                />
              </div>
              <div>
                <label htmlFor="profile-birthday" style={labelStyle}>用户生日</label>
                <input
                  id="profile-birthday"
                  type="date"
                  max={today}
                  style={inputStyle}
                  value={birthday}
                  onChange={(e) => edit({ birthday: e.target.value })}
                />
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                <label htmlFor="profile-bio" style={labelStyle}>个人签名（纯本地展示）</label>
                <input
                  id="profile-bio"
                  style={inputStyle}
                  value={bio}
                  onChange={(e) => edit({ bio: e.target.value })}
                  placeholder="写一句座右铭，仅自己可见"
                  maxLength={60}
                />
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                <label htmlFor="profile-greeting" style={labelStyle}>自定义欢迎语</label>
                <input
                  id="profile-greeting"
                  style={inputStyle}
                  value={greeting}
                  onChange={(e) => edit({ greeting: e.target.value })}
                  placeholder="留空则按日期 / 节气 / 日夜自动生成"
                  maxLength={30}
                />
              </div>
            </div>
            <div style={{
              marginTop: '0.75rem', padding: '0.5rem 0.75rem', borderRadius: 8,
              background: 'var(--glass-subtle)', border: '1px solid var(--border-subtle)',
              fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)',
            }}>
              当前问候语预览：{previewGreeting}
            </div>
            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'flex-end',
              gap: 10, marginTop: '1rem',
            }}>
              <button
                type="button"
                onClick={handleCancelEdit}
                style={{
                  padding: '0.5rem 1.25rem', fontSize: 'var(--fs-sm)',
                  color: 'var(--text-secondary)', background: 'var(--glass-hover)',
                  border: '1px solid var(--border-subtle)', borderRadius: 8, cursor: 'pointer',
                }}
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleSave}
                style={{
                  padding: '0.5rem 1.5rem', fontSize: 'var(--fs-sm)', fontWeight: 600,
                  color: 'var(--text-on-accent)', background: 'var(--hero-gradient)',
                  border: 'none', borderRadius: 8, cursor: 'pointer',
                }}
              >
                保存档案
              </button>
            </div>
          </>
        ) : (
          <>
            <div style={{
              display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: '0.75rem 1.5rem',
            }}>
              {[
                { label: '用户昵称', value: userProfile?.nickname?.trim(), empty: '未设置（问候语不称呼昵称）' },
                { label: '用户生日', value: userProfile?.birthday, empty: '未设置' },
                { label: '个人签名', value: userProfile?.bio?.trim(), empty: '未设置（纯本地展示）' },
                { label: '自定义欢迎语', value: customGreeting?.trim(), empty: '未设置（按日期 / 节气 / 日夜自动生成）' },
              ].map((item) => (
                <div key={item.label}>
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginBottom: 4 }}>{item.label}</div>
                  <div style={{
                    fontSize: 'var(--fs-sm)', color: item.value ? 'var(--text-primary)' : 'var(--text-muted)',
                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                  }} title={item.value || item.empty}>{item.value || item.empty}</div>
                </div>
              ))}
            </div>
            <div style={{
              marginTop: '0.75rem', padding: '0.5rem 0.75rem', borderRadius: 8,
              background: 'var(--glass-subtle)', border: '1px solid var(--border-subtle)',
              fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)',
            }}>
              当前问候语预览：{previewGreeting}
            </div>
            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              flexWrap: 'wrap', gap: 12, marginTop: '1rem',
              paddingTop: '0.875rem', borderTop: '1px solid var(--border-subtle)',
            }}>
              <div>
                <label style={{
                  display: 'inline-flex', alignItems: 'center', gap: 6,
                  fontSize: 'var(--fs-sm)', color: 'var(--text-primary)', cursor: 'pointer',
                }}>
                  <input
                    type="checkbox"
                    checked={showWelcome}
                    onChange={(e) => updateSetting('showWelcome', e.target.checked)}
                  />
                  启动时展示问候语（欢迎页）
                </label>
                <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginTop: 4 }}>
                  关闭后启动直接进入应用；此开关仅在个人中心可设置
                </div>
              </div>
              {saved && <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent)' }}>已保存</span>}
            </div>
          </>
        )}
      </div>

      {/* 我的曲库速览 */}
      <section style={{ marginBottom: '1.5rem' }}>
        <h3 style={sectionTitleStyle}><Icon name="Library" size="sm" style={{ color: 'var(--accent)' }} /> 我的曲库</h3>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
          <StatCard icon="Music" value={String(overview.songCount)} label="歌曲数" />
          <StatCard icon="FileText" value={String(overview.lyricCount)} label="歌词数" />
          <StatCard icon="List" value={String(playlists.length)} label="歌单数" />
          <StatCard icon="Folder" value={String(musicFolders.length)} label="本地目录" />
        </div>
      </section>

      {/* 终身成长档案 + 今日与近 7 天活跃 */}
      <div style={{
        display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
        gap: 14, marginBottom: '1.5rem',
      }}>
        <section style={cardStyle}>
          <h3 style={sectionTitleStyle}><Icon name="Sparkles" size="sm" style={{ color: 'var(--accent)' }} /> 终身成长档案</h3>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <StatCard icon="Clock" value={formatDuration(lifetime.totalListenSeconds)} label="累计收听" />
            <StatCard icon="Play" value={String(lifetime.validPlayCount)} label="有效播放" />
            <StatCard icon="Flame" value={`${lifetime.currentStreak} 天`} label="当前连续" />
            <StatCard icon="CalendarDays" value={`${lifetime.maxStreak} 天`} label="最长连续" />
          </div>
          <p style={{ margin: '0.75rem 0 0', fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
            累计日记 {lifetime.totalPosts} 篇 · 听过 {uniqueSongCount} 首不同歌曲
            {lifetime.firstActiveDate ? ` · 始于 ${lifetime.firstActiveDate}` : ' · 首次播放后自动开始累计'}
          </p>
        </section>

        <section style={cardStyle}>
          <h3 style={sectionTitleStyle}><Icon name="Activity" size="sm" style={{ color: 'var(--accent)' }} /> 听歌活跃</h3>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <StatCard icon="Music2" value={String(todayRecord?.playCount ?? 0)} label="今日播放" />
            <StatCard icon="Clock" value={formatDuration(todayRecord?.totalListenSeconds ?? 0)} label="今日收听" />
          </div>
          <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            gap: 8, marginTop: '0.75rem',
          }}>
            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
              近 7 天活跃 {activeDays7} 天 · 音乐日历记录每日轨迹
            </span>
            <button type="button" style={linkBtnStyle} onClick={() => onNavigate?.('diary')}>
              音乐日历 <Icon name="ArrowRight" size="xs" />
            </button>
          </div>
        </section>
      </div>

      {/* 偏好标签 + 本地数据与隐私 */}
      <div style={{
        display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
        gap: 14, marginBottom: '1.5rem',
      }}>
        <section style={cardStyle}>
          <h3 style={sectionTitleStyle}><Icon name="Heart" size="sm" style={{ color: 'var(--accent)' }} /> 近 7 天偏好</h3>
          {recentTop.songs.length === 0 && recentTop.artists.length === 0 ? (
            <p style={{ margin: 0, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
              暂无听歌记录，播放几天后自动生成偏好标签
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {recentTop.artists.length > 0 && (
                <div>
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginBottom: 6 }}>常听艺术家</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {recentTop.artists.map((item) => (
                      <span key={item.label} style={{
                        padding: '3px 9px', borderRadius: 999, fontSize: 'var(--fs-xs)',
                        background: 'var(--accent-light)', border: '1px solid var(--border-accent)',
                        color: 'var(--accent)',
                      }}>{item.label} · {item.count} 次</span>
                    ))}
                  </div>
                </div>
              )}
              {recentTop.songs.length > 0 && (
                <div>
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', marginBottom: 6 }}>常听歌曲</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {recentTop.songs.map((item, i) => (
                      <div key={i} style={{
                        display: 'flex', justifyContent: 'space-between', gap: 8,
                        fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)',
                      }}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={item.label}>
                          {item.label}
                        </span>
                        <span style={{ flexShrink: 0, color: 'var(--text-muted)' }}>{item.count} 次</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </section>

        <section style={cardStyle}>
          <h3 style={sectionTitleStyle}><Icon name="ShieldCheck" size="sm" style={{ color: 'var(--accent)' }} /> 本地数据与隐私</h3>
          <p style={{ margin: '0 0 0.75rem', fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', lineHeight: 1.7 }}>
            曲库、本地目录、歌词、播放记录与个人档案全部保存在本机；不登录、不云同步、不向外发送本地目录或文件数据。
          </p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
            <div>自动备份：{autoBackupEnabled ? `已开启（每 ${autoBackupIntervalDays} 天）` : '未开启'}</div>
            <div>最后扫描：{lastScanTime ? new Date(lastScanTime).toLocaleString('zh-CN', { hour12: false }) : '尚未扫描'}</div>
          </div>
          <div style={{ marginTop: '0.75rem' }}>
            <button type="button" style={linkBtnStyle} onClick={() => onNavigate?.('settings')}>
              数据与备份设置 <Icon name="ArrowRight" size="xs" />
            </button>
          </div>
        </section>
      </div>

      <p style={{ margin: 0, fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
        <Icon name="Info" size="xs" style={{ marginRight: '4px' }} />
        应用名称与图标在「个性主题」中配置
      </p>
    </div>
  )
}
