/**
 * HomePage - 启动欢迎页
 *
 * T9：新增「不再显示」勾选（写入 settingsStore.showWelcome，下次启动直接进入应用）；
 * 设置页「通用」区亦可开关（showWelcome=false 时 main.tsx 跳过本页）。
 * 统一使用 SVG 图标替代 Unicode emoji。
 */

import { useState } from 'react'
import { Icon, type IconName } from '@/components/Icon'
import { useSettingsStore } from '@/stores/settingsStore'
import { useLibraryStore } from '@/stores/libraryStore'
import { useAudioStore } from '@/stores/audioStore'
import { generateGreeting } from '@/utils/greeting'

interface HomePageProps {
  onStart?: () => void
  /** 加载中模式：App 后台初始化未完成时显示进度提示，无按钮自动切换 */
  loading?: boolean
  /** 启动超时兜底：App 5s 未就绪时置 true，显示错误提示而非转圈 */
  bootTimedOut?: boolean
}

export function HomePage({ onStart, loading = false, bootTimedOut = false }: HomePageProps) {
  const setShowWelcome = useSettingsStore((s) => s.updateSetting)
  const userProfile = useSettingsStore((s) => s.userProfile)
  const customGreeting = useSettingsStore((s) => s.customGreeting)
  const songCount = useLibraryStore((s) => s.songs.size)
  const lastSongTitle = useAudioStore((s) => s.currentSong?.title)

  const [skipNextTime, setSkipNextTime] = useState(false)
  const [step, setStep] = useState(userProfile ? 'done' : 'guide') // 'guide' | 'done'
  const [guideNickname, setGuideNickname] = useState('')
  const [guideBirthday, setGuideBirthday] = useState('')

  // 动态问候语（日常模式显示）
  const greeting = generateGreeting({
    now: new Date(),
    nickname: userProfile?.nickname,
    birthday: userProfile?.birthday,
    customGreeting,
    songCount,
    lastSongTitle,
  })

  const handleStart = () => {
    // 勾选「不再显示」时持久化关闭欢迎页（后续启动 main.tsx 直接进应用）
    if (skipNextTime) setShowWelcome('showWelcome', false)
    onStart?.()
  }

  const handleGuideSave = () => {
    useSettingsStore.getState().updateSetting('userProfile', {
      nickname: guideNickname.trim() || undefined,
      birthday: guideBirthday || undefined,
    })
    setStep('done')
    // 首次引导保存即进入应用（与「开始使用」CTA 同义，避免保存后还要再点一次）
    onStart?.()
  }

  return (
    <div className="animate-fade-in" style={{
      minHeight: '100vh',
      background: 'linear-gradient(135deg, var(--bg-primary) 0%, var(--bg-tertiary) 50%, var(--bg-primary) 100%)',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '2rem',
    }}>
      {/* 标题区域 */}
      <div style={{ textAlign: 'center', marginBottom: '3rem' }}>
        <h1 style={{
          fontSize: 'var(--fs-4xl)',
          fontWeight: 800,
          background: 'var(--hero-gradient)',
          WebkitBackgroundClip: 'text',
          WebkitTextFillColor: 'transparent',
          marginBottom: '1rem',
          letterSpacing: '-0.02em',
        }}>
          青焰音乐日记
        </h1>
        {/* 动态问候语（首次引导时不显示） */}
        {step === 'done' && (
          <p style={{
            fontSize: 'var(--fs-xl)',
            color: 'var(--text-secondary)',
            fontWeight: 400,
            letterSpacing: '0.05em',
          }}>
            {greeting}
          </p>
        )}
      </div>

      {/* 特性卡片 */}
      <div style={{
        background: 'var(--glass-base)',
        border: '1px solid var(--border-subtle)',
        borderRadius: '16px',
        padding: '2.5rem',
        maxWidth: '480px',
        width: '100%',
        backdropFilter: 'blur(10px)',
        boxShadow: '0 8px 32px var(--scrim)',
      }}>
        <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {[
            { icon: 'Play', label: '点击歌曲即可播放' },
            { icon: 'LayoutGrid', label: '左键切换布局 / 右键循环' },
            { icon: 'Settings', label: '设置页可设为默认播放器' },
          ].map((item, index) => (
            <li key={index} style={{
              display: 'flex',
              alignItems: 'center',
              gap: '1rem',
              padding: '0.75rem 0',
              borderBottom: index < 2 ? '1px solid var(--border-subtle)' : 'none',
              color: 'var(--text-primary)',
              fontSize: 'var(--fs-lg)',
            }}>
              <Icon name={item.icon as IconName} size="lg" style={{ color: 'var(--accent-soft)', flexShrink: 0 }} />
              <span>{item.label}</span>
            </li>
          ))}
        </ul>
      </div>

      {/* 首次引导表单 */}
      {step === 'guide' && (
        <div style={{
          background: 'var(--glass-base)',
          border: '1px solid var(--border-subtle)',
          borderRadius: '16px',
          padding: '2rem',
          maxWidth: '420px',
          width: '100%',
          backdropFilter: 'blur(10px)',
        }}>
          <h3 style={{ marginBottom: '1.5rem', fontSize: 'var(--fs-lg)', fontWeight: 600 }}>
            欢迎使用，先简单认识一下
          </h3>
          <div style={{ marginBottom: '1rem' }}>
            <label style={{ display: 'block', fontSize: 'var(--fs-sm)', color: 'var(--text-muted)', marginBottom: '0.5rem' }}>
              你的昵称（可空）
            </label>
            <input
              style={{ width: '100%', padding: '0.625rem', borderRadius: '8px', border: '1px solid var(--border-subtle)', background: 'var(--bg-secondary)', color: 'var(--text-primary)' }}
              value={guideNickname}
              onChange={(e) => setGuideNickname(e.target.value)}
              placeholder="留空则不称呼"
              maxLength={20}
            />
          </div>
          <div style={{ marginBottom: '1.5rem' }}>
            <label style={{ display: 'block', fontSize: 'var(--fs-sm)', color: 'var(--text-muted)', marginBottom: '0.5rem' }}>
              你的生日（可空）
            </label>
            <input
              type="date"
              style={{ width: '100%', padding: '0.625rem', borderRadius: '8px', border: '1px solid var(--border-subtle)', background: 'var(--bg-secondary)', color: 'var(--text-primary)' }}
              value={guideBirthday}
              onChange={(e) => setGuideBirthday(e.target.value)}
            />
          </div>
          <button
            onClick={handleGuideSave}
            style={{ width: '100%', padding: '0.75rem', borderRadius: '8px', border: 'none', background: 'var(--hero-gradient)', color: 'var(--text-on-accent)', fontWeight: 600, cursor: 'pointer' }}
          >
            开始使用
          </button>
        </div>
      )}

      {/* 日常模式：CTA 按钮 / 加载进度 / 启动超时兜底 */}
      {step === 'done' && loading && !bootTimedOut && (
        /* 加载中模式：App 后台初始化，显示进度提示，无按钮自动切换 */
        <div style={{
          marginTop: '2.5rem',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: '0.75rem',
        }}>
          <div style={{
            width: 32,
            height: 32,
            border: '3px solid var(--border-subtle)',
            borderTopColor: 'var(--accent)',
            borderRadius: '50%',
            // 内联 keyframes 兜底（项目无全局 spin 动画）
            animation: 'homepage-spin 0.8s linear infinite',
          }} />
          <style>{`@keyframes homepage-spin { to { transform: rotate(360deg); } }`}</style>
          <span style={{ color: 'var(--text-muted)', fontSize: 'var(--fs-sm)' }}>
            正在为你准备音乐空间…
          </span>
        </div>
      )}

      {/* 启动超时兜底：App 5s 未就绪，显示错误提示 + 进入按钮，避免被永久挡在欢迎页 */}
      {step === 'done' && loading && bootTimedOut && (
        <div style={{
          marginTop: '2.5rem',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: '1rem',
          maxWidth: '420px',
          width: '100%',
          padding: '1.25rem',
          background: 'var(--glass-base)',
          border: '1px solid var(--border-subtle)',
          borderRadius: '12px',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--accent)', fontSize: 'var(--fs-md)', fontWeight: 600 }}>
            <Icon name="AlertTriangle" size="sm" />
            启动加载超时
          </div>
          <p style={{ color: 'var(--text-muted)', fontSize: 'var(--fs-sm)', textAlign: 'center', lineHeight: 1.6 }}>
            应用初始化耗时超过预期，部分功能可能未完全加载。<br />
            你可以跳过欢迎页直接进入，或稍后从设置页反馈问题。
          </p>
          <button
            onClick={handleStart}
            style={{
              padding: '0.625rem 2rem',
              fontSize: 'var(--fs-sm)',
              fontWeight: 600,
              color: 'var(--text-on-accent)',
              background: 'var(--hero-gradient)',
              border: 'none',
              borderRadius: '50px',
              cursor: 'pointer',
            }}
          >
            跳过并进入应用
          </button>
        </div>
      )}

      {/* 就绪模式（日常）：显示开始按钮 */}
      {step === 'done' && !loading && (
        <>
          <button
            onClick={handleStart}
            style={{
              marginTop: '2.5rem',
              padding: '1rem 3rem',
              fontSize: 'var(--fs-lg)',
              fontWeight: 600,
              color: 'var(--text-on-accent)',
              background: 'var(--hero-gradient)',
              border: 'none',
              borderRadius: '50px',
              cursor: 'pointer',
              boxShadow: '0 4px 20px var(--accent-glow)',
              transition: 'transform var(--transition-fast), box-shadow var(--transition-fast)',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.transform = 'translateY(-2px)'
              e.currentTarget.style.boxShadow = '0 6px 24px var(--accent-glow)'
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.transform = 'translateY(0)'
              e.currentTarget.style.boxShadow = '0 4px 20px var(--accent-glow)'
            }}
          >
            <Icon name="Play" size="sm" />
            开始使用
          </button>

          {/* T9：勾选后下次启动跳过欢迎页 */}
          <label style={{
            marginTop: '1rem',
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            color: 'var(--text-muted)',
            fontSize: 'var(--fs-sm)',
            cursor: 'pointer',
            userSelect: 'none',
          }}>
            <input
              type="checkbox"
              checked={skipNextTime}
              onChange={(e) => setSkipNextTime(e.target.checked)}
              style={{ width: 14, height: 14, accentColor: 'var(--accent)' }}
            />
            不再显示此页（可在「设置 → 通用」中恢复）
          </label>
        </>
      )}
    </div>
  )
}
