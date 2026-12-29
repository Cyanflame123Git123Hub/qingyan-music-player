/**
 * 个人中心（ProfileView）守护：
 * - 静态守护 P0/P1 模块、表单无障碍与本地优先口径
 * - 近 7 天偏好聚合纯函数行为测试
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { readRecentTop } from '@/components/views/ProfileView'
import { todayKey } from '@/stores/diaryStore'
import { isSongValidPlay } from '@/hooks/useDiaryAutoLog'

function readSource(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf-8')
}

function dayKeyDaysAgo(days: number): string {
  return todayKey(new Date(Date.now() - days * 86400000))
}

describe('个人中心页面模块与口径守护', () => {
  const src = readSource('src/renderer/components/views/ProfileView.tsx')
  const api = readSource('src/renderer/types/api.ts')

  it('覆盖档案、曲库速览、成长档案、活跃、偏好与本地数据隐私模块', () => {
    for (const section of [
      '用户档案', '我的曲库', '终身成长档案', '听歌活跃', '近 7 天偏好', '本地数据与隐私',
    ]) {
      expect(src).toContain(section)
    }
    expect(src).toContain('userProfile')
    expect(src).toContain('bio: bio.trim() || undefined')
    expect(api).toContain('bio?: string')
    expect(src).toContain('generateGreeting')
    expect(src).toContain('当前问候语预览')
    expect(src).toContain("updateSetting('showWelcome', e.target.checked)")
    expect(src).toContain('readPlayerOverviewStats()')
    expect(src).toContain('useGrowthStore')
    expect(src).toContain("onNavigate?.('diary')")
    expect(src).toContain("onNavigate?.('settings')")
  })

  it('个人中心提供档案展示与「档案设置」入口，欢迎页开关仅此一处可操作', () => {
    const settingsSrc = readSource('src/renderer/components/views/SettingsView.tsx')
    const homeSrc = readSource('src/renderer/pages/HomePage.tsx')
    expect(src).toContain('档案设置')
    expect(src).toContain('setEditingProfile(true)')
    expect(src).toContain('启动时展示问候语（欢迎页）')
    expect(src).toContain('此开关仅在个人中心可设置')
    expect(settingsSrc).not.toContain('showWelcome')
    expect(homeSrc).not.toContain('不再显示此页')
    expect(homeSrc).not.toContain('skipNextTime')
  })

  it('表单无障碍、生日上限与定时器清理到位，且明确本地不外送口径', () => {
    for (const id of ['profile-nickname', 'profile-birthday', 'profile-bio', 'profile-greeting']) {
      expect(src).toContain(`htmlFor="${id}"`)
      expect(src).toContain(`id="${id}"`)
    }
    expect(src).toContain('max={today}')
    expect(src).toContain('clearTimeout(savedTimerRef.current)')
    expect(src).toContain('不登录、不云同步、不向外发送本地目录或文件数据')
  })
})

describe('readRecentTop 近 7 天偏好聚合', () => {
  it('聚合同一歌曲与艺术家的播放次数，按次数降序且受 limit 限制', () => {
    const today = dayKeyDaysAgo(0)
    const yesterday = dayKeyDaysAgo(1)
    const old = dayKeyDaysAgo(8)
    const top = readRecentTop({
      [today]: {
        lastPlayedAt: 1,
        songs: [
          { path: '/a.mp3', title: 'A', artist: '甲', playCount: 2, duration: 200, album: 'X' },
          { path: '/b.mp3', title: 'B', artist: '乙', playCount: 1, duration: 200, album: 'X' },
        ],
      },
      [yesterday]: {
        lastPlayedAt: 2,
        songs: [
          { path: '/a.mp3', title: 'A', artist: '甲', playCount: 3, duration: 200, album: 'X' },
          { path: '/c.mp3', title: 'C', artist: '甲', playCount: 2, duration: 200, album: 'X' },
        ],
      },
      [old]: {
        lastPlayedAt: 3,
        songs: [
          { path: '/z.mp3', title: 'Z', artist: '丙', playCount: 99, duration: 200, album: 'X' },
        ],
      },
    }, 2)
    expect(top.songs).toEqual([
      { label: 'A · 甲', count: 5 },
      { label: 'C · 甲', count: 2 },
    ])
    expect(top.artists).toEqual([
      { label: '甲', count: 7 },
      { label: '乙', count: 1 },
    ])
  })

  it('无近 7 天记录时返回空列表', () => {
    expect(readRecentTop({})).toEqual({ songs: [], artists: [] })
  })
})

describe('有效播放阈值', () => {
  it('≥30 秒或 ≥ 时长 50% 计入有效播放，其余不计', () => {
    expect(isSongValidPlay(30, 600)).toBe(true)
    expect(isSongValidPlay(29, 600)).toBe(false)
    expect(isSongValidPlay(20, 30)).toBe(true)
    expect(isSongValidPlay(14, 30)).toBe(false)
    expect(isSongValidPlay(10, 0)).toBe(false)
  })
})
